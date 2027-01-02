// Certified providers and the jobs they are hired for. In front of it: services.mjs (finding and hiring
// someone) and service-work.mjs (providers, and the platform publishers who certify them).
//
// A job: requested → booked at the provider's rate, or offered at another price → booked → done or no_show;
// or declined / cancelled / expired. As with deliveries, each step is one UPDATE naming the status it expects.
// The provider and whoever hires them see each other's contact details once it is booked.
import { getDatabase } from '@netlify/database';
import {
    AGREEMENT, CERTIFIED_MONTHS, CHECKS, credentialsFor, estimateFor, isService, JOB_TERMS, RENEW_DAYS, SERVICES, SHOWN_FROM,
} from '../../../utils/services.mjs';
import { findAddress } from './delivery-travel.mjs';
import { planEventData } from './plan-event.mjs';
import { readPlan, readPlanRole } from './plan-guests.mjs';
import { addRating, isReady, ratingOf, readRating, reviewerEmails } from './services-store.mjs';
import { sendServiceEmail } from './services-email.mjs';

const fail = (status, message, extra) => { throw Object.assign(new Error(message), { status }, extra); };
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const PAGE = 24;
const DAY = 86400000;
const MOST_OPEN = 10; // unanswered requests one person can have
const RATE_DAYS = 60;

const line = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const prose = (value, max) => String(value ?? '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
const need = (value, max, message) => line(value, max) || fail(400, message);
const phoneOf = value => { const phone = line(value, 30); return phone.replace(/\D/g, '').length >= 10 ? phone : fail(400, 'Enter a phone number with its area code.'); };
const emailOf = value => { const email = line(value, 200).toLowerCase(); return EMAIL.test(email) ? email : fail(400, 'Your account has no email address we can use.'); };
const centsOf = (value, message) => { const number = Number(value); return value !== '' && value != null && Number.isInteger(number) && number >= 0 && number <= 5000000 ? number : fail(400, message); };
const firstName = name => String(name || '').split(' ')[0];
const serviceOf = value => (isService(value) ? value : fail(400, 'Choose a service.'));
const jobId = value => (UUID.test(value || '') ? value : fail(404, 'That job could not be found.'));

/** Days a date typed as YYYY-MM-DD still has, counted to the end of that day. */
const endOfDay = date => new Date(`${date}T23:59:59-08:00`);

const certificationOf = row => ({
    service: row.service, status: row.status, experience: row.experience, references: row.reference_people, credentials: row.credentials, note: row.note, submittedAt: row.submitted_at,
    certifiedUntil: row.certified_until && new Date(row.certified_until) > new Date() ? row.certified_until : null, listed: row.listed, about: row.about, rateCents: row.rate_cents, rateUnit: row.rate_unit,
});
const profileOf = row => row && ({ publicId: row.public_id, name: row.name, phone: row.phone, area: row.area_label, travelMiles: Number(row.travel_miles), signed: row.agreement_version >= AGREEMENT.version });

const JOBS = `SELECT j.*, p.name AS provider_name, p.email AS provider_email, p.phone AS provider_phone, p.public_id, r.stars, r.comment, r.reply FROM service_jobs j
    JOIN service_providers p ON p.user_id = j.provider_user_id LEFT JOIN service_ratings r ON r.source = 'job' AND r.source_id = j.id`;
const jobOf = row => ({
    id: row.id, service: row.service, title: row.title, startsAt: row.starts_at, hours: Number(row.hours), location: row.location, details: row.details, status: row.status, estimateCents: row.estimate_cents,
    priceCents: row.price_cents, message: row.message, cancelledBy: row.cancelled_by, paidAt: row.paid_at, paidHow: row.paid_how, finishedAt: row.finished_at, started: new Date(row.starts_at) <= new Date(),
    rating: row.stars ? { stars: row.stars, comment: row.comment, reply: row.reply } : null,
});
const met = row => ['booked', 'done', 'no_show'].includes(row.status);
const forClient = row => ({ ...jobOf(row), planId: row.plan_id, canRate: ['done', 'no_show'].includes(row.status) && !row.stars && Date.now() - new Date(row.finished_at) < RATE_DAYS * DAY, provider: { publicId: row.public_id, name: met(row) ? row.provider_name : firstName(row.provider_name), ...(met(row) && { phone: row.provider_phone, email: row.provider_email }) } });
const forProvider = row => ({ ...jobOf(row), client: { name: met(row) ? row.client_name : firstName(row.client_name), ...(met(row) && { phone: row.client_phone, email: row.client_email }) } });

export function createServicesDesk({ pool = null, live = false, find = findAddress, sendEmail = sendServiceEmail, loadPlan = readPlan, planRole = readPlanRole } = {}) {
    let opened = pool;
    const db = () => (opened ||= getDatabase().pool);
    const query = async (sql, args) => (await db().query(sql, args)).rows;
    const one = async (sql, args) => (await query(sql, args))[0] || null;
    const readJob = id => one(`${JOBS} WHERE j.id = $1`, [id]);

    async function transaction(work) {
        const client = await db().connect();
        try {
            await client.query('BEGIN');
            const result = await work(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally { client.release(); }
    }
    // Previews have their own records and email nobody. An email that fails never undoes what was done.
    async function tell(kind, details) {
        if (!live) return;
        await sendEmail(kind, details).catch(error => console.error('[services] An email could not be sent.', { kind, name: error?.name, code: error?.code }));
    }
    const lookUp = async address => (await find(address).catch(error => {
        console.error('[services] A place could not be looked up.', { name: error?.name });
        return fail(503, 'Places can’t be looked up right now. Try again shortly.');
    })) || fail(400, 'That place wasn’t found. Try a ZIP code, or a city and state.');
    const log = (client, row) => client.query('INSERT INTO service_certification_log (user_id, service, action, note, checks, actor) VALUES ($1, $2, $3, $4, $5::jsonb, $6)', [row.userId, row.service, row.action, row.note || null, row.checks ? JSON.stringify(row.checks) : null, row.actor]);

    /** A provider can't be booked twice for the same hours. Waits its turn, so two bookings at once are seen by each other. */
    async function keepFree(client, job) {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`service-jobs:${job.provider_user_id}`]);
        const { rows } = await client.query("SELECT 1 FROM service_jobs WHERE provider_user_id = $1 AND id <> $2 AND status = 'booked' AND starts_at < $4 AND ends_at > $3 LIMIT 1", [job.provider_user_id, job.id, job.starts_at, job.ends_at]);
        if (rows.length) fail(409, 'The provider already has a job at that time.');
    }
    const stale = () => fail(409, 'This job just changed. Look at it again.');

    // ---- Finding and hiring someone -------------------------------------------------

    const LISTED = `FROM service_certifications c JOIN service_providers p ON p.user_id = c.user_id
        WHERE c.listed AND c.certified_until > now() AND p.agreement_version >= ${AGREEMENT.version} AND c.service = ANY($1)`;
    const RATED = `LEFT JOIN LATERAL (SELECT count(*)::int AS ratings, COALESCE(sum(stars), 0)::int AS stars FROM service_ratings r WHERE r.provider_user_id = f.user_id AND r.service = f.service AND NOT r.hidden) s ON true
        LEFT JOIN LATERAL (SELECT count(*)::int AS jobs FROM service_jobs j WHERE j.provider_user_id = f.user_id AND j.service = f.service AND j.status = 'done') d ON true`;
    const listing = row => ({ publicId: row.public_id, name: firstName(row.name), service: row.service, area: row.area_label, about: row.about, rateCents: row.rate_cents, rateUnit: row.rate_unit, certifiedUntil: row.certified_until, jobs: row.jobs, rating: ratingOf(row.ratings, row.stars), miles: row.miles == null ? null : Math.round(row.miles) });
    const hireable = Object.keys(SERVICES).filter(key => SERVICES[key].hire);

    async function readBookable(publicId, service) {
        if (!UUID.test(publicId || '') || !hireable.includes(service)) fail(404, 'That provider could not be found.');
        return await one(`SELECT c.*, p.* ${LISTED} AND p.public_id = $2`, [[service], publicId]) || fail(404, 'This provider isn’t taking requests for that right now.');
    }

    const clients = {
        /** Certified people for a service, nearest first when a place is given, or else the best known. */
        async browse({ service, lat, lng, page = 0 }) {
            const services = service ? [hireable.includes(service) ? service : fail(400, 'Choose a service.')] : hireable;
            const from = Math.min(Math.max(Number(page) || 0, 0), 500) * PAGE;
            const place = lat != null && lng != null ? { lat: Number(lat), lng: Number(lng) } : null;
            if (place && !(Math.abs(place.lat) <= 90 && Math.abs(place.lng) <= 180)) fail(400, 'That place wasn’t found.');
            const rows = place
                ? await query(`SELECT f.*, ratings, stars, jobs FROM (SELECT * FROM (SELECT c.*, p.public_id, p.name, p.area_label, p.travel_miles,
                        7918 * asin(sqrt(least(1, power(sin(radians(p.area_lat - $2) / 2), 2) + cos(radians($2)) * cos(radians(p.area_lat)) * power(sin(radians(p.area_lng - $3) / 2), 2)))) AS miles ${LISTED}) n
                        WHERE miles <= travel_miles ORDER BY miles, user_id, service LIMIT ${PAGE + 1} OFFSET $4) f ${RATED} ORDER BY miles, user_id, service`, [services, place.lat, place.lng, from])
                : await query(`SELECT f.*, ratings, stars, jobs FROM (SELECT c.*, p.public_id, p.name, p.area_label ${LISTED}) f ${RATED} ORDER BY (ratings >= ${SHOWN_FROM}) DESC, stars::numeric / GREATEST(ratings, 1) DESC, jobs DESC, submitted_at, user_id, service LIMIT ${PAGE + 1} OFFSET $2`, [services, from]);
            return { providers: rows.slice(0, PAGE).map(listing), more: rows.length > PAGE };
        },

        async profile(publicId) {
            if (!UUID.test(publicId || '')) fail(404, 'That provider could not be found.');
            const rows = await query(`SELECT f.*, ratings, stars, jobs FROM (SELECT c.*, p.public_id, p.name, p.area_label ${LISTED} AND p.public_id = $2) f ${RATED} ORDER BY service`, [hireable, publicId]);
            if (!rows.length) fail(404, 'This provider isn’t listed right now.');
            const services = rows.map(row => ({ ...listing(row), credentials: row.credentials.filter(({ seen }) => seen).map(({ key }) => key) }));
            const shown = services.filter(({ rating }) => rating.average != null).map(({ service }) => service);
            const comments = await query(`SELECT service, stars, comment, reply, created_at FROM service_ratings WHERE provider_user_id = $1 AND service = ANY($2) AND NOT hidden AND comment IS NOT NULL ORDER BY created_at DESC LIMIT 30`, [rows[0].user_id, shown]);
            return { name: services[0].name, area: services[0].area, services, comments: comments.map(({ created_at: at, ...rest }) => ({ ...rest, at })) };
        },

        /** What a plan already says, to fill in the request. Only for its hosts. */
        async plan(user, planId) {
            const plan = /^rec[A-Za-z0-9]{14}$/.test(planId || '') ? await loadPlan(planId).catch(() => null) : null;
            const role = plan && await planRole({ id: user.userId, isOwner: user.isOwner }, plan, { pool: db() });
            if (!['owner', 'editor'].includes(role)) fail(403, 'Only the plan’s owners and editors can hire for it.');
            const { name, date, time, duration, location } = planEventData(plan, 'https://whatthefun.wtf');
            return { id: planId, name, date, time, hours: duration, location };
        },

        async request(user, input) {
            const service = serviceOf(input.service);
            if (!UUID.test(input.id || '')) fail(400, 'Reload the page and try again.');
            const known = await readJob(input.id);
            if (known) { if (known.client_user_id !== user.userId) fail(409, 'Reload the page and try again.'); return; }
            const provider = await readBookable(input.provider, service);
            if (provider.user_id === user.userId) fail(409, 'You can’t hire yourself.');
            if (input.agree !== true) fail(400, 'Agree to the terms of the job first.');
            const starts = new Date(input.startsAt);
            if (!(starts.getTime() > Date.now())) fail(400, 'Choose a time in the future.');
            if (starts.getTime() > Date.now() + 730 * DAY) fail(400, 'Choose a date within two years.');
            const hours = Math.round(Number(input.hours) * 2) / 2;
            if (!(hours >= 0.5 && hours <= 72)) fail(400, 'Enter from half an hour to 72 hours.');
            const planId = input.planId ? (await clients.plan(user, input.planId)).id : null;
            const values = {
                name: need(input.name, 100, 'Enter your name.'), phone: phoneOf(input.phone), email: emailOf(user.email), title: need(input.title, 120, 'Say what the job is.'),
                location: need(input.location, 200, 'Say where it is.'), details: prose(input.details, 2000),
            };
            const { count } = await one("SELECT count(*)::int AS count FROM service_jobs WHERE client_user_id = $1 AND status = 'requested'", [user.userId]);
            if (count >= MOST_OPEN) fail(429, `You have ${MOST_OPEN} requests waiting for an answer. Wait for one, or cancel one.`);
            await query(`INSERT INTO service_jobs (id, service, provider_user_id, client_user_id, client_name, client_email, client_phone, plan_id, title, starts_at, hours, ends_at, location, details, estimate_cents, terms_version)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) ON CONFLICT (id) DO NOTHING`,
            [input.id, service, provider.user_id, user.userId, values.name, values.email, values.phone, planId, values.title, starts.toISOString(), hours, new Date(starts.getTime() + hours * 3600000).toISOString(), values.location, values.details,
                estimateFor({ rateCents: provider.rate_cents, rateUnit: provider.rate_unit }, hours), JOB_TERMS.version]);
            await tell('requested', { job: await readJob(input.id) });
        },

        mine: async userId => (await query(`${JOBS} WHERE j.client_user_id = $1 ORDER BY (j.status IN ('requested', 'offered', 'booked')) DESC, j.starts_at DESC LIMIT 100`, [userId])).map(forClient),

        /** Agree to the price the provider named. `priceCents` is what the page showed. */
        async agree(userId, { id, priceCents }) {
            const job = await readJob(jobId(id));
            if (!job || job.client_user_id !== userId) fail(404, 'That job could not be found.');
            if (!await one(`SELECT ${isReady('$1', '$2')} AS ready`, [job.provider_user_id, job.service]).then(({ ready }) => ready)) fail(409, 'This provider isn’t certified for this any more.');
            await transaction(async client => {
                await keepFree(client, job);
                const { rows } = await client.query("UPDATE service_jobs SET status = 'booked', booked_at = now() WHERE id = $1 AND client_user_id = $2 AND status = 'offered' AND price_cents = $3 AND starts_at > now() RETURNING id", [id, userId, Number(priceCents)]);
                if (!rows.length) stale();
            });
            await tell('booked', { job: await readJob(id) });
        },

        async noShow(userId, { id }) {
            if (!await one("UPDATE service_jobs SET status = 'no_show', finished_at = now() WHERE id = $1 AND client_user_id = $2 AND status = 'booked' AND starts_at <= now() RETURNING id", [jobId(id), userId])) stale();
            await tell('no-show', { job: await readJob(id), reviewers: live ? await reviewerEmails(db()) : [] });
        },

        async rate(userId, { id, stars, comment }) {
            const job = await readJob(jobId(id));
            if (!job || job.client_user_id !== userId) fail(404, 'That job could not be found.');
            if (!forClient(job).canRate) fail(409, job.stars ? 'This was already rated.' : 'This job can’t be rated.');
            const rating = await addRating(db(), { source: 'job', sourceId: id, providerId: job.provider_user_id, service: job.service, stars, comment });
            await desk.rated(rating);
        },
    };

    // ---- Steps either side can take ------------------------------------------------

    const SIDE = { client: 'client_user_id', provider: 'provider_user_id' };
    const either = {
        async cancel(side, userId, { id, message }) {
            const row = await one(`UPDATE service_jobs SET status = 'cancelled', cancelled_by = $3, message = COALESCE($4, message) WHERE id = $1 AND ${SIDE[side]} = $2 AND status IN ('requested', 'offered', 'booked') AND (status <> 'booked' OR starts_at > now()) RETURNING id`, [jobId(id), userId, side, line(message, 500) || null]);
            if (!row) fail(409, 'This can’t be cancelled any more. If it has started, mark how it went instead.');
            await tell('cancelled', { job: await readJob(id), by: side });
        },
        async done(side, userId, { id }) {
            if (!await one(`UPDATE service_jobs SET status = 'done', finished_at = now() WHERE id = $1 AND ${SIDE[side]} = $2 AND status = 'booked' AND starts_at <= now() RETURNING id`, [jobId(id), userId])) stale();
            await tell('done', { job: await readJob(id) });
        },
        async paid(side, userId, { id, how }) {
            if (!await one(`UPDATE service_jobs SET paid_at = now(), paid_how = $3, paid_recorded_by = $4 WHERE id = $1 AND ${SIDE[side]} = $2 AND status IN ('booked', 'done') AND paid_at IS NULL RETURNING id`, [jobId(id), userId, need(how, 40, 'Say how it was paid.'), side])) stale();
        },
    };

    // ---- Providers -----------------------------------------------------------------

    const readCertification = (userId, service, client = db()) => client.query('SELECT * FROM service_certifications WHERE user_id = $1 AND service = $2', [userId, service]).then(({ rows }) => rows[0] || null);

    function readCredentials(service, given, before) {
        const list = Array.isArray(given) ? given : [];
        return credentialsFor(service).flatMap(({ key, name, must }) => {
            const entry = list.find(item => item?.key === key);
            const details = line(entry?.details, 120);
            if (!details) return must ? fail(400, `${name} is required for this service.`) : [];
            const expires = /^\d{4}-\d{2}-\d{2}$/.test(entry.expires || '') && !Number.isNaN(Date.parse(entry.expires)) ? entry.expires : fail(400, `Enter when your ${name.toLowerCase()} ends.`);
            if (endOfDay(expires) < new Date()) fail(400, `Your ${name.toLowerCase()} has ended. Renew it first.`);
            const same = before?.credentials.find(item => item.key === key && item.details === details && item.expires === expires);
            return [{ key, details, expires, seen: same?.seen === true }];
        });
    }

    const providers = {
        async view(userId) {
            const person = await one('SELECT * FROM service_providers WHERE user_id = $1', [userId]);
            // Someone who set up deliveries first doesn't type it all again.
            const delivery = person ? null : await one('SELECT name, phone, start_label AS area, radius_miles::float AS "travelMiles" FROM delivery_providers WHERE user_id = $1', [userId]);
            if (!person) return { me: null, suggested: delivery, certifications: [], jobs: [], ratings: [] };
            const [certifications, counts, jobs, ratings, [earned]] = await Promise.all([
                query('SELECT * FROM service_certifications WHERE user_id = $1 ORDER BY submitted_at', [userId]),
                query('SELECT service, count(*)::int AS count, sum(stars)::int AS sum FROM service_ratings WHERE provider_user_id = $1 AND NOT hidden GROUP BY service', [userId]),
                query(`${JOBS} WHERE j.provider_user_id = $1 ORDER BY (j.status IN ('requested', 'offered', 'booked')) DESC, j.starts_at DESC LIMIT 100`, [userId]),
                query('SELECT id::int, service, stars, comment, reply, created_at AS at FROM service_ratings WHERE provider_user_id = $1 AND NOT hidden ORDER BY created_at DESC LIMIT 50', [userId]),
                query("SELECT COALESCE(sum(price_cents) FILTER (WHERE paid_at >= date_trunc('year', now() AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'America/Los_Angeles'), 0)::int AS year, COALESCE(sum(price_cents) FILTER (WHERE paid_at IS NULL AND status = 'done'), 0)::int AS owed FROM service_jobs WHERE provider_user_id = $1", [userId]),
            ]);
            return {
                me: profileOf(person), jobs: jobs.map(forProvider), ratings, earned,
                certifications: certifications.map(row => { const rated = counts.find(({ service }) => service === row.service); return { ...certificationOf(row), rating: ratingOf(rated?.count, rated?.sum, true) }; }),
            };
        },

        async save(user, input) {
            const before = await one('SELECT * FROM service_providers WHERE user_id = $1', [user.userId]);
            const label = need(input.area, 200, 'Enter where you’re based.');
            const place = before?.area_label === label ? { lat: before.area_lat, lng: before.area_lng } : await lookUp(label);
            const miles = Math.round(Number(input.travelMiles) * 10) / 10;
            if (!(miles >= 0.5 && miles <= 100)) fail(400, 'Enter a distance from 0.5 to 100 miles.');
            await query(`INSERT INTO service_providers (user_id, name, email, phone, area_label, area_lat, area_lng, travel_miles) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email, phone = EXCLUDED.phone, area_label = EXCLUDED.area_label, area_lat = EXCLUDED.area_lat, area_lng = EXCLUDED.area_lng, travel_miles = EXCLUDED.travel_miles, updated_at = now()`,
            [user.userId, need(input.name, 100, 'Enter your name.'), emailOf(user.email), phoneOf(input.phone), label, place.lat, place.lng, miles]);
        },

        async sign(userId, { version, signedName }) {
            if (version !== AGREEMENT.version) fail(409, 'The agreement just changed. Reload the page to read it.');
            const name = need(signedName, 100, 'Type your full name to sign.');
            if (!/\S\s+\S/.test(name)) fail(400, 'Type your first and last name to sign.');
            await transaction(async client => {
                const { rows } = await client.query('UPDATE service_providers SET agreement_version = $2 WHERE user_id = $1 AND area_label <> \'\' RETURNING user_id', [userId, version]);
                if (!rows.length) fail(409, 'Fill in your details first.');
                await client.query('INSERT INTO service_agreements (user_id, version, signed_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [userId, version, name]);
            });
        },

        /** Apply for a service, answer a reviewer, or renew. Someone renewing stays certified meanwhile. */
        async apply(userId, input) {
            const service = serviceOf(input.service);
            const person = await one('SELECT * FROM service_providers WHERE user_id = $1', [userId]);
            if (!person) fail(409, 'Fill in your details first.');
            if (person.agreement_version < AGREEMENT.version) fail(409, 'Sign the agreement first.');
            if (input.confirm !== true) fail(400, 'Confirm each of the points for this service.');
            const experience = prose(input.experience, 2000);
            if (experience.length < 20) fail(400, 'Tell us a little more about your experience.');
            const references = (Array.isArray(input.references) ? input.references : []).slice(0, 5).map(item => ({ name: line(item?.name, 100), contact: line(item?.contact, 200), how: line(item?.how, 200) })).filter(({ name, contact }) => name && contact);
            const wanted = SERVICES[service].references;
            if (references.length < wanted) fail(400, `Add ${wanted === 1 ? 'someone' : `${wanted} people`} who can speak for you, with a phone number or email.`);
            await transaction(async client => {
                const { rows: [before] } = await client.query('SELECT * FROM service_certifications WHERE user_id = $1 AND service = $2 FOR UPDATE', [userId, service]);
                if (['declined', 'suspended'].includes(before?.status)) fail(409, 'This can’t be sent again. Write to support@whatthefun.wtf.');
                const credentials = readCredentials(service, input.credentials, before);
                await client.query(`INSERT INTO service_certifications (user_id, service, status, experience, reference_people, credentials, listed) VALUES ($1, $2, 'submitted', $3, $4::jsonb, $5::jsonb, $6)
                    ON CONFLICT (user_id, service) DO UPDATE SET status = 'submitted', experience = EXCLUDED.experience, reference_people = EXCLUDED.reference_people, credentials = EXCLUDED.credentials, submitted_at = now(), note = NULL`,
                [userId, service, experience, JSON.stringify(references), JSON.stringify(credentials), SERVICES[service].hire]);
                await log(client, { userId, service, action: 'submitted', actor: userId });
            });
            await tell('applied', { person, service, reviewers: live ? await reviewerEmails(db()) : [] });
        },

        /** What people see and pay. Changing it needs no new review. */
        async listing(userId, input) {
            const rate = input.rateCents == null || input.rateCents === '' ? null : centsOf(input.rateCents, 'Enter a rate from $0 to $50,000, or leave it empty.');
            const row = await one('UPDATE service_certifications SET listed = $3, about = $4, rate_cents = $5, rate_unit = $6 WHERE user_id = $1 AND service = $2 RETURNING service', [userId, serviceOf(input.service), input.listed === true, prose(input.about, 1000), rate, input.rateUnit === 'job' ? 'job' : 'hour']);
            if (!row) fail(404, 'Apply for this service first.');
        },

        /** Take a job: at or under the estimate it is booked; any other price goes back to the organizer to agree to. */
        async accept(userId, { id, priceCents, message }) {
            const job = await readJob(jobId(id));
            if (!job || job.provider_user_id !== userId) fail(404, 'That job could not be found.');
            const price = centsOf(priceCents, 'Enter your price for the job.');
            const books = job.estimate_cents != null && price <= job.estimate_cents;
            await transaction(async client => {
                await keepFree(client, job);
                const { rows } = await client.query(`UPDATE service_jobs SET status = $3, price_cents = $4, message = $5, booked_at = CASE WHEN $3 = 'booked' THEN now() END
                    WHERE id = $1 AND provider_user_id = $2 AND status = 'requested' AND starts_at > now() AND ${isReady('service_jobs.provider_user_id', 'service_jobs.service')} RETURNING id`, [id, userId, books ? 'booked' : 'offered', price, line(message, 500) || null]);
                if (!rows.length) fail(409, 'This job can’t be taken now. Either it just changed, or your certification or agreement needs attention.');
            });
            await tell(books ? 'booked' : 'offered', { job: await readJob(id) });
        },
        async decline(userId, { id, message }) {
            if (!await one("UPDATE service_jobs SET status = 'declined', message = $3 WHERE id = $1 AND provider_user_id = $2 AND status IN ('requested', 'offered') RETURNING id", [jobId(id), userId, line(message, 500) || null])) stale();
            await tell('declined', { job: await readJob(id) });
        },
        /** One public answer to each rating. */
        async reply(userId, { ratingId, reply }) {
            if (!await one('UPDATE service_ratings SET reply = $3 WHERE id = $1 AND provider_user_id = $2 AND reply IS NULL RETURNING id', [Number(ratingId) || 0, userId, need(reply, 500, 'Write an answer first.')])) fail(409, 'You already answered this one.');
        },
    };

    // ---- Platform publishers -------------------------------------------------------

    const VIEWS = {
        waiting: "c.status = 'submitted'", certified: "c.certified_until > now() AND c.status <> 'submitted'", ending: `c.certified_until BETWEEN now() AND now() + interval '${RENEW_DAYS} days'`,
        other: "c.status <> 'submitted' AND (c.certified_until IS NULL OR c.certified_until <= now())",
    };
    const reviewers = {
        async view({ show = 'waiting', page = 0 } = {}) {
            const view = Object.hasOwn(VIEWS, show) ? show : 'waiting';
            const from = Math.min(Math.max(Number(page) || 0, 0), 1000) * PAGE;
            const [rows, [counts], low] = await Promise.all([
                query(`SELECT f.*, ratings, stars, jobs, (SELECT jsonb_agg(jsonb_build_object('action', l.action, 'note', l.note, 'at', l.created_at) ORDER BY l.created_at DESC) FROM (SELECT * FROM service_certification_log WHERE user_id = f.user_id AND service = f.service ORDER BY created_at DESC LIMIT 8) l) AS history,
                        dp.mode, dp.radius_miles FROM (SELECT c.*, p.name, p.email, p.phone, p.area_label, p.agreement_version FROM service_certifications c JOIN service_providers p ON p.user_id = c.user_id WHERE ${VIEWS[view]} ORDER BY c.submitted_at, c.user_id, c.service LIMIT ${PAGE + 1} OFFSET $1) f
                        ${RATED} LEFT JOIN delivery_providers dp ON dp.user_id = f.user_id AND f.service = 'delivery' ORDER BY submitted_at, user_id, service`, [from]),
                query(`SELECT ${Object.entries(VIEWS).map(([key, where]) => `count(*) FILTER (WHERE ${where})::int AS ${key}`).join(', ')} FROM service_certifications c`),
                query(`SELECT r.id::int, r.service, r.stars, r.comment, r.source, r.created_at AS at, p.name, p.phone, p.email FROM service_ratings r JOIN service_providers p ON p.user_id = r.provider_user_id WHERE r.stars <= 2 AND r.looked_at IS NULL ORDER BY r.created_at LIMIT 50`),
            ]);
            return {
                show: view, counts, low, more: rows.length > PAGE,
                people: rows.slice(0, PAGE).map(row => ({ ...certificationOf(row), userId: row.user_id, name: row.name, email: row.email, phone: row.phone, area: row.area_label, signed: row.agreement_version >= AGREEMENT.version, jobs: row.jobs, rating: ratingOf(row.ratings, row.stars, true), history: row.history || [], travel: row.mode ? { mode: row.mode, radius: Number(row.radius_miles) } : null })),
            };
        },

        /** Certify, send back with a question, decline, suspend, or let someone suspended or declined apply again. */
        async decide(actor, { userId, service, decision, note, checks, seen, submittedAt }) {
            serviceOf(service);
            const words = prose(note, 1000) || null;
            if (!['certify', 'return', 'decline', 'suspend'].includes(decision)) fail(400, 'Unknown decision.');
            if (decision !== 'certify' && !words) fail(400, 'Write a reason. They’ll see it.');
            if (live && userId === actor.userId) fail(403, 'Someone else has to review you.');
            const row = await transaction(async client => {
                const { rows: [before] } = await client.query('SELECT * FROM service_certifications WHERE user_id = $1 AND service = $2 FOR UPDATE', [String(userId), service]);
                if (!before) fail(404, 'That application could not be found.');
                // What was looked at is what is decided on.
                if (new Date(before.submitted_at).getTime() !== new Date(submittedAt).getTime()) fail(409, 'They just changed their application. Look at it again.');
                let until = before.certified_until;
                let { credentials } = before;
                if (decision === 'certify') {
                    if (before.status !== 'submitted') fail(409, 'There is no application waiting for this.');
                    if (Object.keys(CHECKS).some(key => checks?.[key] !== true)) fail(400, 'Do each of the checks first.');
                    const shown = new Set(Array.isArray(seen) ? seen : []);
                    if (credentials.some(({ key }) => !shown.has(key))) fail(400, 'Check the original of every license and insurance listed, or send it back.');
                    credentials = credentials.map(item => ({ ...item, seen: true }));
                    const year = new Date();
                    year.setMonth(year.getMonth() + CERTIFIED_MONTHS);
                    until = new Date(Math.min(year, ...credentials.map(({ expires }) => endOfDay(expires))));
                    if (until <= new Date()) fail(409, 'One of their papers has ended. Send it back so they can renew it.');
                } else if (decision !== 'return') until = null;
                const status = { certify: 'certified', return: 'returned', decline: 'declined', suspend: 'suspended' }[decision];
                const { rows: [after] } = await client.query(`UPDATE service_certifications SET status = $3, note = $4, certified_until = $5, credentials = $6::jsonb, reminded_at = NULL WHERE user_id = $1 AND service = $2 RETURNING *`, [userId, service, status, words, until, JSON.stringify(credentials)]);
                await log(client, { userId, service, action: status, note: words, checks: decision === 'certify' ? Object.keys(CHECKS) : null, actor: actor.userId });
                // No more offers, and no shared position. Deliveries they already took stay theirs to finish.
                if (service === 'delivery' && !until) await client.query('UPDATE delivery_providers SET available_until = NULL, live_lat = NULL, live_lng = NULL, live_at = NULL WHERE user_id = $1', [userId]);
                return after;
            });
            await tell('decided', { certification: row, person: await one('SELECT * FROM service_providers WHERE user_id = $1', [userId]) });
        },

        async lookedAt(actor, { ratingId, hide }) {
            await query('UPDATE service_ratings SET looked_at = now(), looked_by = $2, hidden = $3 WHERE id = $1', [Number(ratingId) || 0, actor.userId, hide === true]);
        },
    };

    const desk = {
        clients, either, providers, reviewers, readRating: (userId, service) => readRating(db(), userId, service), readCertification,
        /** After any rating is saved: a low one goes to the reviewers. Nobody loses their certification by themselves. */
        async rated(rating) {
            if (rating.stars > 2 || !live) return;
            await tell('low-rating', { rating, person: await one('SELECT name FROM service_providers WHERE user_id = $1', [rating.provider_user_id]), reviewers: await reviewerEmails(db()) });
        },
        /** Once a day: close requests nobody answered, and remind people whose certification is ending. */
        async daily() {
            const expired = await query("UPDATE service_jobs SET status = 'expired' WHERE status IN ('requested', 'offered') AND (starts_at <= now() OR created_at < now() - interval '14 days') RETURNING id");
            const ending = await query(`UPDATE service_certifications c SET reminded_at = now() FROM service_providers p WHERE p.user_id = c.user_id AND c.status = 'certified' AND c.reminded_at IS NULL
                AND c.certified_until BETWEEN now() AND now() + interval '${RENEW_DAYS} days' RETURNING c.*, p.name, p.email`);
            for (const row of ending) await tell('ending', { certification: row, person: row });
            return { expired: expired.length, reminded: ending.length };
        },
    };
    return desk;
}

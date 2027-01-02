// Certification and jobs from start to finish, on a real database. Runs only with a local one; see delivery-orders.test.mjs.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createServicesDesk } from '../netlify/functions/utils/services-desk.mjs';
import { AGREEMENT, CHECKS } from '../utils/services.mjs';

const url = process.env.DELIVERY_TEST_DB;
const skip = !/@(localhost|127\.0\.0\.1):/.test(url || '') && 'needs a local database';
const pool = skip ? null : new pg.Pool({ connectionString: url, max: 1 });
after(() => pool?.end());

const run = randomUUID().slice(0, 6);
const [pat, cam, boss] = ['Pat', 'Cam', 'Bos'].map(name => `rec${run}${name}00000`);
const emails = [];
const places = { oakland: { lat: 37.8, lng: -122.27 }, fresno: { lat: 36.74, lng: -119.78 } };
const desk = createServicesDesk({
    pool, live: true, find: async text => (places[text] ? { ...places[text], label: text } : null), sendEmail: async (kind, details) => { emails.push({ kind, ...details }); },
    loadPlan: async id => ({ id, fields: { Name: 'Big day', Date: '2027-05-01' } }), planRole: async ({ id }) => (id === cam ? 'owner' : 'guest'),
});
const { clients, either, providers, reviewers } = desk;
const rejects = (work, status) => assert.rejects(work, error => error.status === status || assert.fail(`${error.status}: ${error.message}`));
const checks = Object.fromEntries(Object.keys(CHECKS).map(key => [key, true]));
const inDays = days => new Date(Date.now() + days * 86400000);
const certification = async service => (await providers.view(pat)).certifications.find(item => item.service === service);
const decide = async (service, decision, extra = {}) => {
    const { rows: [row] } = await pool.query('SELECT submitted_at FROM service_certifications WHERE user_id = $1 AND service = $2', [pat, service]);
    return reviewers.decide({ userId: boss }, { userId: pat, service, decision, note: 'Because', checks, seen: [], submittedAt: row.submitted_at, ...extra });
};
const application = { service: 'event-host', experience: 'I have hosted thirty birthday parties.', references: [{ name: 'A', contact: '1' }, { name: 'B', contact: '2' }], confirm: true, credentials: [] };
let publicId;
const ask = async (extra = {}) => {
    const id = randomUUID();
    await clients.request({ userId: cam, email: 'cam@x.test' }, { id, provider: publicId, service: 'event-host', title: 'Party', startsAt: inDays(10).toISOString(), hours: 3, location: 'Oakland', details: '', name: 'Cam Client', phone: '5105550122', agree: true, ...extra });
    return id;
};
const jobFor = async (user, id) => (user === cam ? await clients.mine(cam) : (await providers.view(pat)).jobs).find(job => job.id === id);

test('certified providers', { skip }, async t => {
    await t.test('getting certified takes details, a signature, an application and every check', async () => {
        const details = { name: 'Pat Provider', phone: '5105550111', area: 'oakland', travelMiles: 20 };
        await rejects(providers.apply(pat, application), 409);
        await providers.save({ userId: pat, email: 'pat@x.test' }, details);
        await rejects(providers.apply(pat, application), 409); // not signed
        await rejects(providers.sign(pat, { version: AGREEMENT.version, signedName: 'Pat' }), 400);
        await pool.query("UPDATE service_providers SET area_label = '' WHERE user_id = $1", [pat]); // as people copied from deliveries have it
        await rejects(providers.sign(pat, { version: AGREEMENT.version, signedName: 'Pat Provider' }), 409);
        await providers.save({ userId: pat, email: 'pat@x.test' }, details);
        await providers.sign(pat, { version: AGREEMENT.version, signedName: 'Pat Provider' });
        await rejects(providers.apply(pat, { ...application, references: [] }), 400);
        await rejects(providers.apply(pat, { ...application, credentials: [{ key: 'first-aid', details: 'Red Cross', expires: '2020-01-01' }] }), 400);
        await rejects(providers.apply(pat, { ...application, service: 'food' }), 400); // the food handler card is required
        const soon = inDays(60).toISOString().slice(0, 10);
        await providers.apply(pat, { ...application, credentials: [{ key: 'first-aid', details: 'Red Cross', expires: soon }] });
        await rejects(decide('event-host', 'certify', { checks: { identity: true } }), 400);
        await rejects(decide('event-host', 'certify'), 400); // the paper wasn't seen
        await rejects(decide('event-host', 'certify', { submittedAt: new Date(0) }), 409);
        await rejects(reviewers.decide({ userId: pat }, { userId: pat, service: 'event-host', decision: 'certify', checks }), 403);
        await rejects(decide('event-host', 'return', { note: '' }), 400);
        await decide('event-host', 'certify', { seen: ['first-aid'] });
        const { certifiedUntil } = await certification('event-host');
        assert.ok(new Date(certifiedUntil) < inDays(62)); // ends with the paper, not after a year
        ({ me: { publicId } } = await providers.view(pat));
    });

    await t.test('renewing keeps someone certified; being paused doesn’t, and ends their applications', async () => {
        await providers.apply(pat, application);
        assert.ok((await certification('event-host')).certifiedUntil);
        await decide('event-host', 'certify');
        assert.ok(new Date((await certification('event-host')).certifiedUntil) > inDays(300));
        await decide('event-host', 'suspend');
        assert.equal((await certification('event-host')).certifiedUntil, null);
        await rejects(clients.profile(publicId), 404);
        await rejects(ask(), 404);
        await rejects(providers.apply(pat, application), 409);
        await decide('event-host', 'return');
        await providers.apply(pat, application);
        await decide('event-host', 'certify');
        await providers.listing(pat, { service: 'event-host', listed: true, about: 'Hello', rateCents: 5000, rateUnit: 'hour' });
    });

    await t.test('people find them by place, without private details', async () => {
        const mine = list => list.providers.filter(item => item.publicId === publicId);
        const [found] = mine(await clients.browse({ service: 'event-host', ...places.oakland }));
        assert.equal(found.name, 'Pat');
        assert.equal(mine(await clients.browse(places.fresno)).length, 0);
        const page = JSON.stringify([found, await clients.profile(publicId)]);
        for (const secret of ['pat@x.test', '5105550111', 'Provider', pat, 'thirty']) assert.ok(!page.includes(secret), secret);
        await rejects(clients.browse({ service: 'delivery' }), 400);
        await rejects(clients.browse({ lat: 'x', lng: 1 }), 400);
    });

    await t.test('at the listed rate it’s booked; above it, the organizer agrees first; never twice at once', async () => {
        await rejects(ask({ agree: false }), 400);
        await rejects(ask({ startsAt: inDays(-1).toISOString() }), 400);
        const first = await ask({ planId: 'recPlan1111111111' });
        assert.equal((await jobFor(pat, first)).client.phone, undefined);
        await rejects(providers.accept(cam, { id: first, priceCents: 1 }), 404);
        await providers.accept(pat, { id: first, priceCents: 15000 });
        assert.equal((await jobFor(cam, first)).status, 'booked');
        assert.equal((await jobFor(cam, first)).provider.phone, '5105550111');
        assert.equal((await jobFor(pat, first)).client.email, 'cam@x.test');
        const second = await ask({ startsAt: inDays(10.05).toISOString() });
        await rejects(providers.accept(pat, { id: second, priceCents: 15000 }), 409); // overlaps
        await providers.decline(pat, { id: second });
        const third = await ask({ startsAt: inDays(12).toISOString() });
        await providers.accept(pat, { id: third, priceCents: 20000 });
        assert.equal((await jobFor(cam, third)).status, 'offered');
        await rejects(clients.agree(cam, { id: third, priceCents: 15000 }), 409);
        await clients.agree(cam, { id: third, priceCents: 20000 });
        await either.cancel('client', cam, { id: third });
        await rejects(either.cancel('provider', pat, { id: third }), 409);
        await rejects(either.done('client', cam, { id: first }), 409); // hasn't started
        await rejects(clients.rate(cam, { id: first, stars: 5 }), 409);

        await pool.query("UPDATE service_jobs SET starts_at = now() - interval '4 hours', ends_at = now() - interval '1 hour' WHERE id = $1", [first]);
        await rejects(either.cancel('provider', pat, { id: first }), 409);
        await either.done('provider', pat, { id: first });
        await either.paid('client', cam, { id: first, how: 'Zelle' });
        assert.equal((await providers.view(pat)).earned.year, 15000);
        await rejects(clients.rate(pat, { id: first, stars: 5 }), 404);
        await clients.rate(cam, { id: first, stars: 1, comment: 'Left early' });
        await rejects(clients.rate(cam, { id: first, stars: 5 }), 409);
    });

    await t.test('a low rating goes to reviewers, stays private until there are three, and can be answered once', async () => {
        assert.ok(emails.some(({ kind }) => kind === 'low-rating'));
        assert.equal((await clients.profile(publicId)).comments.length, 0);
        const [rating] = (await providers.view(pat)).ratings;
        await providers.reply(pat, { ratingId: rating.id, reply: 'Sorry' });
        await rejects(providers.reply(pat, { ratingId: rating.id, reply: 'Again' }), 409);
        for (const stars of [5, 5]) await pool.query("INSERT INTO service_ratings (source, source_id, provider_user_id, service, stars) VALUES ('job', $1, $2, 'event-host', $3)", [randomUUID(), pat, stars]);
        const page = await clients.profile(publicId);
        assert.equal(page.services[0].rating.average, 3.7);
        assert.equal(page.comments[0].reply, 'Sorry');
        assert.ok((await reviewers.view({})).low.some(({ id }) => id === rating.id));
        await reviewers.lookedAt({ userId: boss }, { ratingId: rating.id, hide: true });
        assert.equal((await clients.profile(publicId)).services[0].rating.average, null); // two left
    });

    await t.test('once a day: unanswered requests close, and ending certifications get one reminder', async () => {
        const id = await ask({ startsAt: inDays(20).toISOString() });
        await pool.query("UPDATE service_jobs SET created_at = now() - interval '15 days' WHERE id = $1", [id]);
        await pool.query("UPDATE service_certifications SET certified_until = now() + interval '20 days' WHERE user_id = $1", [pat]);
        await desk.daily();
        await desk.daily();
        assert.equal((await jobFor(cam, id)).status, 'expired');
        assert.equal(emails.filter(({ kind, person }) => kind === 'ending' && person.user_id === pat).length, 1);
    });
});

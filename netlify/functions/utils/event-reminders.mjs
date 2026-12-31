// Reminders before an event, by email: a week before to guests who were invited and haven't answered, three
// days before to people who said maybe, and the day before to everyone who is going. On for every event
// with RSVPs or tickets; its host turns them off in "Event & tickets" (guestPage.reminders === false).
//
// What was sent is one shared record per plan in Blobs (`event-reminders`), noted before sending, so nobody
// gets one twice: { sent: { "<who>:<kind>:<date>": when }, stopped: { "<who>": when } }. A new date is
// reminded of again. `who` is a code for the address (emailKey), never the address itself.
import { guestRoleOf, isTicketed, ticketsOnSale } from '../../../utils/guestPageData.mjs';
import { ITEMS_TABLE } from './airtable-query.mjs';
import { airtable, eventAnswers, readEvent } from './event-answers.mjs';
import { planPage } from './event-ticket-orders.mjs';
import { planEventData } from './plan-event.mjs';
import { getPlanTeam, isRecordId } from './plan-team.mjs';
import { cleanEmail, emailKey } from './rsvp-links.mjs';
import { sharedPlanPeople } from './shared-plan-people.mjs';
import { listAnswers, planRsvps, withTicketHolders } from './shared-plan-rsvps.mjs';
import { sharedRecords } from './shared-record.mjs';

const DAY = 86400000;
const TIME_ZONE = 'America/Los_Angeles'; // days change here, as they do for ticket sales
const BATCH = 8;
/** How many days before. A second day where one was missed, except the last one. */
const DAYS = { going: [1], maybe: [3, 2], waiting: [7, 6] };
const RESTS = 2 * DAY; // nobody is asked again right after they were invited or answered
const reminders = () => sharedRecords('event-reminders');

export const stopReminders = (planId, email, records = reminders()) => records.change(planId, record =>
    ({ ...record, stopped: { ...record?.stopped, [emailKey(planId, email)]: new Date().toISOString() } }));

export const today = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: TIME_ZONE });
export const daysUntil = (date, day) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY);

/**
 * Who is due a reminder: [{ kind, email, name, answered, orders }], each address once.
 * @param answers  { userId, name, response, email?, updatedAt?, ticket? } of everyone who answered or has a ticket
 * @param invites  { email, joinedId, sentAt } of people invited as guests
 * @param users    Map of userId to { email, name, quiet }
 */
export function whoToRemind({ days, answers, invites, users, orders = [], members = [], asks = true, now = Date.now() }) {
    const kinds = Object.keys(DAYS).filter(kind => DAYS[kind].includes(days));
    const people = new Map();
    const quiet = new Set([...users.values()].filter(user => user.quiet).map(user => user.email));
    const add = (kind, email, details) => {
        if (kinds.includes(kind) && email && !quiet.has(email) && !people.has(email)) people.set(email, { kind, email, ...details });
    };
    const recent = time => Boolean(time) && now - Date.parse(time) < RESTS;
    const answered = new Set();
    for (const answer of answers) {
        const user = users.get(answer.userId);
        const email = user?.email || cleanEmail(answer.email);
        [user?.email, cleanEmail(answer.email)].filter(Boolean).forEach(known => answered.add(known));
        const theirs = orders.filter(order => (order.userId ? order.userId === answer.userId : cleanEmail(order.email) === email));
        const details = { name: user?.name || answer.name || '', answered: !String(answer.userId).startsWith('ticket-'), orders: theirs };
        if (answer.response === 'yes') add('going', email, details);
        if (answer.response === 'maybe' && !recent(answer.updatedAt)) add('maybe', email, details);
    }
    const answeredIds = new Set(answers.map(answer => answer.userId));
    for (const { email: address, joinedId, sentAt } of asks ? invites : []) {
        const email = cleanEmail(address);
        if (answered.has(email) || (joinedId && (answeredIds.has(joinedId) || !members.includes(joinedId))) || recent(sentAt)) continue;
        if (joinedId && users.get(joinedId)?.quiet) continue;
        add('waiting', email, { name: '', answered: false, orders: [] });
    }
    return [...people.values()];
}

/** Plans with a date in the coming days, soonest first. */
async function upcomingPlans(day) {
    const near = offset => `DATETIME_PARSE('${new Date(Date.parse(`${day}T00:00:00Z`) + offset * DAY).toISOString().slice(0, 10)}', 'YYYY-MM-DD')`;
    const query = new URLSearchParams({ filterByFormula: `AND(NOT({Archived}), IS_AFTER({Date}, ${near(-1)}), IS_BEFORE({Date}, ${near(9)}))`, 'sort[0][field]': 'Date' });
    const plans = [];
    let offset = null;
    do {
        if (offset) query.set('offset', offset);
        const page = await airtable(`Sessions?${query}`);
        plans.push(...page?.records || []);
        offset = page?.offset;
    } while (offset);
    return plans;
}

const byIds = ids => `OR(${ids.map(id => `RECORD_ID()='${id}'`).join(',')})`;
async function readAll(table, ids, fields) {
    const found = [];
    for (let start = 0; start < ids.length; start += 50) {
        const query = new URLSearchParams({ filterByFormula: byIds(ids.slice(start, start + 50)) });
        fields.forEach(field => query.append('fields[]', field));
        found.push(...(await airtable(`${table}?${query}`))?.records || []);
    }
    return found;
}
async function usersByIds(ids) {
    const users = await readAll('Users', ids, ['Email', 'Name', 'NotificationFrequency']);
    return new Map(users.map(({ id, fields }) => [id, { email: cleanEmail(fields.Email), name: fields.Name || '', quiet: fields.NotificationFrequency === 'None' }]));
}

/** "Rose garden, 1 Main St": the item marked as the location, or else the venue. Never one kept from guests. */
export async function whereItIs(plan, read = readAll) {
    let data = {};
    try { data = JSON.parse(plan.fields?.['Items with Variations'] || '{}') || {}; } catch { /* no items */ }
    const ids = Object.keys(data.lockedInItems || {}).filter(id => isRecordId(id) && guestRoleOf(data.guestPage, id) !== 'behind');
    if (!ids.length) return { where: '', address: false };
    const marked = ids.filter(id => guestRoleOf(data.guestPage, id) === 'location');
    const items = await read(ITEMS_TABLE, marked.length ? marked.slice(0, 1) : ids, ['Name', 'Location Details', 'Categories']);
    const venue = marked.length ? items[0] : items.find(({ fields }) => String(fields.Categories || '').toLowerCase().includes('venue'));
    if (!venue) return { where: '', address: false };
    const address = String(venue.fields['Location Details'] || '').split('\n\n')[0].replace(/\s*\n\s*/g, ', ').trim();
    const name = String(venue.fields.Name || '').trim();
    return { where: [address.toLowerCase().includes(name.toLowerCase()) ? '' : name, address].filter(Boolean).join(', '), address: Boolean(address) };
}

async function readInvites(planId, pool) {
    await sharedPlanPeople.sync(planId, pool);
    const { rows } = await pool.query("SELECT email, joined_user_id, sent_at FROM plan_email_invites WHERE session_id = $1 AND role = 'viewer'", [planId]);
    return rows.map(row => ({ email: row.email, joinedId: row.joined_user_id, sentAt: row.sent_at ? new Date(row.sent_at).toISOString() : null }));
}

const send = async details => (await import('./event-reminder-email.mjs')).sendReminder(details);

/** Send what is due today. Stops at the deadline; the next run goes on from there. */
export async function runReminders({ pool, deadline, now = new Date(), records = reminders(), rsvps = planRsvps({ getPool: async () => pool }), tickets = sharedRecords('event-tickets'),
    loadPlans = upcomingPlans, loadUsers = usersByIds, loadEvent = readEvent, loadInvites = readInvites, loadPlace = whereItIs, sendEmail = send }) {
    const day = today(now);
    const counts = { sent: 0, failed: 0 };
    for (const plan of await loadPlans(day)) {
        if (Date.now() >= deadline) break;
        try {
            await remindPlan(plan);
        } catch (error) {
            console.error('[event-reminders] A plan was skipped.', { planId: plan.id, name: error?.name, status: error?.status });
        }
    }
    return counts;

    async function remindPlan(plan) {
        const { date } = planEventData(plan, 'https://whatthefun.wtf');
        const days = date ? daysUntil(date, day) : -1;
        const page = planPage(plan);
        if (!Object.values(DAYS).flat().includes(days) || page?.reminders === false) return;
        const [rsvp, orders, event] = await Promise.all([rsvps.read(plan.id), page?.tickets ? tickets.read(plan.id).then(record => record?.orders || []) : [], loadEvent(plan)]);
        const held = orders.filter(order => ['paid', 'processing'].includes(order.status) && !order.test);
        const onSale = ticketsOnSale(page);
        if (!rsvp.open && !event && !onSale && !held.length) return;

        // On a published event, what people said there counts over an earlier answer to the plan.
        const own = eventAnswers(event);
        const onEvent = new Set(own.map(({ userId }) => userId));
        const said = [...own.map(answer => ({ ...answer, email: rsvp.emails?.[answer.userId] })), ...(rsvp.open || event ? listAnswers(rsvp).filter(({ userId }) => !onEvent.has(userId)) : [])];
        const answers = withTicketHolders(said, held);
        const invites = await loadInvites(plan.id, pool);
        const ids = [...new Set([...answers.map(({ userId }) => userId), ...invites.map(({ joinedId }) => joinedId)])].filter(isRecordId);
        // Something to answer: RSVPs, or a ticket to buy.
        const asks = onSale || ((rsvp.open || Boolean(event)) && !isTicketed(page));
        const due = whoToRemind({ days, answers, invites, users: await loadUsers(ids), orders: held, members: getPlanTeam(plan).members, asks, now: now.getTime() });
        if (!due.length) return;

        const place = await loadPlace(plan);
        for (let start = 0; start < due.length && Date.now() < deadline; start += BATCH) {
            const keyOf = person => `${emailKey(plan.id, person.email)}:${person.kind}:${date}`;
            const batch = due.slice(start, start + BATCH);
            let mine = [];
            await records.change(plan.id, record => {
                mine = batch.filter(person => !record?.sent?.[keyOf(person)] && !record?.stopped?.[emailKey(plan.id, person.email)]);
                if (!mine.length) return undefined;
                return { ...record, sent: { ...record?.sent, ...Object.fromEntries(mine.map(person => [keyOf(person), now.toISOString()])) } };
            });
            const failed = (await Promise.all(mine.map(person => sendEmail({ plan, person, place, days, rsvps: rsvp.open || Boolean(event), onSale }).then(() => null, error => {
                console.error('[event-reminders] One wasn’t sent.', { planId: plan.id, kind: person.kind, status: error?.code || error?.name });
                return person;
            })))).filter(Boolean);
            counts.sent += mine.length - failed.length;
            counts.failed += failed.length;
            // Tried again on the next run.
            if (failed.length) await records.change(plan.id, record => ({ ...record, sent: Object.fromEntries(Object.entries(record?.sent || {}).filter(([key]) => !failed.some(person => keyOf(person) === key))) }));
        }
    }
}

// A plan's RSVPs: whether they are on, and everyone's answer. One shared record per plan, so they stay
// the same in every release:
//
//   { open, openAt, openBy, answers: { userId: { name, response, partySize, createdAt, updatedAt } }, emails: { userId: email } }
//
// Someone who answered from their invitation without having an account is `email-<…>` (rsvp-links.mjs).
// `emails` has the address an answer was invited at, for the hosts and for matching it to the invitation.
//
// An answer that was taken back keeps `response: null`, so an older copy can't bring it back.
//
// Releases before this kept RSVPs in their own database (plan_rsvp_settings, plan_rsvps). What this
// release's database holds is still merged in, newest first, so nothing answered there is lost.
import { sharedRecords } from './shared-record.mjs';

const at = value => { const time = Date.parse(value); return Number.isFinite(time) ? time : 0; };
const iso = value => new Date(at(value)).toISOString();

async function readDatabase(pool, planId) {
    const [settings, answers] = await Promise.all([
        pool.query('SELECT open, updated_by, updated_at FROM plan_rsvp_settings WHERE plan_id = $1', [planId]),
        pool.query('SELECT user_id, name, response, party_size, created_at, updated_at FROM plan_rsvps WHERE plan_id = $1', [planId]),
    ]);
    return { setting: settings.rows[0] || null, answers: answers.rows };
}

/** The record with anything newer from the database, or the same record when there is nothing. */
export function mergeRsvps(record, { setting, answers }) {
    let merged = record || { open: false, answers: {} };
    if (setting && (!merged.openAt || at(setting.updated_at) > at(merged.openAt))) {
        merged = { ...merged, open: Boolean(setting.open), openAt: iso(setting.updated_at), openBy: setting.updated_by || null };
    }
    for (const row of answers) {
        const known = merged.answers[row.user_id];
        if (known && at(known.updatedAt) >= at(row.updated_at)) continue;
        merged = { ...merged, answers: { ...merged.answers, [row.user_id]: {
            name: row.name || null, response: row.response, partySize: row.party_size, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
        } } };
    }
    return merged;
}

export function planRsvps({ records = sharedRecords('plan-rsvps'), getPool = null, now = () => new Date().toISOString() } = {}) {
    async function fromDatabase(planId) {
        try {
            return await readDatabase(await getPool(), planId);
        } catch (error) {
            console.warn('[plan-rsvps] Earlier RSVPs could not be read.', { name: error?.name });
            return { setting: null, answers: [] };
        }
    }

    async function change(planId, edit) {
        const earlier = await fromDatabase(planId);
        return records.change(planId, record => edit(mergeRsvps(record, earlier)));
    }

    return {
        async read(planId) {
            const [record, earlier] = await Promise.all([records.read(planId), fromDatabase(planId)]);
            const merged = mergeRsvps(record, earlier);
            // Kept for the other releases, which can't see this one's database.
            return merged === record || !(merged.openAt || Object.keys(merged.answers).length)
                ? merged : records.change(planId, latest => { const next = mergeRsvps(latest, earlier); return next === latest ? undefined : next; });
        },
        setOpen: (planId, open, userId) => change(planId, record => ({ ...record, open, openAt: now(), openBy: userId })),
        answer: (planId, userId, { name, response, partySize = 1, email = null }) => change(planId, record => ({
            ...record, ...(email && { emails: { ...record.emails, [userId]: email } }),
            answers: { ...record.answers, [userId]: { name: name || null, response, partySize, createdAt: record.answers[userId]?.createdAt || now(), updatedAt: now() } },
        })),
        /** What someone answered before they had an account becomes their account's, unless they answered since. */
        adopt: (planId, from, user, { keep = true } = {}) => change(planId, record => {
            const waiting = record.answers[from];
            if (!waiting?.response) return record;
            const own = record.answers[user.id];
            const later = keep && !(own && at(own.updatedAt) >= at(waiting.updatedAt));
            return {
                ...record, emails: { ...record.emails, [user.id]: record.emails?.[from] || user.email },
                answers: { ...record.answers, [from]: { ...waiting, response: null, updatedAt: now() }, ...(later && { [user.id]: { ...waiting, name: user.name || waiting.name } }) }
            };
        }),
        /** Who an account was invited as, when its answer is kept on the published event. */
        noteEmail: (planId, userId, email) => change(planId, record => (record.emails?.[userId] === email ? record : { ...record, emails: { ...record.emails, [userId]: email } })),
    };
}

/**
 * The answers, with everyone who has a paid ticket as going. Nobody has to answer after paying, and a
 * ticket that is refunded stops counting by itself. Whoever said afterwards that they can't go isn't.
 * People who bought without an account are `ticket-<order id>`, with their email for the hosts.
 */
export function withTicketHolders(answers, orders = []) {
    const holders = new Map();
    for (const order of orders) {
        if (!['paid', 'processing'].includes(order.status) || order.test) continue;
        const key = order.userId || order.email;
        const held = holders.get(key) || { userId: order.userId || `ticket-${order.id}`, name: order.name, partySize: 0, createdAt: order.createdAt, ...(!order.userId && { email: order.email }) };
        held.partySize += order.quantity;
        held.updatedAt = order.paidAt || order.createdAt;
        holders.set(key, held);
    }
    const known = new Map(answers.map(answer => [answer.userId, answer]));
    for (const held of holders.values()) {
        const answer = known.get(held.userId) || (held.email && answers.find(({ email }) => email && email.toLowerCase() === held.email.toLowerCase())) || undefined;
        if (answer) held.userId = answer.userId;
        if (answer?.response === 'no' && at(answer.updatedAt) > at(held.updatedAt)) { known.set(held.userId, { ...answer, ticket: true }); continue; }
        known.set(held.userId, { ...held, ...answer, response: 'yes', ticket: true, partySize: Math.max(held.partySize, answer?.response === 'yes' ? answer.partySize : 0) });
    }
    return [...known.values()];
}

/** Everyone who has an answer, first come first. */
export const listAnswers = record => Object.entries(record?.answers || {})
    .filter(([, answer]) => answer.response)
    .map(([userId, answer]) => ({ userId, ...answer, ...(record.emails?.[userId] && { email: record.emails[userId] }) }))
    .sort((a, b) => at(a.createdAt) - at(b.createdAt));

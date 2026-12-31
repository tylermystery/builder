// /api/plan-rsvp: RSVPs for a plan that isn't published as an event.
//
//   GET  ?sessionId=                       whether RSVPs are open, and who answered what
//   POST { sessionId, response, partySize} your answer: 'yes', 'maybe', 'no', or null to take it back
//   PUT  { sessionId, open }               open or close RSVPs (plan owners)
//
// Whoever has a paid ticket is going without answering (withTicketHolders).
// Kept in one record that every release shares (utils/shared-plan-rsvps.mjs).
// Published events keep their answers on the event itself (see event-rsvp.ts).
import roster from './utils/plan-email-invites.mjs';
import { openPool, readPlan, readPlanRole } from './utils/plan-guests.mjs';
import { planEventData } from './utils/plan-event.mjs';
import { planPage } from './utils/event-ticket-orders.mjs';
import { sharedRecords } from './utils/shared-record.mjs';
import { listAnswers, planRsvps, withTicketHolders } from './utils/shared-plan-rsvps.mjs';
import { ticketsOnSale } from '../../utils/guestPageData.mjs';

const { getActor, getPlanTeam, isRecordId } = roster;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

const sellsTickets = plan => {
    try { return ticketsOnSale(JSON.parse(plan.fields?.['Items with Variations'] || '{}')?.guestPage); } catch { return false; }
};

async function emailConfirmation(plan, actor, response) {
    const user = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/Users/${actor.id}`, {
        headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` }, signal: AbortSignal.timeout(8000)
    }).then(result => (result.ok ? result.json() : null));
    const to = user?.fields?.Email || actor.email;
    if (!to) return false;
    // rsvp-email.js requires the mail package; naming it here is what puts it in this function's bundle.
    await import('@sendgrid/mail');
    const { default: rsvpEmail } = await import('./utils/rsvp-email.js');
    await rsvpEmail.sendRsvpEmail({ to, storeId: plan.fields?.Stores?.[0], rsvpType: response, userName: user?.fields?.Name || actor.name || 'there',
        eventData: planEventData(plan, process.env.SITE_URL || process.env.URL) });
    return true;
}

export function createPlanRsvpHandler({ getPool = openPool, load = readPlan, readRole = readPlanRole, sendEmail = emailConfirmation, rsvps = planRsvps({ getPool }), ticketOrders = sharedRecords('event-tickets') } = {}) {
    /** Without the orders, the answers people gave themselves still count. */
    async function ordersOf(plan) {
        if (!planPage(plan)?.tickets) return [];
        try {
            return (await ticketOrders.read(plan.id))?.orders || [];
        } catch (error) {
            console.error('[plan-rsvp] Ticket orders could not be read.', { name: error?.name });
            return [];
        }
    }

    return async request => {
        const { method } = request;
        if (!['GET', 'POST', 'PUT'].includes(method)) return json(405, { error: 'Method not allowed.' });
        const actor = getActor(request);
        const input = method === 'GET' ? Object.fromEntries(new URL(request.url).searchParams) : await request.json().catch(() => null);
        const { sessionId } = input || {};
        if (!isRecordId(sessionId)) return json(400, { error: 'Invalid plan.' });
        if (method !== 'GET' && !actor) return json(401, { error: 'Sign in to RSVP.' });
        try {
            const plan = await load(sessionId);
            if (!plan) return json(404, { error: 'This plan is no longer available.' });
            const role = await readRole(actor, plan, { pool: await getPool() });
            const { creatorId, owners } = getPlanTeam(plan);
            const canManage = role === 'owner' || (role === 'editor' && !creatorId && !owners.length);
            let record;
            let emailed;

            if (method === 'PUT') {
                if (!canManage) return json(403, { error: 'Only the plan’s owner can open or close RSVPs.' });
                if (typeof input.open !== 'boolean') return json(400, { error: 'Invalid request.' });
                record = await rsvps.setOpen(sessionId, input.open, actor.id);
            } else record = await rsvps.read(sessionId);

            if (method === 'POST') {
                const { response = null } = input;
                if (response !== null && !['yes', 'maybe', 'no'].includes(response)) return json(400, { error: 'Choose yes, maybe or no.' });
                const before = record.answers[actor.id]?.response || null;
                if (response !== null && !record.open) return json(409, { error: 'RSVPs are not open for this plan.' });
                if (response === 'yes' && role === 'guest' && sellsTickets(plan)) return json(409, { error: 'This event is ticketed. Get a ticket to say you’re going.' });
                if (response !== null || before) {
                    const partySize = Math.min(Math.max(Math.floor(Number(input.partySize)) || 1, 1), 99);
                    record = await rsvps.answer(sessionId, actor.id, { name: actor.name.slice(0, 100), response, partySize });
                }
                if (response && response !== 'no' && response !== before) {
                    // The answer is saved either way; the reply says whether the email went out.
                    emailed = await sendEmail(plan, actor, response).catch(error => {
                        console.error('plan-rsvp email failed:', error?.message || error);
                        return false;
                    });
                }
            }

            const answers = withTicketHolders(listAnswers(record), await ordersOf(plan));
            const manages = ['owner', 'editor'].includes(role);
            const counts = { yes: 0, maybe: 0, no: 0 };
            for (const answer of answers) counts[answer.response] += answer.partySize;
            const mine = actor && answers.find(answer => answer.userId === actor.id);
            return json(200, {
                open: Boolean(record.open), canManage, counts, ...(emailed === undefined ? {} : { emailed }),
                mine: mine ? { response: mine.response, partySize: mine.partySize, ...(mine.ticket && { ticket: true }) } : null,
                // Names are for people who are signed in, not for everyone the link reaches.
                responses: actor ? answers.map(({ userId, name, response, partySize, ticket, email }) => ({ userId, name: name || 'Guest', response, partySize, ...(ticket && { ticket }), ...(manages && email && { email }) })) : []
            });
        } catch (error) {
            console.error('plan-rsvp failed:', error?.message || error);
            return json(503, { error: 'RSVPs are temporarily unavailable.' });
        }
    };
}

export default createPlanRsvpHandler();
export const config = { path: '/api/plan-rsvp' };

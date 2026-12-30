// /api/event-tickets: buying tickets for an event, and what its hosts see of the orders. No account is
// needed to buy. The rules are in utils/event-ticket-orders.mjs.
//
//   GET  ?planId                    kinds and prices, how many are left, ways to pay, terms, and the visitor's own orders;
//                                   for owners and editors, everyone's. A browser names the orders it made in
//                                   the X-Ticket-Orders header, as "id:key,id:key".
//   POST { planId, action, … }
//        start    { type, tickets: { kind: how many }, name, email, totalCents, orderId?, key? }  hold spots, begin a card or bank payment
//        direct   { method, tickets, name, email, totalCents, orderId, key }  hold spots, pay the store directly
//        finish / release { orderId, key }                                     after paying, or without
//        paid / cancelled / refunded { orderId }                               owners and editors, by hand
import { createTicketOffice } from './utils/event-ticket-orders.mjs';
import roster from './utils/plan-email-invites.mjs';
import { openPool, readPlan, readPlanRole } from './utils/plan-guests.mjs';
import { airtable } from './store-settings.mjs';

const { getActor, isRecordId } = roster;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const loadStore = id => (isRecordId(id) ? airtable(`Stores/${id}`) : null);

const ownOrders = request => (request.headers.get('x-ticket-orders') || '').split(',').slice(0, 30)
    .map(pair => pair.trim().split(':')).filter(([id, key]) => id && key).map(([id, key]) => ({ id, key }));

export function createEventTicketsHandler({ office = createTicketOffice({ loadPlan: readPlan, loadStore }), load = readPlan, readRole = readPlanRole, getPool = openPool } = {}) {
    return async function eventTickets(request) {
        if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        const input = request.method === 'GET' ? Object.fromEntries(new URL(request.url).searchParams) : await request.json().catch(() => null);
        if (!isRecordId(input?.planId)) return json(400, { error: 'Invalid event.' });
        const { planId, action } = input;
        const actor = getActor(request);
        const manages = async () => {
            if (!actor) return false;
            const plan = await load(planId);
            return Boolean(plan) && ['owner', 'editor'].includes(await readRole(actor, plan, { pool: await getPool() }));
        };
        try {
            if (request.method === 'GET') return json(200, await office.info(planId, { userId: actor?.id, keys: ownOrders(request), manages: await manages() }));
            if (action === 'start') return json(200, await office.start(planId, input, actor));
            if (action === 'direct') return json(200, await office.payDirect(planId, input, actor));
            if (action === 'finish' || action === 'release') return json(200, await office.finish(planId, input, action === 'release'));
            if (['paid', 'cancelled', 'refunded'].includes(action)) {
                if (!await manages()) return json(403, { error: 'Only this event’s owners and editors can do that.' });
                await office.byHand(planId, input, actor);
                return json(200, await office.info(planId, { userId: actor.id, manages: true }));
            }
            return json(400, { error: 'Unknown request.' });
        } catch (error) {
            if (error?.status && error.status !== 502) return json(error.status, { error: error.message, ...(error.changed && { changed: true }) });
            console.error('[event-tickets]', { action, name: error?.name, type: error?.type, code: typeof error?.code === 'string' ? error.code : null });
            return json(error?.status || 503, { error: error?.status === 502 ? error.message : 'Tickets are temporarily unavailable. Try again shortly.' });
        }
    };
}

export default createEventTicketsHandler();
export const config = { path: '/api/event-tickets' };

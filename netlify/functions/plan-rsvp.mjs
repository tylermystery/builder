// /api/plan-rsvp: RSVPs for a plan that isn't published as an event.
//
//   GET  ?sessionId=                       whether RSVPs are open, and who answered what
//   POST { sessionId, response, partySize} your answer: 'yes', 'maybe', 'no', or null to take it back
//   PUT  { sessionId, open }               open or close RSVPs (plan owners)
//   POST { sessionId, link, reminders: false }, or ?stop=<link>   no more reminders of this event
//
// `link` (or X-Rsvp-Link when reading) is the signed link in a guest's emails (utils/rsvp-links.mjs). It
// answers for the address it was sent to without signing in, also on a published event. What someone
// answered that way becomes their account's once they sign in with that address.
//
// Whoever has a paid ticket is going without answering (withTicketHolders).
// Kept in one record that every release shares (utils/shared-plan-rsvps.mjs).
// Published events keep their answers on the event itself (see event-rsvp.ts).
import roster from './utils/plan-email-invites.mjs';
import { openPool, readPlan, readPlanRole } from './utils/plan-guests.mjs';
import { planEventData } from './utils/plan-event.mjs';
import { planPage } from './utils/event-ticket-orders.mjs';
import { sharedRecords } from './utils/shared-record.mjs';
import { sharedPlanPeople } from './utils/shared-plan-people.mjs';
import { listAnswers, planRsvps, withTicketHolders } from './utils/shared-plan-rsvps.mjs';
import { cleanEmail, emailKey, readRsvpLink, rsvpLinkUrl } from './utils/rsvp-links.mjs';
import { answerEvent, eventAnswer, findUserByEmail, readEvent } from './utils/event-answers.mjs';
import { stopReminders } from './utils/event-reminders.mjs';
import { ticketsOnSale } from '../../utils/guestPageData.mjs';

const { getActor, getPlanTeam, isRecordId } = roster;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

const sellsTickets = plan => {
    try { return ticketsOnSale(JSON.parse(plan.fields?.['Items with Variations'] || '{}')?.guestPage); } catch { return false; }
};

async function emailConfirmation(plan, actor, response) {
    const user = !isRecordId(actor.id) ? null : await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/Users/${actor.id}`, {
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

export function createPlanRsvpHandler({ getPool = openPool, load = readPlan, readRole = readPlanRole, sendEmail = emailConfirmation, rsvps = planRsvps({ getPool }), ticketOrders = sharedRecords('event-tickets'), loadEvent = readEvent, saveEvent = answerEvent, findUser = findUserByEmail, stop = stopReminders } = {}) {
    /** Whether this address is invited to the plan. Taking the invitation back ends its link. */
    async function isInvited(planId, email, pool) {
        await sharedPlanPeople.sync(planId, pool);
        return (await pool.query('SELECT 1 FROM plan_email_invites WHERE session_id = $1 AND email = $2 LIMIT 1', [planId, email])).rows.length > 0;
    }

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
        const url = new URL(request.url);
        if (url.searchParams.has('stop')) {
            const to = readRsvpLink(url.searchParams.get('stop'));
            if (!to) return json(400, { error: 'This link isn’t complete. Open it again from the email.' });
            // Mail programs open links by themselves, so only the page asks for it (or a mail program's own button).
            if (method === 'GET') return new Response(null, { status: 302, headers: { Location: `${rsvpLinkUrl(url.origin, to.planId, to.email)}&reminders=off` } });
            try { await stop(to.planId, to.email); return json(200, { reminders: false }); } catch { return json(503, { error: 'That couldn’t be saved. Try again shortly.' }); }
        }
        const actor = getActor(request);
        const input = method === 'GET' ? Object.fromEntries(url.searchParams) : await request.json().catch(() => null);
        const { sessionId } = input || {};
        if (!isRecordId(sessionId)) return json(400, { error: 'Invalid plan.' });
        const given = method === 'GET' ? request.headers.get('x-rsvp-link') : method === 'POST' && input.link;
        const link = given ? readRsvpLink(given) : null;
        if (given && link?.planId !== sessionId && method !== 'GET') return json(400, { error: 'This link is for another event.' });
        const invited = link?.planId === sessionId ? link.email : '';
        if (method === 'POST' && input.reminders === false) {
            if (!invited) return json(400, { error: 'This link isn’t complete. Open it again from the email.' });
            try { await stop(sessionId, invited); return json(200, { reminders: false }); } catch { return json(503, { error: 'That couldn’t be saved. Try again shortly.' }); }
        }
        if (method !== 'GET' && !actor && !(method === 'POST' && invited)) return json(401, { error: 'Sign in to RSVP.' });
        try {
            const plan = await load(sessionId);
            if (!plan) return json(404, { error: 'This plan is no longer available.' });
            const pool = await getPool();
            const role = await readRole(actor, plan, { pool });
            const { creatorId, owners } = getPlanTeam(plan);
            const canManage = role === 'owner' || (role === 'editor' && !creatorId && !owners.length);
            let record;
            let emailed;
            let changedEvent = null; // the published event's lists, when this changed them

            if (method === 'PUT') {
                if (!canManage) return json(403, { error: 'Only the plan’s owner can open or close RSVPs.' });
                if (typeof input.open !== 'boolean') return json(400, { error: 'Invalid request.' });
                record = await rsvps.setOpen(sessionId, input.open, actor.id);
            } else record = await rsvps.read(sessionId);

            // Whoever is asking: signed in, or the address the link was sent to.
            const usesLink = Boolean(invited) && !actor;
            const waitingKey = !usesLink && actor?.email && process.env.JWT_SECRET ? emailKey(sessionId, actor.email) : null;
            const adopts = Boolean(waitingKey && record.answers[waitingKey]?.response);
            const event = plan.fields?.LinkedItem?.length && (invited || adopts) ? await loadEvent(plan) : null;
            const account = usesLink ? await findUser(invited) : null;
            const person = usesLink ? account || { id: emailKey(sessionId, invited), email: invited, name: '' } : actor;
            const onEvent = Boolean(event && isRecordId(person?.id));

            if (adopts) {
                const { response } = record.answers[waitingKey];
                if (event && !eventAnswer(event, actor.id)) changedEvent = await saveEvent(event.id, actor.id, response);
                record = await rsvps.adopt(sessionId, waitingKey, actor, { keep: !event });
            }

            if (method === 'POST' && invited) {
                const known = record.answers[person.id]?.response || eventAnswer(event, person.id);
                if (usesLink && !known && !await isInvited(sessionId, invited, pool)) return json(403, { error: 'This invitation is no longer active. Ask the host for a new one.' });
            }

            if (method === 'POST') {
                const { response = null } = input;
                if (response !== null && !['yes', 'maybe', 'no'].includes(response)) return json(400, { error: 'Choose yes, maybe or no.' });
                const before = (onEvent ? eventAnswer(event, person.id) : record.answers[person.id]?.response) || null;
                if (response !== null && !record.open && !event) return json(409, { error: 'RSVPs are not open for this plan.' });
                if (response === 'yes' && role === 'guest' && sellsTickets(plan)) return json(409, { error: 'This event is ticketed. Get a ticket to say you’re going.' });
                if (response !== null || before) {
                    // Someone on the team who opens a link is answering for themselves, not for who was invited.
                    const email = invited && (role === 'guest' || usesLink) ? invited : null;
                    if (onEvent) {
                        changedEvent = await saveEvent(event.id, person.id, response);
                        if (email) record = await rsvps.noteEmail(sessionId, person.id, email);
                    } else {
                        const partySize = Math.min(Math.max(Math.floor(Number(input.partySize ?? (invited ? record.answers[person.id]?.partySize : 1))) || 1, 1), 99);
                        record = await rsvps.answer(sessionId, person.id, { name: person.name.slice(0, 100), response, partySize, email });
                    }
                }
                if (response && response !== 'no' && response !== before) {
                    // The answer is saved either way; the reply says whether the email went out.
                    emailed = await sendEmail(plan, person, response).catch(error => {
                        console.error('plan-rsvp email failed:', error?.message || error);
                        return false;
                    });
                }
            }

            const answers = withTicketHolders(listAnswers(record), await ordersOf(plan));
            const manages = ['owner', 'editor'].includes(role);
            const counts = { yes: 0, maybe: 0, no: 0 };
            for (const answer of answers) counts[answer.response] += answer.partySize;
            const now = changedEvent || event;
            const saidOnEvent = onEvent && now ? eventAnswer(now, person.id) : null;
            const mine = saidOnEvent ? { response: saidOnEvent, partySize: 1 }
                : person && answers.find(answer => answer.userId === person.id || (usesLink && answer.ticket && cleanEmail(answer.email) === invited));
            return json(200, {
                open: Boolean(record.open), canManage, counts, ...(emailed === undefined ? {} : { emailed }),
                ...(changedEvent && { event: changedEvent }), ...(manages && record.emails && { emails: record.emails }),
                ...(usesLink && mine && onEvent && { counted: true }),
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

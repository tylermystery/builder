// /api/plan-rsvp: RSVPs for a plan that isn't published as an event.
//
//   GET  ?sessionId=                       whether RSVPs are open, and who answered what
//   POST { sessionId, response, partySize} your answer: 'yes', 'maybe', 'no', or null to take it back
//   PUT  { sessionId, open }               open or close RSVPs (plan owners)
//
// Published events keep their answers on the event itself (see event-rsvp.ts).
import roster from './utils/plan-email-invites.mjs';
import { openPool, readPlan, readPlanRole } from './utils/plan-guests.mjs';

const { getActor, getPlanTeam, isRecordId } = roster;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

/** What the confirmation email says about a plan. */
export function planEventData(plan, baseUrl) {
    const fields = plan.fields || {};
    let details = {};
    try { details = JSON.parse(fields['Items with Variations'] || '{}')?.eventDetails || {}; } catch { /* the plan's own fields are enough */ }
    const date = String(fields.Date || details.date || '').slice(0, 10);
    const url = new URL('/', baseUrl);
    url.searchParams.set('session', plan.id);
    url.searchParams.set('view', 'present');
    return {
        name: fields.Name || details.eventName || 'Your event',
        description: fields.Goals || details.goals || '',
        location: typeof details.location === 'string' ? details.location : '',
        date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '',
        time: details.startTime || '',
        duration: Math.min(Math.max(Math.round(parseFloat(details.duration)) || 2, 1), 72),
        wtfLink: url.href
    };
}

async function emailConfirmation(plan, actor, response) {
    const user = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/Users/${actor.id}`, {
        headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` }, signal: AbortSignal.timeout(8000)
    }).then(result => (result.ok ? result.json() : null));
    const to = user?.fields?.Email || actor.email;
    if (!to) return false;
    const { default: rsvpEmail } = await import('./utils/rsvp-email.js');
    await rsvpEmail.sendRsvpEmail({ to, storeId: plan.fields?.Stores?.[0], rsvpType: response, userName: user?.fields?.Name || actor.name || 'there',
        eventData: planEventData(plan, process.env.SITE_URL || process.env.URL) });
    return true;
}

export function createPlanRsvpHandler({ getPool = openPool, load = readPlan, readRole = readPlanRole, sendEmail = emailConfirmation } = {}) {
    return async request => {
        const { method } = request;
        if (!['GET', 'POST', 'PUT'].includes(method)) return json(405, { error: 'Method not allowed.' });
        const actor = getActor(request);
        const input = method === 'GET' ? Object.fromEntries(new URL(request.url).searchParams) : await request.json().catch(() => null);
        const { sessionId } = input || {};
        if (!isRecordId(sessionId)) return json(400, { error: 'Invalid plan.' });
        if (method !== 'GET' && !actor) return json(401, { error: 'Sign in to RSVP.' });
        try {
            const pool = await getPool();
            const plan = await load(sessionId);
            if (!plan) return json(404, { error: 'This plan is no longer available.' });
            const role = await readRole(actor, plan, { pool });
            const { creatorId, owners } = getPlanTeam(plan);
            const canManage = role === 'owner' || (role === 'editor' && !creatorId && !owners.length);
            let emailed;

            if (method === 'PUT') {
                if (!canManage) return json(403, { error: 'Only the plan’s owner can open or close RSVPs.' });
                if (typeof input.open !== 'boolean') return json(400, { error: 'Invalid request.' });
                await pool.query(`INSERT INTO plan_rsvp_settings (plan_id, open, updated_by) VALUES ($1, $2, $3)
                    ON CONFLICT (plan_id) DO UPDATE SET open = EXCLUDED.open, updated_by = EXCLUDED.updated_by, updated_at = now()`, [sessionId, input.open, actor.id]);
            }
            const open = Boolean((await pool.query('SELECT open FROM plan_rsvp_settings WHERE plan_id = $1', [sessionId])).rows[0]?.open);

            if (method === 'POST') {
                const { response = null } = input;
                if (response !== null && !['yes', 'maybe', 'no'].includes(response)) return json(400, { error: 'Choose yes, maybe or no.' });
                if (response === null) {
                    await pool.query('DELETE FROM plan_rsvps WHERE plan_id = $1 AND user_id = $2', [sessionId, actor.id]);
                } else {
                    if (!open) return json(409, { error: 'RSVPs are not open for this plan.' });
                    const partySize = Math.min(Math.max(Math.floor(Number(input.partySize)) || 1, 1), 99);
                    const before = (await pool.query('SELECT response FROM plan_rsvps WHERE plan_id = $1 AND user_id = $2', [sessionId, actor.id])).rows[0]?.response;
                    await pool.query(`INSERT INTO plan_rsvps (plan_id, user_id, name, response, party_size) VALUES ($1, $2, $3, $4, $5)
                        ON CONFLICT (plan_id, user_id) DO UPDATE SET name = EXCLUDED.name, response = EXCLUDED.response,
                            party_size = EXCLUDED.party_size, updated_at = now()`, [sessionId, actor.id, actor.name.slice(0, 100) || null, response, partySize]);
                    if (response !== 'no' && response !== before) {
                        // The answer is saved either way; the reply says whether the email went out.
                        emailed = await sendEmail(plan, actor, response).catch(error => {
                            console.error('plan-rsvp email failed:', error?.message || error);
                            return false;
                        });
                    }
                }
            }

            const { rows } = await pool.query('SELECT user_id, name, response, party_size FROM plan_rsvps WHERE plan_id = $1 ORDER BY created_at', [sessionId]);
            const counts = { yes: 0, maybe: 0, no: 0 };
            for (const row of rows) counts[row.response] += row.party_size;
            const mine = actor && rows.find(row => row.user_id === actor.id);
            return json(200, {
                open, canManage, counts, ...(emailed === undefined ? {} : { emailed }),
                mine: mine ? { response: mine.response, partySize: mine.party_size } : null,
                // Names are for people who are signed in, not for everyone the link reaches.
                responses: actor ? rows.map(row => ({ userId: row.user_id, name: row.name || 'Guest', response: row.response, partySize: row.party_size })) : []
            });
        } catch (error) {
            console.error('plan-rsvp failed:', error?.message || error);
            return json(503, { error: 'RSVPs are temporarily unavailable.' });
        }
    };
}

export default createPlanRsvpHandler();
export const config = { path: '/api/plan-rsvp' };

// /api/event-page: what an event's collaborators change on its full-screen page, from the page itself.
//
//   GET  ?planId                                          { canEdit }
//   POST { planId, operationId, style, sway, page }       saves the three together
//
// `style` and `sway` are codes ('' for the store's look), `page` is in utils/eventPageDesign.mjs. The save
// goes through the same checks, locks and history as any other change to the plan, and changes nothing else in it.
import { getDatabase } from '@netlify/database';
import { handlePlanWrite, readHistoryAccess } from './plan-write.mjs';
import roster from './utils/plan-email-invites.mjs';
import { decodeStyle, encodeStyle } from '../../utils/storeStyle.mjs';
import { decodeSway } from '../../utils/backgroundSway.mjs';
import { cleanDesign } from '../../utils/eventPageDesign.mjs';

const { getActor, isRecordId } = roster;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const KEYS = ['style', 'sway', 'page'];

/** The guest settings with the page's choices in place of the earlier ones. */
export function withEventPage(guestPage, { style, sway, page }) {
    const next = { join: 'rsvp', items: {}, tickets: { general: {} }, ...guestPage };
    for (const key of KEYS) delete next[key];
    if (style) next.style = style;
    if (style && sway) next.sway = sway;
    if (page) next.page = page;
    return next;
}

export function createEventPageHandler({ getPool = () => getDatabase().pool, save = handlePlanWrite, access = readHistoryAccess } = {}) {
    return async request => {
        if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        const actor = getActor(request);
        const input = request.method === 'GET' ? Object.fromEntries(new URL(request.url).searchParams) : await request.json().catch(() => null);
        if (!isRecordId(input?.planId)) return json(400, { error: 'Invalid event.' });
        if (request.method === 'GET') {
            if (!actor) return json(200, { canEdit: false });
            try {
                return json(200, { canEdit: Boolean((await access(actor, input.planId, { pool: getPool() }))?.editor) });
            } catch (error) {
                console.error('event-page access failed:', error?.message || error);
                return json(503, { error: 'This page’s settings are temporarily unavailable.' });
            }
        }
        if (!actor) return json(401, { error: 'Sign in again to save changes.' });
        const look = input.style ? decodeStyle(input.style) : null;
        if ((input.style && !look) || (input.sway && !decodeSway(input.sway))) return json(400, { error: 'That look isn’t available.' });
        const chosen = { style: look ? encodeStyle(look) : '', sway: look && input.sway ? input.sway : '', page: cleanDesign(input.page) };
        // plan-write reads the plan once it has it to itself, and `edit` changes that copy.
        const write = new Request(request.url, {
            method: 'PATCH', headers: { authorization: request.headers.get('authorization'), 'content-type': 'application/json' },
            body: JSON.stringify({ table: 'Sessions', record: input.planId, operationId: input.operationId, data: { fields: { 'Items with Variations': JSON.stringify(chosen) } } })
        });
        const response = await save(write, getPool(), { requireEditor: true, edit: fields => {
            const data = JSON.parse(fields['Items with Variations'] || '{}');
            return { 'Items with Variations': JSON.stringify({ ...data, guestPage: withEventPage(data.guestPage, chosen) }, null, 2) };
        } });
        if (response.ok) return json(200, chosen);
        const problem = await response.json().catch(() => null);
        return json(response.status, { error: response.status === 403 ? 'Only this event’s collaborators can change its page.' : typeof problem?.error === 'string' ? problem.error : 'The page could not be saved. Try again.' });
    };
}

export default createEventPageHandler();
export const config = { path: '/api/event-page' };

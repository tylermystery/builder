// POST /api/chat-finished { planId, messageIds, done, operationId }: finish chats, or open them again,
// in a plan that isn't the one open in the browser (the organizing board shows several).
//
// Finished chats are kept with the plan's saved details. This changes only them, in the stored copy, through
// the same checks, locks and history as any other change to the plan.
import { getDatabase } from '@netlify/database';
import { handlePlanWrite } from './plan-write.mjs';
import roster from './utils/plan-email-invites.mjs';

const { getActor, isRecordId } = roster;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const MOST = 50;

/** The plan's saved details with these chats finished, or open again. */
export function withFinishedChats(data, messageIds, done, by) {
    const finished = { ...data.eventDetails?._resolvedChatThreads };
    for (const id of messageIds) {
        if (done) finished[id] = by;
        else delete finished[id];
    }
    return { ...data, eventDetails: { ...data.eventDetails, _resolvedChatThreads: finished } };
}

export function createChatFinishedHandler({ getPool = () => getDatabase().pool, save = handlePlanWrite, now = () => new Date() } = {}) {
    return async request => {
        if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
        const actor = getActor(request);
        if (!actor) return json(401, { error: 'Sign in again to save changes.' });
        const { planId, messageIds, done, operationId } = await request.json().catch(() => null) || {};
        if (!isRecordId(planId) || !Array.isArray(messageIds) || !messageIds.length || messageIds.length > MOST || !messageIds.every(isRecordId) || typeof done !== 'boolean') {
            return json(400, { error: 'Choose which chats to change.' });
        }
        const by = { by: actor.id, byName: actor.name || null, at: now().toISOString() };
        // plan-write reads the plan once it has it to itself, and `edit` changes that copy. What is sent says only what was asked.
        const write = new Request(request.url, {
            method: 'PATCH', headers: { authorization: request.headers.get('authorization'), 'content-type': 'application/json' },
            body: JSON.stringify({ table: 'Sessions', record: planId, operationId, data: { fields: { 'Items with Variations': JSON.stringify({ messageIds, done }) } } })
        });
        const response = await save(write, getPool(), { requireEditor: true, edit: fields => ({
            'Items with Variations': JSON.stringify(withFinishedChats(JSON.parse(fields['Items with Variations'] || '{}'), messageIds, done, by), null, 2)
        }) });
        if (response.ok) return json(200, { ok: true });
        return json(response.status, { error: response.status === 403 ? 'You need edit access to that plan.' : 'The chat could not be saved. Please try again.' });
    };
}

export default createChatFinishedHandler();
export const config = { path: '/api/chat-finished' };

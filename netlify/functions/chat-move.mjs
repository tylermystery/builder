// Move one open chat, with its replies and reactions, to another plan.
//
// POST /api/chat-move { sourcePlanId, destinationPlanId, messageId } -> { movedMessageIds }
//
// Chats that are (or contain) a task move with that task instead: see task-move.js.
import { randomUUID } from 'node:crypto';
import { getDatabase } from '@netlify/database';
import { airtable, canEditPlan, getPlanMessages, getUser, readTaskPlanAccess } from './task-move.js';
import { listRecords } from './utils/task-plan-access.mjs';
import { appendPlanRecords, buildPlanChanges, recordId } from './utils/plan-replay.mjs';
import { ensureBaseline } from './plan-write.mjs';
import { ChatMoveError, selectChatThread, chatMoveUpdates } from './utils/chat-move-data.mjs';
import roster from './utils/plan-email-invites.mjs';

const isRecordId = value => typeof value === 'string' && recordId.test(value);
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const messageFields = ['SessionID', 'ParentMessageID', 'Item Link', 'Content', 'SenderID', 'IsDeleted'];

// Replies are normally on the plan already; pick up any the plan's list missed.
async function readThread(planId, messageId) {
    const byId = new Map((await getPlanMessages(planId)).map(record => [record.id, record]));
    const root = await airtable(`Messages/${messageId}`);
    if (root) byId.set(root.id, root);
    const checked = new Set();
    let pending = [messageId];
    while (pending.length) {
        const ids = pending.slice(0, 40);
        ids.forEach(id => checked.add(id));
        const replies = await listRecords('Messages', `OR(${ids.map(id => `{ParentMessageID}='${id}'`).join(',')})`, messageFields);
        for (const reply of replies) if (ids.includes(reply.fields?.ParentMessageID)) byId.set(reply.id, reply);
        pending = [...new Set([...pending.slice(40), ...replies.map(reply => reply.id)])].filter(id => !checked.has(id));
    }
    return [...byId.values()];
}

async function patchMessages(updates) {
    const saved = [];
    for (let start = 0; start < updates.length; start += 10) {
        const page = await airtable('Messages', { method: 'PATCH', body: JSON.stringify({ records: updates.slice(start, start + 10) }) });
        saved.push(...(page?.records || []));
    }
    return saved;
}

export async function handleChatMove(request) {
    if (request.method !== 'POST') return json(405, { error: 'Method not allowed' });
    const user = getUser(request);
    if (!user) return json(401, { error: 'Sign in to move chats.' });
    const { sourcePlanId, destinationPlanId, messageId } = await request.json().catch(() => null) || {};
    if (![sourcePlanId, destinationPlanId, messageId].every(isRecordId) || sourcePlanId === destinationPlanId) {
        return json(400, { error: 'Choose a different plan for this chat.' });
    }
    const actor = roster.getActor(request) || { id: user.userId, name: user.name };

    let client;
    try {
        const { plan: sourceAccess, storeId, permissions } = await readTaskPlanAccess(user, sourcePlanId);
        if (!canEditPlan(sourceAccess, user.userId, storeId, permissions)) return json(403, { error: 'You need edit access to this plan.' });
        if (!canEditPlan(await airtable(`Sessions/${destinationPlanId}`), user.userId, storeId, permissions)) {
            return json(403, { error: 'You need edit access to the destination plan.' });
        }

        // The same locks saves to either plan take, so a reply can't be left behind.
        const pool = getDatabase().pool;
        client = await pool.connect();
        await client.query('BEGIN');
        for (const id of [sourcePlanId, destinationPlanId].sort()) {
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 320))', [id]);
        }
        const [source, destination] = await Promise.all([airtable(`Sessions/${sourcePlanId}`), airtable(`Sessions/${destinationPlanId}`)]);
        let links;
        try { links = JSON.parse(source.fields?.['Items with Variations'] || '{}')?.eventDetails?._commentTaskLinks || {}; }
        catch { throw new ChatMoveError('This plan could not be read. Reload and try again.'); }
        const thread = selectChatThread(await readThread(sourcePlanId, messageId), { messageId, sourcePlanId, links });
        const updates = chatMoveUpdates(thread, destinationPlanId);
        for (const plan of [source, destination]) await ensureBaseline(client, plan.id, plan);

        const operationId = randomUUID();
        await pool.query(`INSERT INTO plan_replay_operations (id, fingerprint, plan_ids, outcome) VALUES ($1, $2, $3, 'pending')`,
            [operationId, 'chat-move', [sourcePlanId, destinationPlanId].sort()]);

        let saved;
        try {
            saved = await patchMessages(updates.map(({ id, after }) => ({ id, fields: after })));
        } catch {
            // Part of it may have been saved, so put all of it back.
            const restored = await patchMessages(updates.map(({ id, before }) => ({ id, fields: before }))).then(() => true, () => false);
            if (restored) await pool.query("UPDATE plan_replay_operations SET outcome = 'rejected' WHERE id = $1", [operationId]).catch(() => {});
            return json(502, { error: restored ? 'The chat could not be moved. Nothing was changed. Try again.'
                : 'The move could not be verified. Reload both plans before trying again.' });
        }

        // The chat has moved. Plan History is recorded best effort from here on.
        try {
            const savedById = new Map(saved.map(record => [record.id, record]));
            const afterById = new Map(updates.map(update => [update.id, update.after]));
            const pairs = thread.map(previous => ({ previous,
                current: savedById.get(previous.id) || { ...previous, fields: { ...previous.fields, ...afterById.get(previous.id) } } }));
            const count = `${thread.length} message${thread.length === 1 ? '' : 's'}`;
            for (const planId of [sourcePlanId, destinationPlanId]) {
                await appendPlanRecords(client, planId, actor, [{ type: 'chat',
                    text: `Moved a chat ${planId === sourcePlanId ? 'to another plan' : 'into this plan'} (${count})` }],
                buildPlanChanges('Messages', pairs, planId).records, operationId);
            }
            await client.query("UPDATE plan_replay_operations SET outcome = 'committed' WHERE id = $1", [operationId]);
            await client.query('COMMIT');
        } catch (error) {
            console.error('chat-move history failed:', error?.message || error);
        }
        return json(200, { movedMessageIds: thread.map(record => record.id) });
    } catch (error) {
        if (error instanceof ChatMoveError) return json(409, { error: error.message });
        console.error('chat-move failed:', error?.message || error);
        return json(502, { error: 'Moving chats is temporarily unavailable. Please try again.' });
    } finally {
        if (client) {
            await client.query('ROLLBACK').catch(() => {});
            client.release();
        }
    }
}

export default handleChatMove;
export const config = { path: '/api/chat-move' };

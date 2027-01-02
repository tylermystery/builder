// Move one plan item, with all of its chats and tasks, to another plan.
//
// POST /api/item-move { sourcePlanId, destinationPlanId, itemId, preview: true }
//   -> what would move, and which task assignees would be invited
// POST /api/item-move { sourcePlanId, destinationPlanId, itemId, assignmentPreview }
//   -> moves it. Assignees who aren't on the destination plan are invited (when an
//      email is known) so their tasks stay assigned; anyone without an email is unassigned.
import { createHmac, randomUUID } from 'node:crypto';
import { getDatabase } from '@netlify/database';
import { airtable, canEditPlan, getPlanMessages, getUser, readTaskPlanAccess, sendMoveInvite } from './task-move.js';
import { listRecords } from './utils/task-plan-access.mjs';
import { loadTaskCollaborators, readTaskAssignments, saveTaskAssignments, matchMovedCollaborators, splitAssignmentRefs, taskAssigneeIds, sameIds } from './utils/task-collaborators.mjs';
import { readTaskItemLinks, applyTaskItemLink } from './utils/task-item-links.mjs';
import { applyTaskDueTime, readTaskDueTimes } from './utils/task-due-times.mjs';
import { appendPlanRecords, buildPlanChanges } from './utils/plan-replay.mjs';
import { ensureBaseline } from './plan-write.mjs';
import { itemInPlanData, moveItemData, selectItemConversation } from './utils/item-move-data.mjs';
import roster from './utils/plan-email-invites.mjs';

const recordPattern = /^rec[A-Za-z0-9]{10,20}$/;
const itemPattern = /^[\w:-]{1,200}$/;
const isRecordId = value => typeof value === 'string' && recordPattern.test(value);
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const taskFields = ['Name', 'Status', 'DueDate', 'ProjectId', 'LinkedItem', 'Assignee'];
const messageFields = ['SessionID', 'ParentMessageID', 'Item Link', 'Content'];

class MoveError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

const planData = plan => {
    try { return JSON.parse(plan?.fields?.['Items with Variations'] || '{}') || {}; } catch { return null; }
};

async function listPlanTasks(planId) {
    // The linked-plan formula often matches nothing (it compares display names), so
    // fall back to every task, filtered here, the same way the app loads a plan's tasks.
    let tasks = await listRecords('Tasks', `FIND('${planId}', ARRAYJOIN({ProjectId}))`, taskFields);
    if (!tasks.length) tasks = await listRecords('Tasks', null, taskFields);
    return tasks.filter(task => task.fields?.ProjectId?.includes(planId));
}

// Replies are normally on the plan already; pick up any the plan list missed.
async function withAllReplies(messages, rootIds) {
    const byId = new Map(messages.map(record => [record.id, record]));
    let frontier = [...rootIds];
    const checked = new Set();
    while (frontier.length) {
        const ids = frontier.filter(id => !checked.has(id)).slice(0, 40);
        if (!ids.length) break;
        ids.forEach(id => checked.add(id));
        const replies = await listRecords('Messages', `OR(${ids.map(id => `{ParentMessageID}='${id}'`).join(',')})`, messageFields);
        for (const reply of replies) if (ids.includes(reply.fields?.ParentMessageID) && !byId.has(reply.id)) byId.set(reply.id, reply);
        frontier = [...frontier.filter(id => !checked.has(id)), ...replies.map(reply => reply.id)];
    }
    return [...byId.values()];
}

async function gatherMove({ source, destination, itemId }) {
    const sourceData = planData(source);
    const destinationData = planData(destination);
    if (!sourceData || !destinationData) throw new MoveError(409, 'One of the plans could not be read. Reload and try again.');
    if (!itemInPlanData(sourceData, itemId)) throw new MoveError(409, 'This item is no longer in the plan. Reload and try again.');
    const links = sourceData.eventDetails?._commentTaskLinks || {};
    const [planMessages, tasks] = await Promise.all([getPlanMessages(source.id), listPlanTasks(source.id)]);
    const pool = getDatabase().pool;
    const taskItemLinks = await readTaskItemLinks(pool, tasks.map(task => task.id));
    const first = selectItemConversation(planMessages, tasks, { itemId, links, taskItemLinks });
    const messages = first.messageIds.length ? await withAllReplies(planMessages, first.messageIds) : planMessages;
    const selection = selectItemConversation(messages, tasks, { itemId, links, taskItemLinks });
    const byId = new Map(messages.map(record => [record.id, record]));
    const movingMessages = selection.messageIds.map(id => byId.get(id));
    const movingTasks = tasks.filter(task => selection.taskIds.includes(task.id));
    if (movingMessages.some(record => record.fields?.SessionID?.length !== 1 || record.fields.SessionID[0] !== source.id)) {
        throw new MoveError(409, 'Some of this item’s chats are shared with another plan, so it can’t be moved.');
    }
    if (movingTasks.some(task => task.fields?.ProjectId?.length !== 1)) {
        throw new MoveError(409, 'One of this item’s tasks belongs to more than one plan, so it can’t be moved.');
    }
    return { sourceData, destinationData, movingMessages, movingTasks, taskItemLinks, pool };
}

async function planAssignments({ source, destination, movingTasks, actor, pool }) {
    const refsByTask = new Map();
    for (const task of movingTasks) {
        // Plan members are on the task's Assignee field; pending invites are stored here.
        const refs = [...new Set([...taskAssigneeIds(task).map(id => `user:${id}`), ...await readTaskAssignments(task.id, source.id, pool)])];
        if (refs.length) refsByTask.set(task.id, refs);
    }
    if (!refsByTask.size) return { refsByTask, sourceRoster: [], matches: new Map(), people: [] };
    const sourceRoster = await loadTaskCollaborators(source, actor, airtable);
    const destinationRoster = await loadTaskCollaborators(destination, actor, airtable);
    const matches = new Map();
    const people = new Map();
    for (const [taskId, refs] of refsByTask) {
        const match = await matchMovedCollaborators(refs, sourceRoster, destinationRoster, destination, airtable);
        matches.set(taskId, match);
        for (const person of match.missing) {
            const key = person.email || person.ref;
            if (!people.has(key)) people.set(key, person);
        }
    }
    return { refsByTask, sourceRoster, matches, people: [...people.values()] };
}

function fingerprintOf(userId, sourceId, destinationId, itemId, people) {
    return createHmac('sha256', process.env.JWT_SECRET).update(JSON.stringify([
        userId, sourceId, destinationId, itemId, people.map(({ ref, email, role }) => [ref, email, role]).sort()
    ])).digest('hex');
}

const patchSession = (planId, data) => airtable(`Sessions/${planId}`, {
    method: 'PATCH', body: JSON.stringify({ fields: { 'Items with Variations': JSON.stringify(data) } })
});
const patchMany = (table, updates) => airtable(table, { method: 'PATCH', body: JSON.stringify({ records: updates }) });

async function patchInBatches(table, updates) {
    const saved = [];
    for (let start = 0; start < updates.length; start += 10) {
        const page = await patchMany(table, updates.slice(start, start + 10));
        saved.push(...(page?.records || []));
    }
    return saved;
}

export async function handleItemMove(request) {
    if (request.method !== 'POST') return json(405, { error: 'Method not allowed' });
    const user = getUser(request);
    if (!user) return json(401, { error: 'Sign in to move items.' });
    const input = await request.json().catch(() => null);
    const { sourcePlanId, destinationPlanId, itemId } = input || {};
    if (!isRecordId(sourcePlanId) || !isRecordId(destinationPlanId) || sourcePlanId === destinationPlanId ||
        typeof itemId !== 'string' || !itemPattern.test(itemId)) {
        return json(400, { error: 'Choose a different plan for this item.' });
    }
    const actor = roster.getActor(request) || { id: user.userId, name: user.name };

    let client;
    let operationId;
    try {
        const { plan: sourceAccess, storeId, permissions } = await readTaskPlanAccess(user, sourcePlanId);
        if (!canEditPlan(sourceAccess, user.userId, storeId, permissions)) return json(403, { error: 'You need edit access to this plan.' });
        const destinationAccess = await airtable(`Sessions/${destinationPlanId}`);
        if (!canEditPlan(destinationAccess, user.userId, storeId, permissions)) return json(403, { error: 'You need edit access to the destination plan.' });

        if (input.preview === true) {
            const gathered = await gatherMove({ source: sourceAccess, destination: destinationAccess, itemId });
            const { people } = await planAssignments({ source: sourceAccess, destination: destinationAccess, movingTasks: gathered.movingTasks, actor, pool: gathered.pool });
            const threads = gathered.movingMessages.filter(record => !record.fields?.ParentMessageID).length;
            return json(200, {
                chats: threads,
                messages: gathered.movingMessages.length,
                tasks: gathered.movingTasks.length,
                invite: people.filter(person => person.email).map(person => person.label),
                unassign: people.filter(person => !person.email).map(person => person.label),
                alreadyInDestination: itemInPlanData(planData(destinationAccess) || {}, itemId),
                fingerprint: fingerprintOf(user.userId, sourcePlanId, destinationPlanId, itemId, people)
            });
        }

        // Hold both plans' history locks for the whole move, so saves to either plan
        // (which take the same locks) wait until it is done instead of racing it.
        const pool = getDatabase().pool;
        client = await pool.connect();
        await client.query('BEGIN');
        for (const id of [sourcePlanId, destinationPlanId].sort()) {
            await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 320))', [id]);
        }
        const [source, destination] = await Promise.all([airtable(`Sessions/${sourcePlanId}`), airtable(`Sessions/${destinationPlanId}`)]);
        const gathered = await gatherMove({ source, destination, itemId });
        const assignments = await planAssignments({ source, destination, movingTasks: gathered.movingTasks, actor, pool });
        if (input.assignmentPreview !== fingerprintOf(user.userId, sourcePlanId, destinationPlanId, itemId, assignments.people)) {
            throw new MoveError(409, 'Something about this item changed. Review the move again.');
        }
        for (const id of [sourcePlanId, destinationPlanId]) await ensureBaseline(client, id, id === sourcePlanId ? source : destination);

        // Invitations first: if one can't be sent, nothing has moved yet.
        const invitable = assignments.people.filter(person => person.email);
        for (const person of invitable) {
            if (!await sendMoveInvite(actor, destination, person)) {
                throw new MoveError(502, `The invitation to ${person.label} could not be sent. Nothing was moved. Try again.`);
            }
        }
        const destinationRoster = assignments.refsByTask.size ? await loadTaskCollaborators(destination, actor, airtable) : [];
        if (invitable.length) {
            for (const [taskId, refs] of assignments.refsByTask) {
                assignments.matches.set(taskId, await matchMovedCollaborators(refs, assignments.sourceRoster, destinationRoster, destination, airtable));
            }
        }
        // Each moved task carries its destination assignees in the same write that moves it.
        const taskMoveFields = new Map(gathered.movingTasks.map(task => {
            const fields = { ProjectId: [destinationPlanId] };
            if (assignments.refsByTask.has(task.id)) {
                const { userIds } = splitAssignmentRefs(assignments.matches.get(task.id)?.keep || [], destinationRoster);
                if (!sameIds(userIds, taskAssigneeIds(task))) fields.Assignee = userIds;
            }
            return [task.id, fields];
        }));

        operationId = randomUUID();
        await pool.query(`INSERT INTO plan_replay_operations (id, fingerprint, plan_ids, outcome) VALUES ($1, $2, $3, 'pending')`,
            [operationId, 'item-move', [sourcePlanId, destinationPlanId].sort()]);

        const messageIds = gathered.movingMessages.map(record => record.id);
        const { source: nextSourceData, destination: nextDestinationData } = moveItemData(gathered.sourceData, gathered.destinationData, itemId, messageIds);
        const undo = [];
        let savedDestination;
        let savedSource;
        let savedMessages = [];
        let savedTasks = [];
        try {
            // The item lands in the destination first, so a failure never leaves it in neither plan.
            savedDestination = await patchSession(destinationPlanId, nextDestinationData);
            undo.push(() => patchSession(destinationPlanId, gathered.destinationData));
            savedMessages = await patchInBatches('Messages', messageIds.map(id => ({ id, fields: { SessionID: [destinationPlanId] } })));
            undo.push(() => patchInBatches('Messages', messageIds.map(id => ({ id, fields: { SessionID: [sourcePlanId] } }))));
            savedTasks = await patchInBatches('Tasks', gathered.movingTasks.map(task => ({ id: task.id, fields: taskMoveFields.get(task.id) })));
            undo.push(() => patchInBatches('Tasks', gathered.movingTasks.map(task => ({ id: task.id,
                fields: { ProjectId: [sourcePlanId], ...(taskMoveFields.get(task.id).Assignee ? { Assignee: taskAssigneeIds(task) } : {}) } }))));
            savedSource = await patchSession(sourcePlanId, nextSourceData);
        } catch (error) {
            for (const step of undo.reverse()) await step().catch(() => {});
            throw new MoveError(502, 'The item could not be moved. Nothing was changed. Try again.');
        }

        // Assignments follow their tasks (kept people, plus invitees once they join).
        const assignmentRecords = { [sourcePlanId]: [], [destinationPlanId]: [] };
        for (const [taskId, refs] of assignments.refsByTask) {
            const keep = assignments.matches.get(taskId)?.keep || [];
            // Saved outside the history transaction: the tasks have already moved.
            const { pending } = splitAssignmentRefs(keep, destinationRoster);
            await saveTaskAssignments(taskId, destinationPlanId, pending, pool).catch(error => console.error('item-move assignments:', error?.message));
            await saveTaskAssignments(taskId, sourcePlanId, [], pool).catch(error => console.error('item-move assignments:', error?.message));
            const entry = list => ({ id: taskId, fields: { id: taskId, assignees: list } });
            assignmentRecords[sourcePlanId].push({ table: 'TaskAssignments', id: taskId, before: entry(refs), after: null });
            if (keep.length) assignmentRecords[destinationPlanId].push({ table: 'TaskAssignments', id: taskId, before: null, after: entry(keep) });
        }
        const result = {
            movedMessageIds: messageIds,
            movedTaskIds: gathered.movingTasks.map(task => task.id),
            invited: invitable.map(person => person.label),
            unassigned: assignments.people.filter(person => !person.email).map(person => person.label)
        };
        // Everything has moved. Plan History is recorded best effort from here on.
        try {
        const archived = new Set((await client.query('SELECT task_id FROM task_archives WHERE task_id = ANY($1::text[])',
            [gathered.movingTasks.map(task => task.id)])).rows.map(row => row.task_id));

        const name = String(nextDestinationData.aiRecords?.[itemId]?.fields?.Name || (typeof input.itemName === 'string' && input.itemName) || 'an item').slice(0, 100);
        const savedTaskById = new Map(savedTasks.map(task => [task.id, task]));
        const savedMessageById = new Map(savedMessages.map(record => [record.id, record]));
        const messagePairs = gathered.movingMessages.map(previous => ({ previous, current: savedMessageById.get(previous.id) || { ...previous, fields: { ...previous.fields, SessionID: [destinationPlanId] } } }));
        const dueTimes = await readTaskDueTimes(client, gathered.movingTasks.map(task => task.id));
        const taskPairs = gathered.movingTasks.map(previous => {
            const link = gathered.taskItemLinks.get(previous.id);
            const current = savedTaskById.get(previous.id) || { ...previous, fields: { ...previous.fields, ProjectId: [destinationPlanId] } };
            const whole = task => applyTaskDueTime(applyTaskItemLink(task, link), dueTimes.get(task.id));
            return { previous: whole(previous), current: whole(current) };
        });
        for (const [planId, outgoing] of [[sourcePlanId, true], [destinationPlanId, false]]) {
            const sessionPair = outgoing ? { previous: source, current: savedSource } : { previous: destination, current: savedDestination };
            const records = [
                ...buildPlanChanges('Sessions', [sessionPair], planId).records,
                ...buildPlanChanges('Tasks', taskPairs, planId).records,
                ...buildPlanChanges('Messages', messagePairs, planId).records,
                ...assignmentRecords[planId]
            ];
            for (const taskId of archived) {
                const record = { id: taskId, fields: { id: taskId } };
                records.push({ table: 'TaskArchives', id: taskId, before: outgoing ? record : null, after: outgoing ? null : record });
            }
            const counts = `${gathered.movingTasks.length} task${gathered.movingTasks.length === 1 ? '' : 's'}, ${messageIds.length} message${messageIds.length === 1 ? '' : 's'}`;
            await appendPlanRecords(client, planId, actor, [{ type: 'details', itemId,
                text: `Moved “${name}” ${outgoing ? 'to another plan' : 'into this plan'} (${counts})` }], records, operationId);
        }
        await client.query("UPDATE plan_replay_operations SET outcome = 'committed' WHERE id = $1", [operationId]);
        await client.query('COMMIT');
        } catch (error) {
            console.error('item-move history failed:', error?.message || error);
        }
        return json(200, result);
    } catch (error) {
        if (error instanceof MoveError) return json(error.status, { error: error.message });
        console.error('item-move failed:', error?.message || error);
        return json(502, { error: 'Moving items is temporarily unavailable. Please try again.' });
    } finally {
        if (client) {
            await client.query('ROLLBACK').catch(() => {});
            client.release();
        }
    }
}

export default handleItemMove;
export const config = { path: '/api/item-move' };

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { createTaskMoveHandler, readTaskPlanAccess } from '../netlify/functions/task-move.js';

const readAccess = (user, planId) => readTaskPlanAccess(user, planId, { pool: { query: async () => ({ rows: [] }) } });

const handler = createTaskMoveHandler({ readAssignments: async () => [], saveAssignments: async () => {},
    readAccess });

const userId = 'rec00000000000001';
const sourcePlanId = 'rec00000000000002';
const destinationPlanId = 'rec00000000000003';
const viewerPlanId = 'rec00000000000004';
const taskId = 'rec00000000000005';
const explicitPlanId = 'rec00000000000006';
const rootId = 'rec00000000000007';
const replyId = 'rec00000000000008';
const nestedId = 'rec00000000000009';
const unrelatedId = 'rec00000000000010';
const nativeId = 'rec00000000000011';

test('task moves enforce plan access and preserve converted chats, replies and reactions', async context => {
    const secret = randomUUID();
    const originalSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    context.after(() => {
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
    });

    const plan = (id, name, collaborators = [userId]) => ({ id, fields: { Name: name, Collaborators: collaborators } });
    const plans = [plan(sourcePlanId, 'Source'), plan(destinationPlanId, 'Destination'), plan(viewerPlanId, 'Viewer plan'), plan(explicitPlanId, 'Invited plan', [])];
    Object.assign(plans[1], { createdTime: '2026-05-01T00:00:00.000Z' });
    const permission = (id, Role) => ({ fields: { UserId: [userId], ProjectId: [id], Role } });
    const writes = [];
    const messageWrites = [];
    const message = (id, Content, other = {}) => ({ id, fields: { SessionID: [sourcePlanId], Content, ...other } });
    const messages = new Map([
        [rootId, message(rootId, '[PLAN_COMMENT:item:manual-item] Supply discussion', { 'Item Link': ['rec00000000000012'], Reactions: '{"👍":["user-a"]}' })],
        [replyId, message(replyId, 'Reply', { ParentMessageID: rootId, Reactions: '{"💡":["user-b"]}' })],
        [nestedId, message(nestedId, 'Nested reply', { ParentMessageID: replyId, Reactions: '{"🎉":["user-a"]}' })],
        [unrelatedId, message(unrelatedId, 'Unrelated chat')],
        [nativeId, message(nativeId, `[TASK:${taskId}] Discussion for a standalone task`)]
    ]);
    const messagesBeforeMove = structuredClone(messages);
    const originalFields = { Name: 'Get supplies', Status: 'in_progress', DueDate: '2026-12-01', Assignee: 'Jules', Order: 4 };
    let task = { id: taskId, fields: { ...originalFields, ProjectId: [sourcePlanId], LinkedItem: ['rec00000000000007'] } };
    let failTaskWrite = false;
    let omittedFromRollup = null;
    context.mock.method(globalThis, 'fetch', async (input, options) => {
        const url = new URL(input);
        const [, , , table, id] = url.pathname.split('/');
        if (table === 'Collaborator_Permissions') {
            if (!url.searchParams.has('offset')) return Response.json({ records: [permission(viewerPlanId, 'viewer')], offset: 'next' });
            return Response.json({ records: [permission(explicitPlanId, 'editor')] });
        }
        if (table === 'Sessions') return id
            ? Response.json(plans.find(plan => plan.id === id) || {}, { status: plans.some(plan => plan.id === id) ? 200 : 404 })
            : Response.json({ records: plans.slice(0, 3) });
        if (table === 'Messages') {
            if (options.method === 'PATCH') {
                const { records } = JSON.parse(options.body);
                messageWrites.push(records);
                records.forEach(({ id, fields }) => Object.assign(messages.get(id).fields, fields));
                return Response.json({ records });
            }
            const formula = url.searchParams.get('filterByFormula');
            const ids = [...formula.matchAll(/'(rec\d+)'/g)].map(match => match[1]);
            const isRollupQuery = formula.includes('SessionID_Rollup');
            const records = [...messages.values()].filter(({ id, fields }) => {
                if (formula.includes('ParentMessageID')) return ids.includes(fields.ParentMessageID);
                if (formula.includes('RECORD_ID()')) return ids.includes(id);
                return id !== omittedFromRollup && ids.some(planId => fields.SessionID.includes(planId));
            });
            if (isRollupQuery && records.length > 1 && !url.searchParams.has('offset')) {
                return Response.json({ records: records.slice(0, 1), offset: 'next' });
            }
            return Response.json({ records: url.searchParams.has('offset') ? records.slice(1) : records });
        }
        if (table === 'Users') return Response.json({ records: [] });
        assert.equal(table, 'Tasks');
        assert.equal(id, taskId);
        if (options.method === 'PATCH') {
            if (failTaskWrite) return Response.json({}, { status: 422 });
            const { fields } = JSON.parse(options.body);
            writes.push(fields);
            task = { ...task, fields: { ...task.fields, ...fields } };
        }
        return Response.json(task);
    });

    const token = jwt.sign({ userId }, secret);
    const makeRequest = (body, authorized = true) => new Request(`https://example.test/api/task-move?sourcePlanId=${sourcePlanId}`, {
        method: body ? 'POST' : 'GET',
        headers: authorized ? { Authorization: `Bearer ${token}` } : {},
        body: body ? JSON.stringify(body) : undefined
    });
    const move = { sourcePlanId, destinationPlanId, taskId };

    assert.equal((await handler(makeRequest(move, false))).status, 401);
    const response = await handler(makeRequest());
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).plans, [
        { id: destinationPlanId, name: 'Destination', activeAt: '2026-05-01T00:00:00.000Z' }, { id: explicitPlanId, name: 'Invited plan' }
    ]);
    assert.equal((await handler(makeRequest({ ...move, destinationPlanId: sourcePlanId }))).status, 400);
    assert.equal((await handler(makeRequest({ ...move, sourcePlanId: viewerPlanId }))).status, 403);
    assert.equal((await handler(makeRequest({ ...move, destinationPlanId: viewerPlanId }))).status, 403);
    assert.equal((await handler(makeRequest({ ...move, sourcePlanId: explicitPlanId }))).status, 409);
    assert.equal(writes.length, 0);

    const moved = await handler(makeRequest(move));
    assert.equal(moved.status, 200);
    assert.deepEqual((await moved.json()).task, {
        id: taskId, fields: { ...originalFields, ProjectId: [destinationPlanId], LinkedItem: [] }
    });
    assert.deepEqual(writes, [{ ProjectId: [destinationPlanId], LinkedItem: [] }]);
    assert.equal((await handler(makeRequest(move))).status, 409);
    assert.equal(writes.length, 1);
    assert.equal(messageWrites.length, 0, 'Standalone discussions stay in the source plan');

    task.fields.ProjectId = [sourcePlanId];
    messages.delete(nativeId);
    messagesBeforeMove.delete(nativeId);
    assert.equal((await handler(makeRequest({ ...move, knownMessageIds: [replyId] }))).status, 409);
    assert.equal(messageWrites.length, 0, 'An unsynced chat conversion must not leave chat behind');

    plans[0].fields['Items with Variations'] = JSON.stringify({ eventDetails: { _commentTaskLinks: { [replyId]: taskId, [nestedId]: 'another-task' } } });
    assert.equal((await handler(makeRequest(move))).status, 409);
    assert.equal(messageWrites.length, 0, 'A second task linked to the same thread prevents the move');

    plans[0].fields['Items with Variations'] = JSON.stringify({ eventDetails: { _commentTaskLinks: { [replyId]: taskId } } });
    messages.get(nestedId).fields.SessionID = [viewerPlanId];
    assert.equal((await handler(makeRequest(move))).status, 409);
    assert.equal(messageWrites.length, 0, 'A reply from a different plan must not move');
    messages.get(nestedId).fields.SessionID = [sourcePlanId];

    failTaskWrite = true;
    assert.equal((await handler(makeRequest(move))).status, 502);
    assert.deepEqual(messages, messagesBeforeMove, 'A task write failure restores conversation links and content');
    assert.equal(messageWrites.length, 2);
    failTaskWrite = false;

    omittedFromRollup = replyId;
    const withChat = await handler(makeRequest(move));
    omittedFromRollup = null;
    assert.equal(withChat.status, 200);
    assert.deepEqual(new Set((await withChat.json()).movedMessageIds), new Set([rootId, replyId, nestedId]));
    assert.equal(messages.get(rootId).fields.Content, `[CHAT_TASK:${taskId}] Supply discussion`);
    assert.deepEqual(messages.get(rootId).fields['Item Link'], []);
    for (const id of [rootId, replyId, nestedId]) {
        assert.deepEqual(messages.get(id).fields.SessionID, [destinationPlanId]);
        assert.equal(messages.get(id).fields.Reactions, messagesBeforeMove.get(id).fields.Reactions);
        assert.equal(messages.get(id).fields.ParentMessageID, messagesBeforeMove.get(id).fields.ParentMessageID);
    }
    assert.deepEqual(messages.get(unrelatedId), messagesBeforeMove.get(unrelatedId));
    assert.equal(task.fields.ProjectId[0], destinationPlanId);

    const returned = await handler(makeRequest({ ...move, sourcePlanId: destinationPlanId, destinationPlanId: sourcePlanId }));
    assert.equal(returned.status, 200, 'The saved root marker keeps the conversation linked for future moves');
    assert.deepEqual(new Set((await returned.json()).movedMessageIds), new Set([rootId, replyId, nestedId]));

    const assignmentRows = new Map([[sourcePlanId, ['invite:source']]]);
    const invitees = [];
    const handlerWithAssignments = createTaskMoveHandler({
        readAccess,
        readAssignments: async (id, planId) => assignmentRows.get(planId) || [],
        saveAssignments: async (id, planId, refs) => { assignmentRows.set(planId, refs); },
        loadCollaborators: async plan => plan.id === sourcePlanId
            ? [{ key: 'invite:source', label: 'Pending', email: 'pending@example.test', status: 'invited' }]
            : invitees.map(email => ({ key: 'invite:destination', label: 'Pending', email, status: 'invited' })),
        sendInvite: async (actor, plan, person) => { invitees.push(person.email); return true; }
    });
    const assignmentPreview = await handlerWithAssignments(makeRequest({ ...move, previewAssignments: true }));
    assert.equal(assignmentPreview.status, 200);
    const review = await assignmentPreview.json();
    assert.equal(review.missing, 1);
    assert.equal(review.invitable, 1);
    assert.equal(task.fields.ProjectId[0], sourcePlanId);
    assert.equal(invitees.length, 0);
    assert.equal((await handlerWithAssignments(makeRequest(move))).status, 409);
    assert.equal(invitees.length, 0);
    const confirmed = await handlerWithAssignments(makeRequest({ ...move, assignmentChoice: 'invite', assignmentPreview: review.fingerprint }));
    assert.equal(confirmed.status, 200);
    assert.deepEqual(invitees, ['pending@example.test']);
    assert.deepEqual(assignmentRows.get(destinationPlanId), ['invite:destination']);
    assert.deepEqual(assignmentRows.get(sourcePlanId), []);
    assert.equal(task.fields.Assignee, 'Jules');
});

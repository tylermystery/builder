import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import handler from '../netlify/functions/task-move.mjs';

const userId = 'rec00000000000001';
const sourcePlanId = 'rec00000000000002';
const destinationPlanId = 'rec00000000000003';
const viewerPlanId = 'rec00000000000004';
const taskId = 'rec00000000000005';
const explicitPlanId = 'rec00000000000006';

test('task move lists editable plans and patches only the original task after access checks', async context => {
    const secret = randomUUID();
    const originalSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    context.after(() => {
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
    });

    const plan = (id, name, collaborators = [userId]) => ({ id, fields: { Name: name, Collaborators: collaborators } });
    const plans = [plan(sourcePlanId, 'Source'), plan(destinationPlanId, 'Destination'), plan(viewerPlanId, 'Viewer plan'), plan(explicitPlanId, 'Invited plan', [])];
    const permission = (id, Role) => ({ fields: { UserId: [userId], ProjectId: [id], Role } });
    const writes = [];
    const originalFields = { Name: 'Get supplies', Status: 'in_progress', DueDate: '2026-12-01', Assignee: 'Jules', Order: 4 };
    let task = { id: taskId, fields: { ...originalFields, ProjectId: [sourcePlanId], LinkedItem: ['rec00000000000007'] } };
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
        assert.equal(table, 'Tasks');
        assert.equal(id, taskId);
        if (options.method === 'PATCH') {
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
        { id: destinationPlanId, name: 'Destination' }, { id: explicitPlanId, name: 'Invited plan' }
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
});

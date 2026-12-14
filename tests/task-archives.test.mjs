import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTaskArchivesHandler } from '../netlify/functions/task-archives.js';

const taskId = 'recTask1111111111';
const planId = 'recPlan1111111111';
const otherPlanId = 'recPlan2222222222';

function fixture() {
    const archives = new Set();
    const task = { id: taskId, fields: { ProjectId: [planId], Status: 'blocked', Description: 'Keep this history' } };
    const handler = createTaskArchivesHandler({
        authenticate: request => request.headers.has('authorization') ? { userId: request.headers.get('authorization') } : null,
        readTask: async id => id === task.id ? task : null,
        readAccess: async (user, id) => ({ plan: { id, fields: { Collaborators: ['editor'] } }, permissions: [] }),
        getPool: () => ({ query: async (sql, [argument]) => {
            if (sql.startsWith('INSERT')) archives.add(argument);
            if (sql.startsWith('DELETE')) archives.delete(argument);
            return { rows: Array.isArray(argument) ? argument.filter(id => archives.has(id)).map(task_id => ({ task_id })) : [] };
        } })
    });
    const url = 'https://example.test/api/task-archives';
    const read = async () => (await handler(new Request(`${url}?taskId=${taskId}`))).json();
    const write = (archived, actor = 'editor', plan = planId) => handler(new Request(url, {
        method: 'PUT', headers: actor ? { Authorization: actor } : {}, body: JSON.stringify({ archived, taskId, planId: plan })
    }));
    return { read, write, task };
}

test('archive is reversible and preserves the task record, including when the task moves', async () => {
    const { read, write, task } = fixture();
    assert.deepEqual(await read(), { archived: [] });
    assert.equal((await write(true)).status, 200);
    assert.equal((await write(true)).status, 200);
    assert.deepEqual(await read(), { archived: [taskId] });
    task.fields.ProjectId = [otherPlanId];
    assert.deepEqual(await read(), { archived: [taskId] });
    assert.equal((await write(false, 'editor', otherPlanId)).status, 200);
    assert.deepEqual(await read(), { archived: [] });
    assert.equal(task.fields.Status, 'blocked');
    assert.equal(task.fields.Description, 'Keep this history');
});

test('archive writes require sign-in, edit access and a matching plan', async () => {
    const { read, write } = fixture();
    assert.equal((await write(true, null)).status, 401);
    assert.equal((await write(true, 'viewer')).status, 403);
    assert.equal((await write(true, 'editor', otherPlanId)).status, 404);
    assert.equal((await write('yes')).status, 400);
    assert.deepEqual(await read(), { archived: [] });
});

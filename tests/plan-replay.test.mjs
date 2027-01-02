import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import jwt from 'jsonwebtoken';
import { buildPlanChanges, projectRecord, replayPlan } from '../netlify/functions/utils/plan-replay.mjs';
import { handlePlanWrite } from '../netlify/functions/plan-write.mjs';
import { planWriteError } from '../utils/planWriteFetch.js';

const planId = 'recPlan1111111111';
const otherPlan = 'recPlan2222222222';
const messageId = 'recMessage1111111';
const taskId = 'recTask1111111111';
const chat = fields => ({ id: messageId, fields: { SessionID: [planId], Content: 'First version', ...fields } });
const event = (table, previous, current, id = planId) => buildPlanChanges(table, [{ previous, current }], id);

test('the write function loads database and JWT dependencies through ESM', () => {
    const endpoint = new URL('../netlify/functions/plan-write.mjs', import.meta.url).href;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `
        import assert from 'node:assert/strict';
        import { registerHooks } from 'node:module';
        registerHooks({ resolve(specifier, context, resolve) {
            if (['@netlify/database', 'jsonwebtoken'].includes(specifier) && new Set(context.conditions).has('require')) {
                throw new Error('CommonJS dependency entry unavailable');
            }
            return resolve(specifier, context);
        } });
        const { default: handler } = await import(${JSON.stringify(endpoint)});
        const response = await handler(new Request('https://example.test/api/plan-write'));
        assert.equal(response.status, 405);
    `], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
});

test('replays creation, message edits, reaction removal and deletion in order', () => {
    const initial = { id: planId, fields: { Name: 'Picnic' } };
    const posted = chat({});
    const edited = chat({ Content: 'Edited version' });
    const reacted = chat({ ...edited.fields, Reactions: JSON.stringify({ '👍': ['guest'] }) });
    const cleared = chat({ ...edited.fields, Reactions: '{}' });
    const deletion = event('Messages', cleared, null);
    const revision = event('Messages', posted, edited);
    const removal = event('Messages', reacted, cleared);
    const history = [event('Sessions', null, initial), event('Messages', null, posted), revision, event('Messages', edited, reacted), removal];
    assert.equal(revision.records[0].before.fields.Content, 'First version');
    assert.equal(revision.changes[0].text, 'Edited a message');
    assert.equal(removal.changes[0].text, 'Removed 👍 from a message');
    assert.equal(replayPlan(history).get(`Messages/${messageId}`).fields.Content, 'Edited version');
    assert.equal(deletion.records[0].before.fields.Content, 'Edited version');
    assert.deepEqual([...replayPlan([...history, deletion])], [[`Sessions/${planId}`, initial]]);
});

test('move records reconstruct each plan without exposing the other plan identifier', () => {
    const previous = { id: taskId, fields: { ProjectId: [planId], Name: 'Book venue' } };
    const current = { ...previous, fields: { ...previous.fields, ProjectId: [otherPlan] } };
    const source = event('Tasks', previous, current);
    const destination = event('Tasks', previous, current, otherPlan);
    assert.equal(source.records[0].after, null);
    assert.equal(destination.records[0].before, null);
    assert.doesNotMatch(JSON.stringify(source), new RegExp(otherPlan));
    assert.doesNotMatch(JSON.stringify(destination), new RegExp(planId));
});

test('captures item reactions and omits credential-bearing and unrelated fields', () => {
    const oldPlan = { id: planId, fields: { 'Items with Variations': '{}' } };
    const current = { id: planId, fields: { 'Items with Variations': JSON.stringify({
        itemReactions: { sample: { guest: ['👍'] } }, integrations: { accessToken: 'not stored', active: true }
    }), Agora_Token: 'not stored', UnrelatedLookup: 'not stored' } };
    const projected = projectRecord('Sessions', current, planId);
    assert.doesNotMatch(JSON.stringify(projected), /not stored/);
    assert.deepEqual(projected.fields['Items with Variations'].integrations, { active: true });
    assert.ok(event('Sessions', oldPlan, current).changes.some(change => change.itemId === 'sample' && change.text.includes('Added 👍')));
    assert.deepEqual(event('Sessions', current, current), { records: [], changes: [] });
});

test('journals a creation before calling Airtable and reuses the result on retry', async (context) => {
    const calls = [];
    let stored;
    const query = async (sql, params) => {
        if (sql.startsWith('SELECT * FROM plan_replay_operations')) return { rows: stored ? [stored] : [] };
        if (sql.startsWith('INSERT INTO plan_replay_operations')) {
            calls.push('pending');
            stored = { fingerprint: params[1], outcome: 'pending' };
        }
        if (sql.startsWith('INSERT INTO plan_replay_events')) {
            calls.push('event');
            assert.equal(params[2], 'baseline');
            assert.equal(params[4], 'Anonymous');
        }
        if (sql.startsWith('UPDATE plan_replay_operations')) {
            calls.push('response');
            stored = { ...stored, outcome: 'committed', response_status: params[2], response_body: JSON.parse(params[3]) };
        }
        if (sql === 'COMMIT') calls.push('commit');
        return { rows: [] };
    };
    const pool = { connect: async () => ({ query, release() {} }), query };
    const plan = { id: planId, fields: { Name: 'Picnic' } };
    context.mock.method(globalThis, 'fetch', async () => {
        calls.push('write');
        return Response.json(plan);
    });
    const write = () => new Request('https://example.test/api/plan-write', { method: 'POST', body: JSON.stringify({
        table: 'Sessions', operationId: '877caea7-011c-4412-affa-7e38f675d819', data: { fields: plan.fields }
    }) });
    assert.deepEqual(await (await handlePlanWrite(write(), pool)).json(), plan);
    assert.deepEqual(await (await handlePlanWrite(write(), pool)).json(), plan);
    assert.deepEqual(calls, ['pending', 'write', 'event', 'response', 'commit']);
});

test('attributes a signed-in collaborator’s plan save and chat to the same journal', async (context) => {
    const actorId = 'recWriter11111111';
    const previousSecret = process.env.JWT_SECRET;
    const signingKey = randomBytes(32).toString('hex');
    process.env.JWT_SECRET = signingKey;
    context.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });
    const token = jwt.sign({ userId: actorId, name: 'Sam' }, signingKey, { algorithm: 'HS256' });
    let plan = { id: planId, fields: { Name: 'Picnic', Collaborators: [actorId] } };
    const entries = [];
    const query = async (sql, params) => {
        if (sql.startsWith('SELECT 1 FROM plan_replay_events')) return { rows: [{}] };
        if (sql.startsWith('INSERT INTO plan_replay_events')) {
            assert.deepEqual(params.slice(3, 5), [actorId, 'Sam']);
            entries.push(JSON.parse(params[6])[0]);
        }
        return { rows: [] };
    };
    const pool = { connect: async () => ({ query, release() {} }), query };
    context.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url.includes('/Collaborator_Permissions?')) return Response.json({ records: [] });
        if (url.endsWith(`/Sessions/${planId}`)) {
            if (options.method === 'PATCH') plan = { ...plan, fields: { ...plan.fields, ...JSON.parse(options.body).fields } };
            return Response.json(plan);
        }
        assert.equal(options.method, 'POST');
        assert.match(url, /\/Messages$/);
        return Response.json({ records: [{ id: messageId, fields: JSON.parse(options.body).records[0].fields }] });
    });
    const request = (method, operation) => new Request('https://example.test/api/plan-write', {
        method, headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(operation)
    });
    const save = await handlePlanWrite(request('PATCH', { table: 'Sessions', record: planId,
        operationId: '877caea7-011c-4412-affa-7e38f675d820', data: { fields: { Name: 'Lunch' } } }), pool);
    const message = await handlePlanWrite(request('POST', { table: 'Messages',
        operationId: '877caea7-011c-4412-affa-7e38f675d821', data: { records: [{ fields: { SessionID: [planId], Content: 'See you!', SenderID: actorId } }] } }), pool);
    assert.equal(save.status, 200);
    assert.equal((await save.json()).fields.Name, 'Lunch');
    assert.equal(message.status, 200);
    assert.equal((await message.json()).records[0].id, messageId);
    assert.equal(entries[0].after.fields.Name, 'Lunch');
    assert.equal(entries[1].after.fields.Content, 'See you!');
});

test('a collaborator can save a plan while viewing it in another shop, without changing who owns it', async (context) => {
    const [creatorId, actorId, strangerId] = ['recCreator1111111', 'recWriter11111111', 'recStranger111111'];
    const [homeShop, otherShop] = ['recHomeShop111111', 'recOtherShop11111'];
    const previousSecret = process.env.JWT_SECRET;
    const signingKey = randomBytes(32).toString('hex');
    process.env.JWT_SECRET = signingKey;
    context.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });
    const content = (createdBy, note, extra) => JSON.stringify({ planActivity: { createdBy }, note, ...extra });
    let plan;
    const reset = (createdBy = creatorId) => { plan = { id: planId, fields: { Name: 'Picnic', Stores: [homeShop],
        Collaborators: [creatorId, actorId], 'Items with Variations': content(createdBy, 'old') } }; };
    const query = async sql => ({ rows: sql.startsWith('SELECT 1 FROM plan_replay_events') ? [{}] : [] });
    const pool = { connect: async () => ({ query, release() {} }), query };
    context.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url.includes('/Collaborator_Permissions?')) return Response.json({ records: [] });
        if (options.method === 'PATCH') plan = { ...plan, fields: { ...plan.fields, ...JSON.parse(options.body).fields } };
        return Response.json(plan);
    });
    let count = 0;
    const save = (userId, fields) => handlePlanWrite(new Request('https://example.test/api/plan-write', {
        method: 'PATCH', headers: userId ? { Authorization: `Bearer ${jwt.sign({ userId }, signingKey, { algorithm: 'HS256' })}` } : {},
        body: JSON.stringify({ table: 'Sessions', record: planId, operationId: `877caea7-011c-4412-affa-7e38f675d9${10 + count++}`, data: { fields } })
    }), pool);
    const full = (overrides = {}) => ({ Name: 'Lunch', Stores: [otherShop], Collaborators: [creatorId, actorId],
        'Items with Variations': content(creatorId, 'new'), ...overrides });

    reset();
    assert.equal((await save(actorId, full({ Collaborators: [creatorId, actorId, strangerId] }))).status, 200);
    assert.equal(plan.fields.Name, 'Lunch');
    assert.equal(JSON.parse(plan.fields['Items with Variations']).note, 'new');
    assert.deepEqual(plan.fields.Stores, [homeShop]);
    assert.deepEqual(plan.fields.Collaborators, [creatorId, actorId]);

    reset(null);
    assert.equal((await save(actorId, full())).status, 200);
    assert.equal(JSON.parse(plan.fields['Items with Variations']).planActivity.createdBy, null);

    reset();
    const refused = [
        [actorId, { Stores: [otherShop] }],
        [actorId, full({ Collaborators: [actorId], 'Items with Variations': content(creatorId, 'new', { leftCollaborators: [creatorId] }) })],
        [actorId, full({ 'Items with Variations': content(actorId, 'new') })],
        [strangerId, full()],
        [null, full()]
    ];
    for (const [userId, fields] of refused) assert.equal((await save(userId, fields)).status, 403);
    assert.equal(plan.fields.Name, 'Picnic');

    const leaving = { Collaborators: [creatorId], 'Items with Variations': content(creatorId, 'old', { leftCollaborators: [actorId] }) };
    assert.equal((await save(actorId, leaving)).status, 200);
    assert.deepEqual(plan.fields.Collaborators, [creatorId]);

    reset();
    assert.equal((await save(creatorId, full())).status, 200);
    assert.deepEqual(plan.fields.Stores, [otherShop]);
});

test('reports a database connection failure as JSON without calling Airtable', async (context) => {
    const fetch = context.mock.method(globalThis, 'fetch');
    const warn = context.mock.method(console, 'warn', () => {});
    const request = new Request('https://example.test/api/plan-write', { method: 'POST', body: JSON.stringify({
        table: 'Sessions', operationId: '877caea7-011c-4412-affa-7e38f675d822', data: { fields: { Name: 'Lunch' } }
    }) });
    const response = await handlePlanWrite(request, { connect: async () => {
        throw Object.assign(new Error('Internal connection details'), { code: 'ECONNREFUSED' });
    } });
    assert.equal(response.status, 503);
    assert.equal(typeof (await response.json()).error, 'string');
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(warn.mock.callCount(), 1);
    assert.deepEqual(warn.mock.calls[0].arguments, ['[plan-write] Storage operation failed', {
        stage: 'database-connect', method: 'POST', table: 'Sessions', upstreamStatus: undefined, code: 'ECONNREFUSED'
    }]);
});

test('organizing a task persists plan-only links without sending them to Airtable', async (context) => {
    const catalogId = 'recCatalog1111111';
    const manualId = 'manual-presentation-123';
    const instanceId = 'plan-instance-877caea7-011c-4412-affa-7e38f675d811';
    let task = { id: taskId, fields: { Name: 'Prepare venue', ProjectId: [planId], LinkedItem: [catalogId] } };
    const itemLinks = new Map();
    const entries = [];
    const query = async (sql, params) => {
        if (sql.startsWith('SELECT 1 FROM plan_replay_events')) return { rows: [{}] };
        if (sql.startsWith('SELECT task_id, item_id')) return { rows: params[0].filter(id => itemLinks.has(id))
            .map(id => ({ task_id: id, item_id: itemLinks.get(id) })) };
        if (sql.startsWith('INSERT INTO task_plan_item_links')) itemLinks.set(...params);
        if (sql.startsWith('DELETE FROM task_plan_item_links')) itemLinks.delete(params[0]);
        if (sql.startsWith('INSERT INTO plan_replay_events')) entries.push(...JSON.parse(params[6]));
        return { rows: [] };
    };
    const pool = { connect: async () => ({ query, release() {} }), query };
    context.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url.endsWith(`/Sessions/${planId}`)) return Response.json({ id: planId, fields: {} });
        assert.ok(url.endsWith(`/Tasks/${taskId}`));
        if (options.method === 'PATCH') {
            const fields = JSON.parse(options.body).fields;
            assert.ok(!fields.LinkedItem?.length || fields.LinkedItem[0] === catalogId);
            task = { ...task, fields: { ...task.fields, ...fields } };
        }
        return Response.json(task);
    });
    const update = async (fields, suffix) => {
        const response = await handlePlanWrite(new Request('https://example.test/api/plan-write', {
            method: 'PATCH', body: JSON.stringify({ table: 'Tasks', record: taskId,
                operationId: `877caea7-011c-4412-affa-7e38f675d83${suffix}`, data: { fields } })
        }), pool);
        assert.equal(response.status, 200);
        return (await response.json()).fields.LinkedItem;
    };
    assert.deepEqual(await update({ LinkedItem: [manualId] }, 0), [manualId]);
    assert.deepEqual(await update({ LinkedItem: [instanceId] }, 1), [instanceId]);
    assert.deepEqual(await update({ Name: 'Prepare the venue' }, 2), [instanceId]);
    assert.deepEqual(entries[1].before.fields.LinkedItem, [manualId]);
    assert.deepEqual(entries[1].after.fields.LinkedItem, [instanceId]);
    assert.deepEqual(await update({ LinkedItem: [catalogId] }, 3), [catalogId]);
    assert.equal(itemLinks.has(taskId), false);
    await update({ LinkedItem: [manualId] }, 4);
    assert.deepEqual(await update({ LinkedItem: [] }, 5), []);
    assert.equal(itemLinks.has(taskId), false);
});

test('a due time is kept apart from Airtable, keeps when the day changes and goes with the date', async (context) => {
    let task = { id: taskId, fields: { Name: 'Pick up ice', ProjectId: [planId], DueDate: '2027-01-08' } };
    const times = new Map(), entries = [], sent = [];
    const query = async (sql, params) => {
        if (sql.startsWith('SELECT 1 FROM plan_replay_events')) return { rows: [{}] };
        if (sql.startsWith('SELECT task_id, due_time')) return { rows: params[0].filter(id => times.has(id)).map(id => ({ task_id: id, due_time: times.get(id).time })) };
        if (sql.startsWith('INSERT INTO task_due_times')) times.set(params[0], { date: params[1], time: params[2] });
        if (sql.startsWith('DELETE FROM task_due_times')) times.delete(params[0]);
        if (sql.startsWith('INSERT INTO plan_replay_events')) entries.push(...JSON.parse(params[6]));
        return { rows: [] };
    };
    const pool = { connect: async () => ({ query, release() {} }), query };
    context.mock.method(globalThis, 'fetch', async (url, options = {}) => {
        if (url.endsWith(`/Sessions/${planId}`)) return Response.json({ id: planId, fields: {} });
        if (options.method === 'PATCH') {
            const { fields } = JSON.parse(options.body);
            sent.push(fields);
            task = { ...task, fields: Object.fromEntries(Object.entries({ ...task.fields, ...fields }).filter(([, value]) => value !== null)) };
        }
        return Response.json(task);
    });
    const save = async (fields, suffix) => {
        const response = await handlePlanWrite(new Request('https://example.test/api/plan-write', { method: 'PATCH', body: JSON.stringify({ table: 'Tasks', record: taskId,
            operationId: `877caea7-011c-4412-affa-7e38f675d82${suffix}`, data: { fields } }) }), pool);
        return { status: response.status, ...(await response.json()).fields };
    };
    assert.equal((await save({ DueTime: '15:30' }, 0)).DueTime, '15:30');
    assert.deepEqual(sent[0], {}, 'Airtable has no such field');
    assert.deepEqual([entries[0].before.fields.DueTime, entries[0].after.fields.DueTime], [undefined, '15:30']);
    assert.equal((await save({ DueDate: '2027-01-09' }, 1)).DueTime, '15:30');
    assert.deepEqual(times.get(taskId), { date: '2027-01-09', time: '15:30' });
    assert.equal((await save({ Name: 'Pick up more ice' }, 2)).DueTime, '15:30');
    for (const [index, bad] of ['3pm', '25:00', '9:00', 930].entries()) assert.equal((await save({ DueTime: bad }, 5 + index)).status, 400);
    assert.equal((await save({ DueDate: null }, 3)).DueTime, undefined);
    assert.equal(times.size, 0);
    assert.equal((await save({ DueTime: '10:00' }, 4)).DueTime, undefined, 'a time needs a date');
});

test('saves a task priority the base has not used before, and only that', async (context) => {
    const query = async sql => ({ rows: sql.startsWith('SELECT 1 FROM plan_replay_events') ? [{}] : [] });
    const pool = { connect: async () => ({ query, release() {} }), query };
    const sent = [];
    context.mock.method(globalThis, 'fetch', async (input, options = {}) => {
        const task = { id: taskId, fields: { Name: 'Book venue', ProjectId: [planId] } };
        if (options.method !== 'PATCH') return Response.json(task);
        const body = JSON.parse(options.body);
        sent.push(body);
        if (!body.typecast) return Response.json({ error: { type: 'INVALID_MULTIPLE_CHOICE_OPTIONS' } }, { status: 422 });
        return Response.json({ ...task, fields: { ...task.fields, ...body.fields } });
    });
    const save = (Priority, suffix) => handlePlanWrite(new Request('https://example.test/api/plan-write', {
        method: 'PATCH', body: JSON.stringify({ table: 'Tasks', record: taskId,
            operationId: `877caea7-011c-4412-affa-7e38f675d84${suffix}`, data: { fields: { Priority } } })
    }), pool);
    const saved = await save('high', 0);
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).fields.Priority, 'high');
    assert.deepEqual(sent.map(body => !!body.typecast), [false, true]);
    assert.equal((await save('made up', 1)).status, 422);
    assert.equal(sent.length, 3);
});

test('save failures handle string errors, empty HTTP reason phrases, and non-JSON responses', async () => {
    const rejected = await planWriteError(Response.json({ error: 'Sign in again to save changes' }, { status: 401 }));
    assert.equal(rejected.message, 'Sign in again to save changes');
    const gateway = await planWriteError(new Response('platform failure', { status: 502 }));
    assert.match(gateway.message, /temporarily unavailable.*502/);
    assert.equal(gateway.status, 502);
    assert.match((await planWriteError(new Response('', { status: 404 }))).message, /HTTP 404/);
});

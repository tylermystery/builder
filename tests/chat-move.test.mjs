// Run with: node --experimental-test-module-mocks --test tests/chat-move.test.mjs
// Runs the real /api/chat-move handler against in-memory stand-ins.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = 'test-secret';
process.env.BASE_ID = 'appTEST';
process.env.AIRTABLE_PAT = 'test';

const queries = [];
const fakeClient = { query: async (sql, params) => { queries.push([sql, params]); return { rows: [] }; }, release() {} };
mock.module('@netlify/database', { namedExports: { getDatabase: () => ({ pool: { ...fakeClient, connect: async () => fakeClient } }) } });

const user = 'recUSERAAAAAAAAAA', source = 'recSRCAAAAAAAAAAA', dest = 'recDSTAAAAAAAAAAA', item = 'recITEMAAAAAAAAAA';
const root = 'recMSG1AAAAAAAAAA', reply = 'recMSG2AAAAAAAAAA', nested = 'recMSG3AAAAAAAAAA', other = 'recMSG4AAAAAAAAAA';
let tables, failPatches, patches;
function seed(links = {}) {
    const plan = (id, data) => ({ id, fields: { Name: id, Collaborators: [user], 'Items with Variations': JSON.stringify(data) } });
    const message = (id, fields) => [id, { id, fields: { SessionID: [source], ...fields } }];
    failPatches = 0;
    patches = [];
    queries.length = 0;
    tables = {
        Sessions: new Map([[source, plan(source, { eventDetails: { _commentTaskLinks: links } })], [dest, plan(dest, {})]]),
        Messages: new Map([
            message(root, { 'Item Link': [item], Content: '[PLAN_COMMENT:item:manual-1] About it', Reactions: '{"👍":["a"]}' }),
            message(reply, { ParentMessageID: root, Content: 'Reply' }),
            message(nested, { ParentMessageID: reply, Content: 'Nested' }),
            message(other, { Content: 'Another chat' })
        ]),
        Collaborator_Permissions: new Map(), Users: new Map([[user, { id: user, fields: {} }]])
    };
}
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname !== 'api.airtable.com') return realFetch(input, options);
    const [, , , table, id] = url.pathname.split('/');
    const rows = tables[table] || new Map();
    if (options.method === 'PATCH') {
        const { records } = JSON.parse(options.body);
        patches.push(records);
        if (failPatches-- > 0) return Response.json({ error: 'down' }, { status: 503 });
        records.forEach(record => Object.assign(rows.get(record.id).fields, record.fields));
        return Response.json({ records: records.map(record => structuredClone(rows.get(record.id))) });
    }
    if (id) return rows.has(id) ? Response.json(structuredClone(rows.get(id))) : new Response('{}', { status: 404 });
    const formula = url.searchParams.get('filterByFormula') || '';
    const parents = [...formula.matchAll(/\{ParentMessageID\}='(rec\w+)'/g)].map(match => match[1]);
    let records = [...rows.values()];
    if (table === 'Messages') records = records.filter(row => parents.length ? parents.includes(row.fields.ParentMessageID) : formula.includes(row.fields.SessionID[0]));
    return Response.json({ records: structuredClone(records) });
};

const { handleChatMove } = await import('../netlify/functions/chat-move.mjs');
const call = (body = {}, userId = user) => handleChatMove(new Request('https://x.test/api/chat-move', { method: 'POST',
    headers: userId ? { Authorization: `Bearer ${jwt.sign({ userId, name: 'Tester' }, process.env.JWT_SECRET)}` } : {},
    body: JSON.stringify({ sourcePlanId: source, destinationPlanId: dest, messageId: root, ...body }) }));

test('moves the chat with its replies, keeps reactions and clears the item link', async () => {
    seed();
    const response = await call();
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.deepEqual(result.movedMessageIds.sort(), [root, reply, nested]);
    for (const id of [root, reply, nested]) assert.deepEqual(tables.Messages.get(id).fields.SessionID, [dest]);
    assert.deepEqual(tables.Messages.get(other).fields.SessionID, [source]);
    const { fields } = tables.Messages.get(root);
    assert.deepEqual([fields['Item Link'], fields.Content, fields.Reactions], [[], 'About it', '{"👍":["a"]}']);
    assert.equal(tables.Messages.get(nested).fields.ParentMessageID, reply);
    assert.equal(queries.filter(([sql]) => /INSERT INTO plan_replay_events/.test(sql) ).length >= 2, true, 'both plans record it');
    assert.ok(queries.some(([sql]) => sql === 'COMMIT'));
});

test('refuses to move without signing in or edit access to both plans', async () => {
    seed();
    assert.equal((await call({}, null)).status, 401);
    assert.equal((await call({ destinationPlanId: source })).status, 400);
    for (const id of [source, dest]) {
        seed();
        tables.Sessions.get(id).fields.Collaborators = [];
        assert.equal((await call()).status, 403);
    }
    assert.equal(patches.length, 0);
});

test('refuses replies, deleted chats, chats with a task in them and shared messages', async () => {
    seed();
    assert.equal((await call({ messageId: reply })).status, 409);
    tables.Messages.get(root).fields.IsDeleted = true;
    assert.equal((await call()).status, 409);
    seed({ [nested]: 'recTASKAAAAAAAAAA' });
    const response = await call();
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /task/);
    seed();
    tables.Messages.get(reply).fields.SessionID = [source, dest];
    assert.equal((await call()).status, 409);
    assert.equal(patches.length, 0);
});

test('puts everything back when saving the move fails', async () => {
    seed();
    const before = structuredClone(tables.Messages);
    failPatches = 1;
    const response = await call();
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /Nothing was changed/);
    assert.equal(patches.length, 2);
    assert.deepEqual(tables.Messages, before);
});

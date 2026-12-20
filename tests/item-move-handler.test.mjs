// Run with: node --experimental-test-module-mocks --test tests/item-move-handler.test.mjs
// Runs the real /api/item-move handler against in-memory Airtable and database stand-ins.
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
const tables = {};
function seed() {
    const plan = (id, data) => ({ id, fields: { Name: id, Collaborators: [user], 'Items with Variations': JSON.stringify(data) } });
    tables.Sessions = new Map([
        [source, plan(source, { lockedInItems: { [item]: { q: 1 } }, ideasItems: {}, planItemOrder: [item], eventDetails: { _commentTaskLinks: { recMSG3AAAAAAAAAA: 'recTSK2AAAAAAAAAA' } } })],
        [dest, plan(dest, { ideasItems: {}, lockedInItems: {} })]
    ]);
    const msg = (id, fields) => [id, { id, fields: { SessionID: [source], ...fields } }];
    tables.Messages = new Map([
        msg('recMSG1AAAAAAAAAA', { 'Item Link': [item], Content: 'About it' }),
        msg('recMSG2AAAAAAAAAA', { ParentMessageID: 'recMSG1AAAAAAAAAA', Content: 'Reply' }),
        msg('recMSG3AAAAAAAAAA', { 'Item Link': [item], Content: 'Became a task' }),
        msg('recMSG4AAAAAAAAAA', { Content: 'Plan-wide' })
    ]);
    tables.Tasks = new Map([
        ['recTSK1AAAAAAAAAA', { id: 'recTSK1AAAAAAAAAA', fields: { Name: 'Linked', Status: 'completed', ProjectId: [source], LinkedItem: [item] } }],
        ['recTSK2AAAAAAAAAA', { id: 'recTSK2AAAAAAAAAA', fields: { Name: 'From chat', Status: 'pending', ProjectId: [source] } }],
        ['recTSK3AAAAAAAAAA', { id: 'recTSK3AAAAAAAAAA', fields: { Name: 'Other', Status: 'pending', ProjectId: [source] } }]
    ]);
    tables.Collaborator_Permissions = new Map();
    tables.Users = new Map([[user, { id: user, fields: {} }]]);
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname !== 'api.airtable.com') return realFetch(input, options);
    const [, , , table, id] = url.pathname.split('/');
    const rows = tables[decodeURIComponent(table)] || new Map();
    const method = options.method || 'GET';
    if (method === 'PATCH') {
        const body = JSON.parse(options.body);
        const apply = ({ id: rowId, fields }) => { const row = rows.get(rowId); row.fields = { ...row.fields, ...fields }; return structuredClone(row); };
        return Response.json(id ? apply({ id, fields: body.fields }) : { records: body.records.map(apply) });
    }
    if (id) return rows.has(id) ? Response.json(structuredClone(rows.get(id))) : new Response('{}', { status: 404 });
    const formula = url.searchParams.get('filterByFormula') || '';
    let records = [...rows.values()];
    const parent = formula.match(/\{ParentMessageID\}='(rec\w+)'/g)?.map(part => part.match(/'(rec\w+)'/)[1]);
    if (parent) records = records.filter(row => parent.includes(row.fields.ParentMessageID));
    else if (formula.includes('FIND(')) {
        const planId = formula.match(/FIND\('(rec\w+)'/)?.[1];
        records = records.filter(row => [row.fields.SessionID, row.fields.ProjectId, row.fields.Collaborators].some(list => list?.includes(planId)) || table === 'Collaborator_Permissions');
    }
    return Response.json({ records: structuredClone(records) });
};

const { handleItemMove } = await import('../netlify/functions/item-move.js');
const token = jwt.sign({ userId: user, name: 'Tester' }, process.env.JWT_SECRET);
const call = body => handleItemMove(new Request('https://x.test/api/item-move', {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ sourcePlanId: source, destinationPlanId: dest, itemId: item, ...body })
}));

test('previews and moves the item with all of its chats and tasks', async () => {
    seed();
    const previewResponse = await call({ preview: true });
    const preview = await previewResponse.json();
    assert.equal(previewResponse.status, 200, JSON.stringify(preview));
    assert.deepEqual({ chats: preview.chats, messages: preview.messages, tasks: preview.tasks }, { chats: 2, messages: 3, tasks: 2 });

    const response = await call({ assignmentPreview: preview.fingerprint, itemName: 'Kayaks' });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.deepEqual(result.movedTaskIds.sort(), ['recTSK1AAAAAAAAAA', 'recTSK2AAAAAAAAAA']);
    for (const id of ['recMSG1AAAAAAAAAA', 'recMSG2AAAAAAAAAA', 'recMSG3AAAAAAAAAA']) assert.deepEqual(tables.Messages.get(id).fields.SessionID, [dest]);
    assert.deepEqual(tables.Messages.get('recMSG4AAAAAAAAAA').fields.SessionID, [source]);
    assert.deepEqual(tables.Tasks.get('recTSK1AAAAAAAAAA').fields.ProjectId, [dest]);
    assert.deepEqual(tables.Tasks.get('recTSK1AAAAAAAAAA').fields.LinkedItem, [item], 'the task stays linked to the item');
    assert.deepEqual(tables.Tasks.get('recTSK3AAAAAAAAAA').fields.ProjectId, [source]);
    const sourceData = JSON.parse(tables.Sessions.get(source).fields['Items with Variations']);
    const destData = JSON.parse(tables.Sessions.get(dest).fields['Items with Variations']);
    assert.equal(Object.hasOwn(sourceData.lockedInItems, item), false);
    assert.deepEqual(destData.lockedInItems[item], { q: 1 });
    assert.deepEqual(destData.eventDetails._commentTaskLinks, { recMSG3AAAAAAAAAA: 'recTSK2AAAAAAAAAA' });
    assert.ok(queries.some(([sql]) => sql === 'COMMIT'), 'plan history is committed');
    assert.equal(queries.filter(([sql]) => /INSERT INTO plan_replay_events \(plan_id, operation_id, kind, actor_id/.test(sql)).length, 2);
});

test('refuses a stale preview and a move without edit access', async () => {
    seed();
    const stale = await call({ assignmentPreview: 'old' });
    assert.equal(stale.status, 409);
    assert.equal(Object.hasOwn(JSON.parse(tables.Sessions.get(source).fields['Items with Variations']).lockedInItems, item), true);
    tables.Sessions.get(dest).fields.Collaborators = [];
    const denied = await call({ preview: true });
    assert.equal(denied.status, 403);
});

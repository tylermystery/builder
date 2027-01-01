import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, test } from 'node:test';
import jwt from 'jsonwebtoken';
import { ITEMS_TABLE, planAirtableRead } from '../netlify/functions/utils/airtable-query.mjs';
import shared from '../netlify/functions/utils/airtable-public.js';
import { handleAirtableData } from '../netlify/functions/airtable-data.mjs';
import { readPlanRole } from '../netlify/functions/utils/plan-guests.mjs';
import { planWriteFetch } from '../utils/planWriteFetch.js';

const me = 'recMe111111111111', other = 'recOther111111111', plan = 'recPlan1111111111', otherPlan = 'recPlan2222222222';
const item = 'recItem1111111111', store = 'recStore111111111', otherStore = 'recStore222222222';
const airtable = 'https://api.airtable.com/v0/base/';
const ask = (table, filter, who, more = {}) => planAirtableRead(table, null, new URLSearchParams({ ...(filter ? { filterByFormula: filter } : {}), ...more }), who);

let calls, answer, saved;
beforeEach(() => {
    saved = { fetch: globalThis.fetch, env: { ...process.env }, warn: console.warn };
    Object.assign(process.env, { AIRTABLE_PAT: 'server-key', BASE_ID: 'base', JWT_SECRET: 'test-secret' });
    console.warn = () => {};
    calls = [];
    answer = () => ({ records: [] });
    globalThis.fetch = async (url, options = {}) => {
        const call = { path: url.replace(airtable, ''), method: options.method || 'GET', headers: options.headers, fields: options.body && JSON.parse(options.body).fields };
        calls.push(call);
        const body = answer(call);
        return body instanceof Response ? body : Response.json(body);
    };
});
afterEach(() => { globalThis.fetch = saved.fetch; console.warn = saved.warn; process.env = saved.env; });

const send = (path, { method = 'GET', body, user, type = 'application/json', guest } = {}, options) => handleAirtableData(new Request(`https://site.test/api/airtable-data/${path}`, {
    method, body: body && (typeof body === 'string' ? body : JSON.stringify(body)),
    headers: { 'Content-Type': type, ...(user ? { Authorization: `Bearer ${jwt.sign({ userId: user }, 'test-secret')}` } : {}), ...(guest ? { 'X-Plan-Guest': guest } : {}) }
}), options);

test('no Airtable key is present in anything the site ships', () => {
    const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter(f => f && fs.existsSync(f) && fs.statSync(f).isFile());
    assert.deepEqual(files.filter(f => /pat[A-Za-z0-9]{14}\.[a-f0-9]{64}/.test(fs.readFileSync(f, 'utf8'))), []);
});

test('whole-table reads of plans, messages, tasks, people and permissions are refused', () => {
    for (const table of ['Sessions', 'Messages', 'Tasks', 'Users', 'Collaborator_Permissions', 'Image_Gallery']) {
        assert.equal(ask(table, null, { userId: me }).status, 400, table);
        for (const filter of ['TRUE()', "{Date} != ''", `OR(TRUE(), RECORD_ID()='${plan}')`, `FIND('', {SessionID_Rollup})`, `FIND('rec', {SessionID_Rollup})`]) {
            assert.equal(ask(table, filter, { userId: me }).status, 400, `${table} ${filter}`);
        }
    }
    for (const table of ['ReviewQueue', 'constructor', '__proto__', 'Historical_Products']) assert.equal(ask(table).status, 404);
});

test('filters cannot be extended past the approved shape', () => {
    for (const filter of [`FIND('${plan}', {SessionID_Rollup}) + 1`, `AND(FIND('${plan}', {SessionID_Rollup}), FIND('[PLAN_COMMENT:x') , TRUE()`, `FIND('${plan}', {SessionID_Rollup})\n`,
        `AND(FIND('${plan}', {SessionID_Rollup}), FIND('[PLAN_COMMENT:a'),1)`, `OR(FIND('${plan}', {SessionID_Rollup}), 1)`]) assert.equal(ask('Messages', filter).status, 400, filter);
});

test('looking up plans or chats by person requires being that person', () => {
    const mine = id => `FIND('${id}', ARRAYJOIN({Collaborators}))`;
    assert.equal(ask('Sessions', mine(me)).status, 401);
    assert.equal(ask('Sessions', mine(other), { userId: me }).status, 403);
    assert.ok(ask('Sessions', mine(me), { userId: me }).path);
    const withStore = ask('Sessions', `OR(${mine(me)}, FIND('${store}', ARRAYJOIN({Stores})))`, { userId: me });
    assert.equal(new URLSearchParams(withStore.path.split('?')[1]).get('filterByFormula'), mine(me));
    const active = (a, b) => `AND(AND(FIND("${a}", ARRAYJOIN({Collaborators}, ",")), FIND("${b}", ARRAYJOIN({Stores}, ","))), OR({Archived} = FALSE(), {Archived} = BLANK()))`;
    assert.ok(ask('Sessions', active(me, store), { userId: me }).path);
    assert.equal(ask('Sessions', active(other, store), { userId: me }).status, 403);
    assert.equal(ask('Messages', `{SenderID}='${other}'`, { userId: me }).status, 403);
    assert.equal(ask('Messages', `{SenderID} = '${other}'`, { guestId: other }).status, 403);
    assert.ok(ask('Messages', `{SenderID} = 'user-123-abc'`, { guestId: 'user-123-abc' }).path);
    assert.equal(ask('Messages', `{SenderID} = 'user-123-abc'`, { guestId: 'user-999-zzz' }).status, 403);
});

test('people lookups return names only; hidden fields, sorts and page sizes are checked', () => {
    const users = ask('Users', `OR(RECORD_ID()='${me}',RECORD_ID()='${other}')`, {}, { 'fields[]': 'Email' });
    assert.deepEqual(new URLSearchParams(users.path.split('?')[1]).getAll('fields[]'), ['Name']);
    assert.equal(ask('Stores', null, {}, { 'fields[]': 'Users' }).status, 400);
    assert.equal(ask('Messages', `FIND('${plan}', {SessionID_Rollup})`, {}, { 'sort[0][field]': 'SenderID' }).status, 400);
    assert.equal(ask('Stores', null, {}, { pageSize: '1000' }).status, 400);
    assert.equal(planAirtableRead('Users', me, new URLSearchParams(), { userId: me }).status, 400);
});

test('stores and items leave without private links; dashboard links go to publishers only', async () => {
    answer = () => ({ records: [{ id: store, fields: { Name: 'Shop', Sessions: [plan], Users: [me], ContactEmail: 'a@b.c', OwnerDashboardID: 'key', PublishPermission: [me],
        'Store Details json': '{"notifications":{"defaultChatEmail":"x@y.z"},"businessInfo":{"phone":"1"}}' } }], offset: 'itr/rec' });
    const visitor = await (await send('Stores')).json();
    assert.deepEqual(Object.keys(visitor.records[0].fields), ['Name', 'PublishPermission', 'Store Details json']);
    assert.equal(visitor.records[0].fields['Store Details json'], '{"businessInfo":{"phone":"1"}}');
    assert.equal(visitor.offset, 'itr/rec');
    assert.equal((await (await send('Stores', { user: me })).json()).records[0].fields.OwnerDashboardID, 'key');
    assert.equal((await (await send('Stores', { user: other })).json()).records[0].fields.OwnerDashboardID, undefined);
    assert.deepEqual(shared.publicItem({ id: item, fields: { Name: 'Kayak', Sessions: [plan], 'Liked By Users': [me] } }).fields, { Name: 'Kayak' });
    assert.equal(calls[0].headers.Authorization, 'Bearer server-key');
});

test('tasks for a plan are filtered on the server across every page', async () => {
    const task = (id, planId) => ({ id, fields: { Name: id, ProjectId: [planId] } });
    answer = ({ path }) => (path.includes('offset=') ? { records: [task('b', plan)] } : { records: [task('a', plan), task('x', otherPlan)], offset: 'next' });
    const response = await send(`Tasks?${new URLSearchParams([['filterByFormula', `FIND('${plan}', ARRAYJOIN({ProjectId}))`], ['fields[]', 'Name']])}`, {}, { access: { role: async () => 'editor' } });
    assert.deepEqual((await response.json()).records.map(row => row.id), ['a', 'b']);
    assert.match(calls[0].path, /ProjectId/);
    assert.doesNotMatch(calls[0].path, /filterByFormula/);
});

test('an RSVP moves only the signed-in person, whatever the browser sends', async () => {
    answer = ({ method, fields }) => ({ id: item, fields: method === 'PATCH' ? fields : { RSVPs: [other], RSVPMaybe: [me] } });
    assert.equal((await send(`${ITEMS_TABLE}/${item}`, { method: 'PATCH', body: { fields: { RSVPs: [me] } } })).status, 401);
    await send(`${ITEMS_TABLE}/${item}`, { method: 'PATCH', user: me, body: { fields: { RSVPs: [me], RSVPMaybe: [], RSVPNo: [other] } } });
    assert.deepEqual(calls.at(-1).fields, { RSVPs: [other, me], RSVPMaybe: [], RSVPNo: [] });
    await send(`${ITEMS_TABLE}/${item}`, { method: 'PATCH', user: me, body: { fields: { RSVPs: [], RSVPMaybe: [], RSVPNo: [] } } });
    assert.deepEqual(calls.at(-1).fields, { RSVPs: [other], RSVPMaybe: [], RSVPNo: [] });
});

test('item options and events need a publisher of the right store', async () => {
    let publishers = { [store]: [me], [otherStore]: [other] }, itemFields = { Stores: [store] };
    const planRecord = { id: plan, fields: { Stores: [store], LinkedItem: [item] } };
    answer = ({ path, method, fields }) => {
        if (path.startsWith('Stores')) return { records: Object.entries(publishers).map(([id, PublishPermission]) => ({ id, fields: { PublishPermission } })) };
        if (path.startsWith('Sessions')) return planRecord;
        return { id: item, fields: method === 'GET' ? itemFields : fields };
    };
    const access = editor => ({ readAccess: async () => ({ plan: planRecord, editor }) });
    const options = user => send(`${ITEMS_TABLE}/${item}`, { method: 'PATCH', user, body: { fields: { Options: 'A' } } });
    assert.equal((await options(me)).status, 200);
    assert.equal((await options(other)).status, 403);
    for (const fields of [{ Price: 0 }, { Options: 'A', Price: 0 }, { Options: 1 }, {}]) assert.equal((await send(`${ITEMS_TABLE}/${item}`, { method: 'PATCH', user: me, body: { fields } })).status, 400);

    const event = { Name: 'Picnic', 'Item Type': 'Event', Status: 'Available', LinkedSession: [plan] };
    const publish = (user, editor, path = ITEMS_TABLE, method = 'POST') => send(path, { method, user, body: { fields: event } }, access(editor));
    assert.equal((await publish(me, true)).status, 200);
    assert.equal((await publish(me, false)).status, 403, 'publisher without access to the plan');
    assert.equal((await publish(other, true)).status, 403, 'plan editor who does not publish for its store');
    itemFields = {};
    assert.equal((await publish(me, true, `${ITEMS_TABLE}/${item}`, 'PATCH')).status, 200);
    planRecord.fields.LinkedItem = [];
    assert.equal((await publish(me, true, `${ITEMS_TABLE}/${item}`, 'PATCH')).status, 403, 'event linked to another plan');
    assert.equal((await send('Stores', { method: 'POST', user: me, body: { fields: { Name: 'x' } } })).status, 400);
    assert.equal((await send(`${ITEMS_TABLE}/${item}`, { method: 'DELETE', user: me })).status, 405);
});

test('an event is listed only in stores its publisher publishes for', async () => {
    const third = 'recStore333333333';
    const publishers = { [store]: [me], [otherStore]: [me], [third]: [other] };
    const planRecord = { id: plan, fields: { Stores: [store, third], LinkedItem: [item] } };
    let listed = [store, third];
    answer = ({ path, method, fields }) => {
        if (path.startsWith('Stores')) return { records: Object.entries(publishers).map(([id, PublishPermission]) => ({ id, fields: { PublishPermission } })) };
        if (path.startsWith('Sessions')) return planRecord;
        return { id: item, fields: method === 'GET' ? { Stores: listed } : fields };
    };
    const event = { Name: 'Picnic', 'Item Type': 'Event', Status: 'Available', LinkedSession: [plan] };
    const publish = (more, { user = me, update = false } = {}) => send(update ? `${ITEMS_TABLE}/${item}` : ITEMS_TABLE,
        { method: update ? 'PATCH' : 'POST', user, body: { fields: { ...event, ...more } } }, { readAccess: async () => ({ plan: planRecord, editor: true }) });

    assert.equal((await publish({ Stores: [store, otherStore], Categories: 'Socials' })).status, 200);
    assert.deepEqual([calls.at(-1).fields.Stores, calls.at(-1).fields.Categories], [[store, otherStore], 'Socials']);
    assert.equal((await publish({})).status, 200);
    assert.deepEqual([calls.at(-1).fields.Stores, calls.at(-1).fields.Categories], [[store], 'Events'], 'starts in the plan’s own store');
    assert.equal((await publish({ Stores: [store, third] })).status, 403);
    for (const Stores of ['x', ['x'], [store, store], null]) assert.equal((await publish({ Stores })).status, 400);

    assert.equal((await publish({ Stores: [third, otherStore] }, { update: true })).status, 200, 'moves between own stores, leaves the other');
    assert.equal((await publish({ Stores: [store] }, { update: true })).status, 403, 'cannot remove it from someone else’s store');
    assert.equal((await publish({}, { update: true })).status, 200);
    assert.equal(Object.hasOwn(calls.at(-1).fields, 'Stores'), false, 'an ordinary update leaves its stores alone');
    listed = [third];
    assert.equal((await publish({}, { update: true })).status, 200, 'still editable by the plan’s store');
    listed = [];
    assert.equal((await publish({ Stores: [store] }, { update: true })).status, 200, 'an older event can be listed');
});

test('a rejected server key is never reported as the visitor’s sign-in problem', async () => {
    answer = () => Response.json({ error: { type: 'AUTHENTICATION_REQUIRED' } }, { status: 401 });
    assert.equal((await send('Stores')).status, 502);
    answer = () => Response.json({ error: { message: 'bad' } }, { status: 422 });
    assert.equal((await send('Stores')).status, 422);
});

test('the browser never contacts Airtable, and long filters travel in the body', async () => {
    const sent = [];
    globalThis.fetch = async (url, options) => { sent.push({ url, ...options }); return Response.json({}); };
    globalThis.localStorage = { getItem: key => ({ jwt: 'token', chatUserId: 'user-1-abc' })[key] };
    try {
        await planWriteFetch(`${airtable}Stores?`);
        await planWriteFetch(`${airtable}Sessions/${plan}`);
        const filter = `OR(${Array(200).fill(`RECORD_ID()='${item}'`).join(',')})`;
        await planWriteFetch(`${airtable}${ITEMS_TABLE}?filterByFormula=${encodeURIComponent(filter)}`);
        await planWriteFetch(`${airtable}${ITEMS_TABLE}/${item}`, { method: 'PATCH', body: '{}' });
        await planWriteFetch('/api/other');
        assert.deepEqual(sent.map(call => call.url), ['/api/airtable-data/Stores', `/api/airtable-data/Sessions/${plan}`, `/api/airtable-data/${ITEMS_TABLE}`, `/api/airtable-data/${ITEMS_TABLE}/${item}`, '/api/other']);
        assert.equal(sent[1].headers.Authorization, 'Bearer token');
        assert.equal(sent[2].method, 'POST');
        globalThis.fetch = async url => { sent.push({ path: url }); return Response.json({ records: [] }); };
        assert.equal((await send(ITEMS_TABLE, { method: 'POST', type: 'application/x-www-form-urlencoded', body: sent[2].body })).status, 200);
        assert.equal(new URL(sent.at(-1).path).searchParams.get('filterByFormula'), filter);
    } finally { delete globalThis.localStorage; }
});

test('guests get only the chats and tasks that are shared with them, or that they wrote', async () => {
    const plan = 'recGuestPlan11111'; // Roles are remembered briefly, so this plan is not used elsewhere.
    const message = (id, fields = {}) => ({ id, fields: { Content: id, SessionID: [plan], SenderID: other, ...fields } });
    const [open, secret, reply, secretReply, mine, answerToMine, taskChat] = ['Open', 'Secret', 'Reply', 'Hidden', 'Mine', 'Answer', 'Task']
        .map(name => `rec${name.padEnd(14, '1')}`);
    const [task, privateTask] = ['recTaskShared11111', 'recTaskPrivate1111'];
    const all = [message(open), message(secret), message(reply, { ParentMessageID: open }), message(secretReply, { ParentMessageID: 'recEarlierPage1111' }),
        message(mine, { SenderID: me }), message(answerToMine, { ParentMessageID: mine }), message(taskChat, { Content: `[TASK:${task}] Task: Bring snacks` }),
        message('recSystem11111111', { SenderID: 'system' })];
    answer = ({ path }) => {
        if (path.startsWith('Messages?') && decodeURIComponent(path).includes('RECORD_ID()')) return { records: [message('recEarlierPage1111')] };
        if (path.startsWith('Messages/')) return all.find(row => path.endsWith(row.id));
        if (path.startsWith('Tasks')) return { records: [task, privateTask].map(id => ({ id, fields: { Name: id, ProjectId: [plan] } })) };
        return { records: all, offset: 'itr/rec' };
    };
    const access = role => ({ access: { role: async () => role, shared: async () => new Set([open, task]) } });
    const filter = new URLSearchParams({ filterByFormula: `FIND('${plan}', {SessionID_Rollup})` });
    const names = async response => (await response.json()).records.map(row => row.id);
    const guest = 'recGuest111111111';
    assert.deepEqual(await names(await send(`Messages?${filter}`, { user: me }, access('guest'))), [open, reply, mine, answerToMine, taskChat]);
    assert.deepEqual(await names(await send(`Messages?${filter}`, { guest: 'user-1-abc' }, access('guest'))), [open, reply, taskChat]);
    assert.equal((await names(await send(`Messages?${filter}`, { user: other }, access('editor')))).length, all.length);
    assert.equal((await send(`Messages/${secret}`, { user: guest }, access('guest'))).status, 403);
    assert.equal((await send(`Messages/${open}`, { user: guest }, access('guest'))).status, 200);
    const tasks = new URLSearchParams({ filterByFormula: `FIND('${plan}', ARRAYJOIN({ProjectId}))` });
    assert.deepEqual(await names(await send(`Tasks?${tasks}`, { user: guest }, access('guest'))), [task]);
});

test('guests are given the guest version of a plan; collaborators, and plans without guest settings, are unchanged', async () => {
    const data = guestPage => JSON.stringify({ lockedInItems: { [item]: { quantity: 1, overridePrice: 12 }, [store]: { quantity: 1 } }, guestPage });
    let stored = data({ join: 'ticket', tickets: { general: { price: 50 } }, items: { [store]: 'behind' } });
    answer = call => (call.path.startsWith('Sessions?') ? { records: [{ id: plan, fields: { 'Items with Variations': stored, PaymentHistory: '[]' } }] }
        : { id: plan, fields: { 'Items with Variations': stored, PaymentHistory: '[]' } });
    const roles = [];
    const access = role => ({ access: { role: async () => { roles.push(role); return role; } } });
    const seen = async response => { const body = await response.json(); return (body.records?.[0] || body).fields; };
    const list = `Sessions?${new URLSearchParams({ filterByFormula: `OR(RECORD_ID()='${plan}')` })}`;
    for (const path of [`Sessions/${plan}`, list]) {
        const fields = await seen(await send(path, { user: 'recTicketGuest111' }, access('guest')));
        assert.equal(fields.PaymentHistory, undefined);
        assert.deepEqual(JSON.parse(fields['Items with Variations']).lockedInItems, { [item]: { quantity: 1 } });
        assert.equal((await seen(await send(path, { user: 'recTicketHost1111' }, access('editor'))))['Items with Variations'], stored);
    }
    stored = data(undefined);
    roles.length = 0;
    assert.equal((await seen(await send(`Sessions/${plan}`, {}, access('guest'))))['Items with Variations'], stored);
    assert.deepEqual(roles, [], 'no extra lookup for other plans');
});

test('when access cannot be checked, private chats are not returned', async () => {
    answer = () => ({ records: [{ id: 'recSecret11111111', fields: { SessionID: [otherPlan], Content: 'Secret' } }] });
    const access = { role: async () => { throw new Error('down'); }, shared: async () => new Set() };
    const error = console.error; console.error = () => {};
    const response = await send(`Messages?${new URLSearchParams({ filterByFormula: `FIND('${otherPlan}', {SessionID_Rollup})` })}`, { user: 'recNew11111111111' }, { access });
    console.error = error;
    assert.equal(response.status, 502);
});

test('roles: link visitors and recorded guests are guests; existing teams and shop publishers are not', async () => {
    const guests = new Set(['recGuest111111111']);
    const pool = { query: async (sql, [, userId]) => ({ rows: guests.has(userId) ? [{}] : [] }) };
    const load = async path => (path.startsWith('Stores/') ? { fields: { PublishPermission: ['recStaff111111111'] } } : { fields: { OwnedStore: [store] } });
    const saved = { id: plan, fields: { Collaborators: [other, me, 'recGuest111111111'], Stores: [store],
        'Items with Variations': JSON.stringify({ planActivity: { createdBy: other }, leftCollaborators: ['recGone1111111111'] }) } };
    const role = (id, more = {}, target = saved) => readPlanRole(id && { id, ...more }, target, { pool, load });
    assert.equal(await role(other), 'owner');
    assert.equal(await role(me), 'editor');
    assert.equal(await role('recGuest111111111'), 'guest');
    assert.equal(await role('recVisitor1111111'), 'guest');
    assert.equal(await role(null), 'guest');
    assert.equal(await role('recStaff111111111'), 'editor');
    assert.equal(await role('recGone1111111111'), 'guest');
    assert.equal(await role('recBoss1111111111', { isOwner: true }), 'owner');
    assert.equal(await role(null, {}, { id: plan, fields: {} }), 'open');
});

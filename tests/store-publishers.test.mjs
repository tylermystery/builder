// Set PGLITE_MODULE to a PGlite entry file to run the same checks against real Postgres.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';
import { createStorePublishersHandler } from '../netlify/functions/store-publishers.mjs';
import { createPartnerStoreHandler } from '../netlify/functions/create-partner-store.mjs';

const STORE = 'recStore111111111', OTHER = 'recStore222222222';
const PLATFORM = 'recPlatform111111', PUB = 'recPublisher11111', MATE = 'recTeammate111111', STRANGER = 'recStranger111111';
const LIVE = 'https://whatthefun.wtf', PREVIEW = 'https://preview--example.netlify.app';

function fakePool() {
    const requests = new Map(), log = [];
    const query = async (sql, p = []) => {
        if (sql.includes('INSERT INTO store_publisher_changes')) log.unshift({ store_id: p[0], action: p[1], user_id: p[2], email: p[3], changed_by_email: p[5], created_at: new Date() });
        else if (sql.includes('FROM store_publisher_changes')) return { rows: log.filter(row => row.store_id === p[0]) };
        else if (sql.includes('INSERT INTO store_access_requests')) {
            const key = `${p[0]}:${p[1]}`, before = requests.get(key)?.status;
            const row = { store_id: p[0], user_id: p[1], store_name: p[2], user_name: p[3], user_email: p[4], requested_at: new Date(), status: before === 'declined' ? 'declined' : 'pending' };
            requests.set(key, row);
            return { rows: [row] };
        } else if (sql.includes('FROM store_access_requests')) return { rows: [...requests.values()].filter(row => row.status === 'pending' && (!p[0] || row.store_id === p[0])) };
        else if (sql.includes('ANY($2')) { for (const id of p[1]) { const row = requests.get(`${p[0]}:${id}`); if (row) row.status = 'approved'; } }
        else if (sql.includes('UPDATE store_access_requests')) {
            const row = requests.get(`${p[0]}:${p[1]}`);
            if (row?.status !== 'pending') return { rows: [] };
            row.status = p[2];
            return { rows: [row] };
        }
        return { rows: [] };
    };
    return { query, connect: async () => ({ query, release() {} }) };
}

async function realPool() {
    const { PGlite } = await import(process.env.PGLITE_MODULE);
    const db = new PGlite();
    await db.exec(readFileSync(new URL('../netlify/database/migrations/20270101190000_create_store_publisher_access.sql', import.meta.url), 'utf8'));
    const query = (sql, params) => db.query(sql, params);
    return { query, connect: async () => ({ query, release() {} }) };
}

async function setup(t) {
    const before = { ...process.env }, realFetch = globalThis.fetch;
    Object.assign(process.env, { JWT_SECRET: 'test-only', AIRTABLE_PAT: 'test', BASE_ID: 'base' });
    delete process.env.NETLIFY_DEV;
    t.after(() => { globalThis.fetch = realFetch; for (const key of ['JWT_SECRET', 'AIRTABLE_PAT', 'BASE_ID', 'NETLIFY_DEV']) if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key]; });
    const users = new Map([[PLATFORM, 'boss@x.test'], [PUB, 'pub@x.test'], [MATE, 'Mate@X.test'], [STRANGER, 'new@x.test']].map(([id, Email]) => [id, { id, fields: { Email, Name: Email.split('@')[0] } }]));
    const stores = new Map([[STORE, [PUB]], [OTHER, []]].map(([id, PublishPermission]) => [id, { id, fields: { Name: id === STORE ? 'Glow Bocce' : 'Other', OwnerDashboardID: 'dash_secret', PublishPermission } }]));
    const world = { users, stores, writes: [], failPatch: false };
    globalThis.fetch = async (url, init = {}) => {
        const { pathname, searchParams } = new URL(url);
        const [table, id] = pathname.split('/').slice(3);
        const formula = searchParams.get('filterByFormula') || '';
        if (init.method) world.writes.push([init.method, table, JSON.parse(init.body)]);
        if (table === 'Users') {
            if (init.method === 'POST') { const user = { id: 'recCreated1111111', fields: JSON.parse(init.body).records[0].fields }; users.set(user.id, user); return Response.json({ records: [user] }); }
            if (id) return Response.json(users.get(id));
            return Response.json({ records: [...users.values()].filter(user => formula.includes(user.id) || formula.endsWith(`='${user.fields.Email.toLowerCase()}'`)) });
        }
        if (id) {
            const store = stores.get(id);
            if (!store) return new Response('{}', { status: 404 });
            if (init.method === 'PATCH') { if (world.failPatch) return new Response('{}', { status: 500 }); Object.assign(store.fields, JSON.parse(init.body).fields); }
            return Response.json(structuredClone(store));
        }
        return Response.json({ records: [...stores.values()].filter(store => formula.endsWith(`='${store.fields.Name.toLowerCase()}'`)) });
    };
    const pool = process.env.PGLITE_MODULE ? await realPool() : fakePool();
    const handler = createStorePublishersHandler({ getPool: () => pool, isWtf: async user => user.userId === PLATFORM });
    const partner = createPartnerStoreHandler({ getPool: () => pool });
    const headers = userId => (userId ? { Authorization: `Bearer ${jwt.sign({ userId, email: users.get(userId)?.fields.Email, name: 'Someone' }, 'test-only')}` } : {});
    const reply = async response => ({ status: response.status, ...(await response.json()) });
    return Object.assign(world, {
        list: () => stores.get(STORE).fields.PublishPermission,
        get: async (userId, query = `?storeId=${STORE}`, origin = LIVE) => reply(await handler(new Request(`${origin}/api/store-publishers${query}`, { headers: headers(userId) }))),
        post: async (userId, body, origin = LIVE) => reply(await handler(new Request(`${origin}/api/store-publishers`, { method: 'POST', headers: headers(userId), body: JSON.stringify({ storeId: STORE, ...body }) }))),
        claim: async (userId, name = 'glow bocce', origin = LIVE) => reply(await partner(new Request(`${origin}/.netlify/functions/create-partner-store`, { method: 'POST', headers: headers(userId), body: JSON.stringify({ name }) }))),
    });
}

test('platform publishers manage any store, a store’s publishers only their own, others none', async t => {
    const w = await setup(t);
    assert.equal((await w.get(null)).status, 401);
    assert.equal((await w.get(STRANGER)).status, 403);
    assert.equal((await w.post(STRANGER, { action: 'add', email: 'new@x.test' })).status, 403);
    assert.equal((await w.post(PUB, { action: 'add', storeId: OTHER, email: 'mate@x.test' })).status, 403);
    assert.deepEqual(w.writes, []);

    const added = await w.post(PLATFORM, { action: 'add', email: ' MATE@x.test ' });
    assert.equal(added.status, 200);
    assert.deepEqual(w.list(), [PUB, MATE]);
    assert.deepEqual(added.changes.map(c => [c.action, c.who, c.by]), [['added', 'mate@x.test', 'boss@x.test']]);
    assert.equal((await w.post(PUB, { action: 'add', email: 'mate@x.test' })).status, 409);
    assert.equal((await w.post(PUB, { action: 'remove', userId: MATE })).status, 200);
    assert.deepEqual(w.list(), [PUB]);
    assert.equal((await w.post(MATE, { action: 'add', email: 'new@x.test' })).status, 403, 'removal takes effect at once');
    assert.equal((await w.post(PLATFORM, { action: 'add', storeId: OTHER, email: 'new@x.test' })).status, 200);
});

test('nobody removes themselves, also through a second account with the same email', async t => {
    const w = await setup(t);
    assert.equal((await w.post(PUB, { action: 'remove', userId: PUB })).status, 400);
    const twin = 'recPublisherTwin1';
    w.users.set(twin, { id: twin, fields: { Email: 'PUB@x.test', Name: 'pub' } });
    w.stores.get(STORE).fields.PublishPermission = [PUB, twin, MATE];
    assert.equal((await w.post(PUB, { action: 'remove', userId: twin })).status, 400);
    assert.equal((await w.get(PUB)).publishers.length, 2);
    assert.equal((await w.post(MATE, { action: 'remove', userId: twin })).status, 200);
    assert.deepEqual(w.list(), [MATE], 'both accounts lose access');
});

test('an email without an account needs a confirmation first', async t => {
    const w = await setup(t);
    assert.equal((await w.post(PUB, { action: 'add', email: 'nope' })).status, 400);
    const asked = await w.post(PUB, { action: 'add', email: 'fresh@x.test' });
    assert.deepEqual([asked.status, asked.noAccount, w.writes.length], [404, true, 0]);
    assert.equal((await w.post(PUB, { action: 'add', email: 'fresh@x.test', createAccount: true })).status, 200);
    assert.deepEqual(w.list(), [PUB, 'recCreated1111111']);
    assert.equal(w.users.get('recCreated1111111').fields.Email, 'fresh@x.test');
});

test('claiming an existing store files a request and never shows its dashboard link', async t => {
    const w = await setup(t);
    const visitor = await w.claim(null), stranger = await w.claim(STRANGER), owner = await w.claim(PUB);
    assert.equal(visitor.access, 'sign-in');
    assert.equal(stranger.access, 'pending');
    assert.ok(![visitor, stranger].some(reply => JSON.stringify(reply).includes('dash_')));
    assert.equal(owner.dashboardId, 'dash_secret');
    assert.deepEqual(w.writes, []);

    assert.equal((await w.get(PUB, '?view=requests')).status, 403);
    assert.deepEqual((await w.get(PLATFORM, '?view=requests')).requests.map(r => [r.storeName, r.userId, r.email]), [['Glow Bocce', STRANGER, 'new@x.test']]);
    assert.equal((await w.get(PUB)).requests.length, 1);
    assert.equal((await w.post(STRANGER, { action: 'approve', userId: STRANGER })).status, 403);
    const approved = await w.post(PLATFORM, { action: 'approve', userId: STRANGER });
    assert.deepEqual([approved.status, approved.requests.length, w.list()], [200, 0, [PUB, STRANGER]]);
    assert.equal((await w.post(PLATFORM, { action: 'approve', userId: STRANGER })).status, 409);

    await w.post(PUB, { action: 'remove', userId: STRANGER });
    assert.equal((await w.claim(STRANGER)).access, 'pending', 'someone removed can ask again');
    assert.equal((await w.post(PUB, { action: 'decline', userId: STRANGER })).status, 200);
    assert.deepEqual(w.list(), [PUB]);
    assert.equal((await w.claim(STRANGER)).access, 'declined');
});

test('other releases can look but not change, and a refused save is reported', async t => {
    const w = await setup(t);
    const seen = await w.get(PUB, undefined, PREVIEW);
    assert.deepEqual([seen.status, seen.canEdit, seen.publishers.length], [200, false, 1]);
    assert.equal((await w.post(PUB, { action: 'add', email: 'mate@x.test' }, PREVIEW)).status, 403);
    assert.equal((await w.claim(STRANGER, undefined, PREVIEW)).access, 'unavailable');
    w.failPatch = true;
    assert.equal((await w.post(PUB, { action: 'add', email: 'mate@x.test' })).status, 502);
    assert.deepEqual(w.list(), [PUB]);
    if (process.env.PGLITE_MODULE) assert.equal((await w.get(PUB)).changes.length, 0, 'the history is rolled back');
});

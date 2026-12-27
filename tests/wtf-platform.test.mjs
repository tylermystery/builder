import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createWtfPlatformHandler } from '../netlify/functions/wtf-platform.mjs';
import { sanitizeDirectory } from '../netlify/functions/utils/wtf-directory.mjs';

const SECRET = 'test-only-secret';
const storeId = 'recStore111111111';
const token = (email, userId = 'recUser1111111111') => `Bearer ${jwt.sign({ userId, email }, SECRET)}`;

function fakePool() {
    const statuses = new Map();
    const publishers = new Map([['tyler@tylersmysterytours.com', null]]);
    return {
        statuses,
        publishers,
        async connect() { return { query: this.query, release() {} }; },
        query: async (sql, params = []) => {
            if (sql.includes('INSERT INTO wtf_publishers')) {
                if (publishers.has(params[0])) return { rows: [] };
                publishers.set(params[0], params[1]);
                return { rows: [{ email: params[0] }] };
            }
            if (sql.includes('DELETE FROM wtf_publishers')) { publishers.delete(params[0]); return { rows: [] }; }
            if (sql.includes('FROM wtf_publishers') && !params.length) return { rows: [...publishers].map(([email, added_by]) => ({ email, added_by })) };
            if (sql.includes('FROM wtf_publishers')) return { rows: publishers.has(params[0]) ? [{}] : [] };
            if (sql.includes('INSERT INTO store_statuses')) { statuses.set(params[0], params[1]); return { rows: [] }; }
            if (sql.includes('FROM store_statuses')) return { rows: [...statuses].filter(([, s]) => s !== 'active').map(([store_id, status]) => ({ store_id, status })) };
            if (sql.includes('FROM store_item_links')) return { rows: [] };
            return { rows: [] };
        },
    };
}

function setup(t) {
    const previous = { secret: process.env.JWT_SECRET, dev: process.env.NETLIFY_DEV, pat: process.env.AIRTABLE_PAT, base: process.env.BASE_ID };
    const realFetch = globalThis.fetch;
    process.env.JWT_SECRET = SECRET;
    process.env.NETLIFY_DEV = 'true';
    process.env.AIRTABLE_PAT = 'test-placeholder';
    process.env.BASE_ID = 'test-base';
    globalThis.fetch = async url => (String(url).includes(`/Stores/${storeId}`) ? Response.json({ id: storeId, fields: {} }) : new Response('{}', { status: 404 }));
    t.after(() => {
        globalThis.fetch = realFetch;
        for (const [key, env] of [['secret', 'JWT_SECRET'], ['dev', 'NETLIFY_DEV'], ['pat', 'AIRTABLE_PAT'], ['base', 'BASE_ID']]) {
            if (previous[key] === undefined) delete process.env[env]; else process.env[env] = previous[key];
        }
    });
    const pool = fakePool();
    return { pool, handler: createWtfPlatformHandler({ getPool: () => pool, liveDirectory: async () => ({ statuses: { [storeId]: 'archived' }, links: [] }) }) };
}

const post = (handler, body, auth, origin = 'http://localhost:8889') => handler(new Request(`${origin}/api/wtf-platform`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) }, body: JSON.stringify(body),
}));

test('only WTF publishers can change a shop status, and the directory reflects it', async t => {
    const { handler, pool } = setup(t);
    const body = { action: 'set-store-status', storeId, status: 'archived' };
    assert.equal((await post(handler, body)).status, 401);
    assert.equal((await post(handler, body, token('someone@example.test'))).status, 403);
    assert.equal(pool.statuses.size, 0);

    const ok = await post(handler, body, token('Tyler@TylersMysteryTours.com'));
    assert.equal(ok.status, 200);
    assert.equal(pool.statuses.get(storeId), 'archived');

    const directory = await (await handler(new Request('http://localhost:8889/api/wtf-platform?view=directory', { headers: { Authorization: token('tyler@tylersmysterytours.com') } }))).json();
    assert.deepEqual(directory.statuses, { [storeId]: 'archived' });
    assert.equal(directory.isWtfPublisher, true);
    assert.equal(directory.canEdit, true);

    assert.equal((await post(handler, { ...body, status: 'deleted' }, token('tyler@tylersmysterytours.com'))).status, 400);
});

test('other releases read the live directory and never write', async t => {
    const { handler, pool } = setup(t);
    const origin = 'https://preview--example.netlify.app';
    const res = await post(handler, { action: 'set-store-status', storeId, status: 'removed' }, token('tyler@tylersmysterytours.com'), origin);
    assert.equal(res.status, 403);
    assert.equal(pool.statuses.size, 0);
    const directory = await (await handler(new Request(`${origin}/api/wtf-platform?view=directory`))).json();
    assert.deepEqual(directory.statuses, { [storeId]: 'archived' });
    assert.equal(directory.isWtfPublisher, false);
    assert.equal(directory.canEdit, false);
});

test('directory feed keeps only well-formed statuses and links', () => {
    assert.deepEqual(sanitizeDirectory({
        statuses: { [storeId]: 'archived', recBad: 'archived', recStore222222222: 'exploded' },
        links: [{ itemKey: 'public-12', storeId, extra: 'x' }, { itemKey: 'manual-1', storeId }, { itemKey: 'rec12345678901234', storeId: 'nope' }],
    }), { statuses: { [storeId]: 'archived' }, links: [{ itemKey: 'public-12', storeId }] });
});

test('escalating an item creates a draft store owned by the publisher and links the item to it', async t => {
    const { pool } = setup(t);
    const newStore = 'recNewStore123456';
    const sent = [];
    globalThis.fetch = async (url, init = {}) => {
        if (init.method === 'POST') { sent.push(JSON.parse(init.body)); return Response.json({ id: newStore }); }
        return Response.json({ records: [] });
    };
    const writes = [];
    pool.connect = async () => ({ query: async (sql, params) => { writes.push([sql.trim().split(/\s+/).slice(0, 3).join(' '), params]); return { rows: [] }; }, release() {} });
    const handler = createWtfPlatformHandler({ getPool: () => pool });
    const res = await post(handler, { action: 'escalate', itemKey: 'public-7', name: 'Glow Bocce', description: 'Night games', sourceStoreId: storeId, authorId: 'recAuthor12345678' }, token('tyler@tylersmysterytours.com'));
    assert.equal(res.status, 201);
    assert.equal((await res.json()).status, 'draft');
    assert.deepEqual(sent[0].fields, { Name: 'Glow Bocce', Description: 'Night games', PublishPermission: ['recUser1111111111', 'recAuthor12345678'] });
    assert.ok(writes.some(([sql, params]) => sql.startsWith('INSERT INTO store_statuses') && params[0] === newStore));
    assert.ok(writes.some(([sql, params]) => sql.startsWith('INSERT INTO store_item_links') && params[0] === 'public-7' && params[1] === newStore));
    assert.equal((await post(handler, { action: 'escalate', itemKey: 'manual-1', name: 'x' }, token('tyler@tylersmysterytours.com'))).status, 400);
});

test('publishers can list, add and remove publishers, but never themselves', async t => {
    const { handler, pool } = setup(t);
    const tyler = token('tyler@tylersmysterytours.com');
    const list = auth => handler(new Request('http://localhost:8889/api/wtf-platform?view=publishers', { headers: auth ? { Authorization: auth } : {} }));
    assert.equal((await list()).status, 401);
    assert.equal((await list(token('new@example.test'))).status, 403);
    assert.equal((await post(handler, { action: 'add-publisher', email: 'new@example.test' }, token('new@example.test'))).status, 403);

    const added = await post(handler, { action: 'add-publisher', email: ' New@Example.test ' }, tyler);
    assert.equal(added.status, 201);
    assert.deepEqual((await added.json()).publishers.map(p => [p.email, p.addedBy, p.isYou]), [
        ['tyler@tylersmysterytours.com', null, true], ['new@example.test', 'tyler@tylersmysterytours.com', false],
    ]);
    assert.equal((await post(handler, { action: 'add-publisher', email: 'new@example.test' }, tyler)).status, 409);
    assert.equal((await post(handler, { action: 'add-publisher', email: 'nope' }, tyler)).status, 400);
    assert.equal((await list(token('new@example.test'))).status, 200);

    assert.equal((await post(handler, { action: 'remove-publisher', email: 'TYLER@tylersmysterytours.com' }, tyler)).status, 400);
    assert.equal((await post(handler, { action: 'remove-publisher', email: 'ghost@example.test' }, tyler)).status, 404);
    assert.equal((await post(handler, { action: 'remove-publisher', email: 'new@example.test' }, tyler)).status, 200);
    assert.deepEqual([...pool.publishers.keys()], ['tyler@tylersmysterytours.com']);
    assert.equal((await list(token('new@example.test'))).status, 403);
});

test('publishers cannot be changed from other releases', async t => {
    const { handler, pool } = setup(t);
    const res = await post(handler, { action: 'add-publisher', email: 'new@example.test' }, token('tyler@tylersmysterytours.com'), 'https://preview--example.netlify.app');
    assert.equal(res.status, 403);
    assert.equal(pool.publishers.size, 1);
});

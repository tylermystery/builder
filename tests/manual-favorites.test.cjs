const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const itemId = 'manual-presentation-123456';

function fixture() {
    const saved = new Map();
    const catalogUsers = [];
    const pool = {
        async query(statement, [userId, id, record]) {
            const key = `${userId}:${id}`;
            if (statement.startsWith('INSERT')) {
                assert.match(statement, /ON CONFLICT \(user_id, item_id\)/);
                saved.set(key, { userId, record: JSON.parse(record) });
                return { rows: [saved.get(key)] };
            }
            assert.match(statement, /WHERE user_id = \$1/);
            if (statement.startsWith('DELETE')) {
                assert.match(statement, /AND item_id = \$2/);
                saved.delete(key);
                return { rows: [] };
            }
            assert.match(statement, /^SELECT record FROM manual_item_favorites/);
            return { rows: [...saved.values()].filter(entry => entry.userId === userId) };
        }
    };
    const load = Module._load;
    const entry = require.resolve('../netlify/functions/update-user-prefs');
    const store = require.resolve('../netlify/functions/utils/manual-item-favorites');
    Module._load = function (request, ...args) {
        if (request === 'jsonwebtoken') return { verify: userId => ({ userId }) };
        if (request === '@netlify/database') return { getDatabase: () => ({ pool }) };
        if (request === 'node-fetch') return async (url, options) => {
            assert.equal(new URL(url).pathname.split('/').at(-1), 'recCatalogItem');
            if (options.method === 'PATCH') {
                catalogUsers.splice(0, catalogUsers.length, ...JSON.parse(options.body).fields['Liked By Users']);
            }
            return { ok: true, json: async () => ({ fields: { 'Liked By Users': catalogUsers } }) };
        };
        return load.call(this, request, ...args);
    };
    let handler;
    try {
        delete require.cache[entry];
        delete require.cache[store];
        ({ handler } = require(entry));
    } finally {
        Module._load = load;
    }
    return async (userId, body, action = 'manual-favorites') => {
        const response = await handler({
            httpMethod: body ? 'POST' : 'GET',
            headers: userId ? { authorization: `Bearer ${userId}` } : {},
            queryStringParameters: { action },
            body: body ? JSON.stringify({ action, ...body }) : undefined
        });
        return { status: response.statusCode, data: JSON.parse(response.body) };
    };
}

test('manual favorites are private, idempotent, and readable without the original plan', async () => {
    const request = fixture();
    const record = { id: itemId, fields: { Name: 'Make a picnic basket', Stores: ['recStore'], PlanOnlyNote: 'not part of the favorite' } };
    const save = { itemId, liked: true, record, userId: 'other-account' };
    assert.equal((await request(null, save)).status, 401);
    assert.equal((await request('owner', { ...save, record: { ...record, id: 'manual-add-other' } })).status, 400);
    assert.equal((await request('owner', save)).data.liked, true);
    assert.equal((await request('owner', save)).data.liked, true);

    const { data: { records } } = await request('owner');
    assert.equal(records.length, 1);
    assert.equal(records[0].fields.Name, record.fields.Name);
    assert.deepEqual(records[0].fields.Stores, ['recStore']);
    assert.equal(records[0].fields.PlanOnlyNote, undefined);
    assert.deepEqual((await request('other-account')).data.records, []);

    await request('other-account', { itemId, liked: false });
    assert.equal((await request('owner')).data.records.length, 1);
    assert.equal((await request('owner', { itemId, liked: false })).data.liked, false);
    assert.deepEqual((await request('owner')).data.records, []);
});

test('catalog favorites still use the original toggle', async () => {
    const request = fixture();
    const body = { itemId: 'recCatalogItem' };
    assert.equal((await request('owner', body, 'toggle-like')).data.liked, true);
    assert.equal((await request('owner', body, 'toggle-like')).data.liked, false);
    assert.deepEqual((await request('owner')).data.records, []);
});

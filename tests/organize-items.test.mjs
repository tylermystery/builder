import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { changeLabels, createOrganizeItemsHandler } from '../netlify/functions/utils/organize-items-handler.mjs';

const SECRET = 'test-only-secret';
const storeId = 'recStore111111111';
const publisher = 'recPublisher11111';
const itemId = 'recItem1111111111';

function setup(t) {
    const env = { ...process.env };
    const realFetch = globalThis.fetch;
    Object.assign(process.env, { JWT_SECRET: SECRET, NETLIFY_DEV: 'true', AIRTABLE_PAT: 'x', BASE_ID: 'base' });
    t.after(() => { globalThis.fetch = realFetch; process.env = env; });
    globalThis.fetch = async url => (new URL(String(url)).pathname.includes('/Stores/')
        ? Response.json({ id: storeId, fields: { PublishPermission: [publisher] } })
        : Response.json({ records: [{ id: itemId, fields: { Name: 'Taco Truck', Stores: [storeId], Categories: 'Food Trucks' } }] }));
    const log = [];
    const query = async (sql, params) => {
        log.push({ sql, params });
        if (sql.startsWith('SELECT id, data, current')) return { rows: [{ id: 7, data: null, current_variation_id: 3 }] };
        if (sql.startsWith('SELECT id, name')) return { rows: [{ id: 3, name: 'Big Taco Truck', price: '20', data: { pricingType: 'per person', categories: ['Food Trucks'] }, status: 'approved', hidden: false }] };
        if (sql.includes('INSERT INTO item_variations')) return { rows: [{ id: 4 }] };
        return { rows: [], rowCount: 1 };
    };
    const handler = createOrganizeItemsHandler({ getPool: () => ({ query, connect: async () => ({ query, release() {} }) }) });
    const post = (body, { userId = publisher, origin = 'http://localhost' } = {}) => handler(new Request(`${origin}/api/organize-items`, {
        method: 'POST', body: JSON.stringify({ storeId, ...body }), headers: userId ? { authorization: `Bearer ${jwt.sign({ userId }, SECRET)}` } : {},
    }));
    return { log, post };
}

test('labels are added once and removed by name, whatever their case', () => {
    assert.deepEqual(changeLabels(['Food Trucks', 'Lunch'], ['food  trucks', 'New'], ['LUNCH']), ['Food Trucks', 'New']);
});

test('a bulk change saves a new version that keeps the rest of the current one', async t => {
    const { log, post } = setup(t);
    const response = await post({ items: [itemId], add: { categories: ['Dinner'] } });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).changed, [{ key: itemId, categories: ['Food Trucks', 'Dinner'], tags: [], publicItemId: 7, variationId: 4, previousVariationId: 3 }]);
    const { params } = log.find(entry => entry.sql.includes('INSERT INTO item_variations'));
    assert.equal(params[2], 'Big Taco Truck');
    assert.equal(params[5], '20');
    assert.deepEqual(JSON.parse(params[6]), { pricingType: 'per person', categories: ['Food Trucks', 'Dinner'], tags: [] });
});

test('nothing is written when nothing changes, or when the request is refused', async t => {
    const { log, post } = setup(t);
    const add = { categories: ['food trucks'] };
    assert.deepEqual((await (await post({ items: [itemId], add })).json()).unchanged, [itemId]);
    assert.equal((await post({ items: [itemId], add }, { userId: null })).status, 401);
    assert.equal((await post({ items: [itemId], add }, { userId: 'recSomeone1111111' })).status, 403);
    assert.equal((await post({ items: [itemId], add }, { origin: 'https://preview.example.com' })).status, 403);
    assert.equal((await post({ items: ["rec' OR 1=1"], add })).status, 400);
    assert.equal((await post({ items: [itemId] })).status, 400);
    assert.equal(log.some(entry => entry.sql.includes('INSERT INTO item_variations')), false);
});

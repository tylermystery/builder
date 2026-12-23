import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createItemMaturityHandler } from '../netlify/functions/item-maturity.js';
import { isDraftMaturity } from '../utils/itemMaturity.mjs';

const catalogId = 'recCatalog1111111';
const storeId = 'recStore111111111';
const planId = 'recPlan1111111111';
const otherPlanId = 'recPlan2222222222';
const publisher = 'recPublisher11111';
const owner = 'recOwner111111111';
const customId = 'manual-add-123456';

function fixture() {
    const values = new Map();
    const plans = new Map([[planId, owner], [otherPlanId, publisher]]);
    const request = createItemMaturityHandler({
        getUserId: request => request.headers.get('authorization'),
        getPool: () => ({
            query: async (sql, [id, maturity, ownerPlan]) => {
                if (sql.includes('FROM public_items')) {
                    const lookup = publicId => {
                        if (publicId === 1) return { id: publicId, store_id: storeId, catalog_item_id: catalogId, catalog_status: 'none' };
                        if (publicId === 2 || publicId === 4) return { id: publicId, store_id: storeId, catalog_item_id: null, catalog_status: publicId === 2 ? 'published' : 'pending' };
                        return null;
                    };
                    return { rows: (Array.isArray(id) ? id : [id]).map(lookup).filter(Boolean) };
                }
                if (Array.isArray(id)) return { rows: id.filter(itemId => values.has(itemId)).map(itemId => ({ item_id: itemId, ...values.get(itemId) })) };
                const current = values.get(id);
                if (sql.startsWith('SELECT')) return { rows: current ? [current] : [] };
                assert.match(sql, /ON CONFLICT \(item_id\)/);
                if (current && current.owner_plan_id !== ownerPlan) return { rows: [] };
                const row = { maturity, owner_plan_id: ownerPlan };
                values.set(id, row);
                return { rows: [row] };
            }
        }),
        load: async path => {
            if (path === `Stores/${storeId}`) return { fields: { PublishPermission: [publisher] } };
            if (path.endsWith(`/${catalogId}`)) return { fields: { Stores: [storeId] } };
            const creator = plans.get(path.split('/').at(-1));
            return creator ? { fields: {
                Collaborators: [owner, publisher],
                'Items with Variations': JSON.stringify({ planActivity: { createdBy: creator }, aiRecords: { [customId]: {} } }),
            } } : null;
        }
    });
    return async (id, { user, maturity, plan } = {}) => {
        const writing = maturity !== undefined;
        const params = new URLSearchParams(Array.isArray(id) ? id.map(itemId => ['itemIds', itemId]) : { itemId: id });
        const response = await request(new Request(`https://example.test/api/item-maturity?${params}`, {
            method: writing ? 'PUT' : 'GET',
            headers: user ? { Authorization: user } : {},
            body: writing ? JSON.stringify({ maturity, planId: plan }) : undefined
        }));
        return { status: response.status, ...await response.json() };
    };
}

test('draft rules stop at 80% and shared maturity overrides the refinement score', () => {
    assert.equal(isDraftMaturity(79, 100), true);
    assert.equal(isDraftMaturity(80, 0), false);
    assert.equal(isDraftMaturity(0, 100), true);
    assert.equal(isDraftMaturity(null, 79), true);
    assert.equal(isDraftMaturity(null, 80), false);
});

test('batch maturity resolves aliases and omits suggestions the viewer cannot access', async () => {
    const request = fixture();
    await request(catalogId, { user: publisher, maturity: 80 });
    await request('public-4', { user: publisher, maturity: 79 });
    const ids = [catalogId, 'public-1', 'public-4', customId, 'public-3'];
    assert.deepEqual(await request(ids), { status: 200, maturities: { [catalogId]: 80, 'public-1': 80, [customId]: null } });
    assert.deepEqual((await request(ids, { user: publisher })).maturities, { [catalogId]: 80, 'public-1': 80, 'public-4': 79, [customId]: null });
    assert.equal((await request(Array(31).fill(catalogId))).status, 400);
});

test('catalog maturity is shared with its public alias, including an explicit zero', async () => {
    const request = fixture();
    assert.deepEqual(await request(catalogId), { status: 200, maturity: null });
    assert.deepEqual(await request('public-1', { user: publisher, maturity: 83 }), { status: 200, maturity: 83 });
    assert.deepEqual(await request(catalogId), { status: 200, maturity: 83 });
    assert.deepEqual(await request(catalogId, { user: publisher, maturity: 0 }), { status: 200, maturity: 0 });
    assert.deepEqual(await request('public-1'), { status: 200, maturity: 0 });
    assert.deepEqual(await request('public-2', { user: publisher, maturity: 49 }), { status: 200, maturity: 49 });
    assert.deepEqual(await request(catalogId), { status: 200, maturity: 0 });
});

test('shared catalog edits require the item’s store publisher and a valid percentage', async () => {
    const request = fixture();
    assert.equal((await request(catalogId, { maturity: 60 })).status, 401);
    assert.equal((await request('public-2', { user: owner, maturity: 60 })).status, 403);
    assert.equal((await request(catalogId, { user: owner, maturity: 60 })).status, 403);
    assert.equal((await request('public-3', { user: publisher, maturity: 60 })).status, 404);
    for (const maturity of [-1, 101, 20.5, '60', null]) {
        assert.equal((await request(catalogId, { user: publisher, maturity })).status, 400);
    }
    assert.deepEqual(await request(catalogId), { status: 200, maturity: null });
});

test('maturity does not reveal private suggestions to non-publishers', async () => {
    const request = fixture();
    assert.deepEqual(await request('public-4', { user: publisher, maturity: 31 }), { status: 200, maturity: 31 });
    assert.deepEqual(await request('public-4', { user: publisher }), { status: 200, maturity: 31 });
    assert.equal((await request('public-4')).status, 404);
    assert.equal((await request('public-4', { user: owner, maturity: 50 })).status, 404);
});

test('custom maturity is shared by item ID and remains editable by its original plan owner', async () => {
    const request = fixture();
    assert.equal((await request(customId, { user: publisher, plan: planId, maturity: 63 })).status, 403);
    assert.equal((await request('manual-add-999', { user: owner, plan: planId, maturity: 63 })).status, 403);
    assert.deepEqual(await request(customId, { user: owner, plan: planId, maturity: 63 }), { status: 200, maturity: 63 });
    assert.equal((await request(customId, { user: publisher, plan: otherPlanId, maturity: 80 })).status, 403);
    assert.deepEqual(await request(customId, { user: owner, plan: otherPlanId, maturity: 64 }), { status: 200, maturity: 64 });
    assert.deepEqual(await request(customId), { status: 200, maturity: 64 });
});

test('maturity and AI accuracy resolve to one value: shared first, then AI estimate, then refinements', async () => {
    const { getAiAccuracy, resolveItemMaturity, confidenceTier } = await import('../utils/itemMaturity.mjs');
    assert.equal(getAiAccuracy({ id: 'manual-add-1' }), 50);
    assert.equal(getAiAccuracy({ id: 'manual-add-1', _researchData: { confidence: 0.83 } }), 83);
    assert.equal(getAiAccuracy({ id: 'ai-child-1', _aiConfidence: 0.7 }), 70);
    assert.equal(getAiAccuracy({ id: 'ai-child-1' }), null);
    assert.equal(getAiAccuracy({ id: 'solution-1', isSolution: true, solutionData: { confidence: 'high' } }), 85);
    assert.equal(getAiAccuracy({ id: 'recCatalog1111111', fields: { _aiConfidence: 0.9 } }), null);
    assert.equal(resolveItemMaturity(40, 83, 10), 40);
    assert.equal(resolveItemMaturity(null, 83, 10), 83);
    assert.equal(resolveItemMaturity(null, null, 10), 10);
    assert.deepEqual([null, 49, 50, 74, 75, 94, 95].map(confidenceTier), ['pencil', 'pencil', 'pen', 'pen', 'typed', 'typed', 'premium']);
});

test('catalog items count as finished until someone sets a value; ideas keep their estimate', async () => {
    const { getDefaultMaturity, isInStoreCatalog, maturityItemId } = await import('../utils/itemMaturity.mjs');
    assert.equal(getDefaultMaturity({ id: catalogId }), 100);
    assert.equal(getDefaultMaturity({ id: 'plan-instance-1', planSourceId: catalogId }), 100);
    assert.equal(getDefaultMaturity({ id: 'public-2', catalogStatus: 'published' }), 100);
    assert.equal(getDefaultMaturity({ id: 'manual-add-1', isManual: true }), 50);
    assert.equal(getDefaultMaturity({ id: 'public-3', catalogStatus: 'recommended' }), null);
    // Joining the catalog ends the draft stage, whatever the AI estimated before.
    const graduated = { id: 'ai-child-1', _aiConfidence: 0.4, catalogStatus: 'published', publicItemId: 12 };
    assert.equal(getDefaultMaturity(graduated), 100);
    assert.equal(maturityItemId(graduated), 'public-12');
    assert.equal(maturityItemId({ id: 'ai-child-1' }), 'ai-child-1');
    assert.equal(isInStoreCatalog({ id: 'recShort' }), false);
});

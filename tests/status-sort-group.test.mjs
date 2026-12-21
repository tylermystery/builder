import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window ??= globalThis;
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

test('items are grouped available → coming up → not available, keeping order within groups', async () => {
    const { state } = await import('../state.js');
    const { orderByStatusGroup } = await import('../utils/storeStatusState.js');
    state.ui.activeShopId = 'recShop';
    state.stores.all = [{ id: 'recShop', fields: { 'Store Details json': JSON.stringify({ catalog: { availabilityStatuses: [{ name: 'Members Only', available: true }] } }) } }];
    const rec = (id, Status, extra = {}) => ({ id, fields: { Status, Stores: ['recShop'] }, ...extra });
    const items = [
        rec('a', 'Coming Soon'), rec('b', 'Sold Out'), rec('c', 'Available'), rec('d', 'Returning Soon'),
        rec('e', 'Members Only'), rec('f', 'Unavailable'), rec('g', 'Featured'), { id: 'h', fields: {} },
        rec('i', 'Public Idea', { isPublicIdea: true, catalogStatus: 'recommended' }),
    ];
    state.records.all = items;
    assert.deepEqual(orderByStatusGroup(items).map(r => r.id), ['c', 'e', 'g', 'h', 'i', 'a', 'd', 'b', 'f']);
});

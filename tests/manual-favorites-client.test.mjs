import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { state, getFavoriteRecords, getSavedManualFavorite } from '../state.js';

test('favorites prefer live records and fall back to private snapshots only when liked', () => {
    const manual = { id: 'manual-add-first', fields: { Name: 'Original name', Stores: ['recStore'] } };
    const otherManual = { id: 'manual-presentation-second', fields: { Name: 'Outdoor game', Stores: ['recAnotherStore'] } };
    const catalog = { id: 'recCatalog', fields: { Name: 'Catalog item' } };
    const live = { ...manual, fields: { ...manual.fields, Name: 'Updated name' } };
    const likedIds = new Set([manual.id, catalog.id, otherManual.id]);
    const user = state.session.user;
    try {
        state.session.user = {
            ...user,
            isAuthenticated: true,
            manualFavoriteRecords: new Map([[manual.id, manual], [otherManual.id, otherManual]])
        };
        assert.deepEqual(getFavoriteRecords(likedIds, [catalog]), [catalog, manual, otherManual]);
        assert.deepEqual(getFavoriteRecords(likedIds, [live, catalog]), [live, catalog, otherManual]);
        assert.deepEqual(getFavoriteRecords(likedIds, [catalog], 'recStore'), [catalog, manual]);
        assert.equal(getSavedManualFavorite(manual.id), manual);
        likedIds.delete(manual.id);
        assert.deepEqual(getFavoriteRecords(likedIds, [live, catalog]), [catalog, otherManual]);
        state.session.user.isAuthenticated = false;
        assert.equal(getSavedManualFavorite(otherManual.id), undefined);
        assert.deepEqual(getFavoriteRecords(likedIds, [catalog]), [catalog]);
    } finally {
        state.session.user = user;
    }
});

test('the heart sends a manual snapshot and reload merges manual and catalog likes', async () => {
    const id = 'manual-add-123456';
    const record = { id, fields: { Name: 'Custom stage' } };
    const user = { id: 'owner', isAuthenticated: true, likedItemIds: new Set(['recCatalog']) };
    const appState = { session: { user } };
    const source = readFileSync(new URL('../api.js', import.meta.url), 'utf8');
    const start = source.indexOf('export async function toggleUserLike(');
    const end = source.indexOf('export async function fetchGhostItems(', start);
    const requests = [];
    const { toggleUserLike, loadManualFavorites } = runInNewContext(
        `${source.slice(start, end).replace(/^export /gm, '')}\n({ toggleUserLike, loadManualFavorites })`,
        {
            state: appState,
            getRecordById: recordId => recordId === id ? { ...record, fields: { ...record.fields, _customImages: ['large image data'] } } : undefined,
            log() {},
            localStorage: { getItem: () => 'signed-in' },
            async fetch(url, options) {
                const payload = options.body && JSON.parse(options.body);
                requests.push({ url, payload });
                return { ok: true, json: async () => payload
                    ? { success: true, liked: payload.liked, record }
                    : { records: [record] } };
            }
        }
    );
    assert.equal((await toggleUserLike(id)).liked, true);
    assert.deepEqual(requests[0].payload, { action: 'manual-favorites', itemId: id, liked: true, record });

    await loadManualFavorites();
    assert.deepEqual([...user.likedItemIds], ['recCatalog', id]);
    assert.equal(user.manualFavoriteRecords.get(id), record);

    assert.equal((await toggleUserLike(id)).liked, false);
    assert.deepEqual(requests[2].payload, { action: 'manual-favorites', itemId: id, liked: false });
    assert.equal(user.manualFavoriteRecords.has(id), false);
});

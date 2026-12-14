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

function loadClient(appState, dependencies) {
    const source = readFileSync(new URL('../api.js', import.meta.url), 'utf8');
    const start = source.indexOf('export async function toggleUserLike(');
    const end = source.indexOf('export async function fetchGhostItems(', start);
    return runInNewContext(`${source.slice(start, end).replace(/^export /gm, '')}\n({ toggleUserLike, setUserLike, loadUserFavorites })`, {
        state: appState,
        getRecordById: () => undefined,
        log() {},
        debugLog() {},
        localStorage: { getItem: () => 'signed-in' },
        ...dependencies
    });
}

test('catalog and manual favorites are saved and restored into a fresh user session', async () => {
    const id = 'manual-add-123456';
    const record = { id, fields: { Name: 'Custom stage' } };
    const user = { id: 'owner', isAuthenticated: true, likedItemIds: new Set() };
    const appState = { session: { user } };
    const requests = [];
    const saved = new Set();
    const { toggleUserLike, loadUserFavorites, setUserLike } = loadClient(appState, {
        getRecordById: recordId => recordId === id ? { ...record, fields: { ...record.fields, _customImages: ['large image data'] } } : undefined,
        async fetch(url, options) {
            const payload = options.body && JSON.parse(options.body);
            requests.push({ url, payload });
            if (payload) {
                if (payload.liked) saved.add(payload.itemId);
                else saved.delete(payload.itemId);
                return { ok: true, json: async () => ({ success: true, liked: payload.liked, record }) };
            }
            return { ok: true, json: async () => url.endsWith('get-user-data')
                ? { likedItemIds: [...saved].filter(itemId => itemId.startsWith('rec')) }
                : { records: saved.has(id) ? [record] : [] } };
        }
    });
    assert.equal((await toggleUserLike(id)).liked, true);
    assert.deepEqual(requests[0].payload, { action: 'manual-favorites', itemId: id, liked: true, record });
    assert.equal(user.likedItemIds.has(id), true);
    assert.equal((await setUserLike('recCatalog', true)).liked, true);
    assert.deepEqual(requests[1].payload, { action: 'toggle-like', itemId: 'recCatalog', liked: true });

    const restoredUser = { ...user, likedItemIds: new Set(['recStale']), manualFavoriteRecords: new Map() };
    appState.session.user = restoredUser;
    await loadUserFavorites();
    assert.deepEqual([...restoredUser.likedItemIds].sort(), [id, 'recCatalog']);
    assert.equal(restoredUser.manualFavoriteRecords.get(id), record);

    assert.equal((await toggleUserLike(id)).liked, false);
    assert.deepEqual(requests.at(-1).payload, { action: 'manual-favorites', itemId: id, liked: false });
    assert.equal(restoredUser.manualFavoriteRecords.has(id), false);
    assert.deepEqual([...restoredUser.likedItemIds], ['recCatalog']);
});

test('one failed load does not replace existing favorites or block the other source', async () => {
    const user = { id: 'owner', isAuthenticated: true, likedItemIds: new Set(['recExisting']) };
    const record = { id: 'manual-add-123456', fields: { Name: 'Custom stage' } };
    const entries = [];
    const { loadUserFavorites } = loadClient({ session: { user } }, {
        debugLog: (message, data) => entries.push([message, data]),
        async fetch(url) {
            return url.endsWith('get-user-data')
                ? { ok: false, status: 500, headers: new Map([['x-nf-request-id', 'request-123']]) }
                : { ok: true, json: async () => ({ records: [record] }) };
        }
    });
    await loadUserFavorites();
    assert.deepEqual([...user.likedItemIds], ['recExisting', record.id]);
    const rejection = entries.find(([message]) => message === 'Favorites: Request rejected')[1];
    assert.equal(rejection.status, 500);
    assert.equal(rejection.requestId, 'request-123');
    assert.doesNotMatch(JSON.stringify(entries), /signed-in|owner|Custom stage/);
});

test('late favorite responses cannot modify a different signed-in account', async () => {
    const original = { id: 'owner', isAuthenticated: true, likedItemIds: new Set() };
    const replacement = { id: 'other', isAuthenticated: true, likedItemIds: new Set() };
    const appState = { session: { user: original } };
    const { loadUserFavorites, setUserLike } = loadClient(appState, {
        async fetch(url, options) {
            appState.session.user = replacement;
            return { ok: true, json: async () => options.body
                ? { success: true, liked: true }
                : { likedItemIds: ['recCatalog'], records: [] } };
        }
    });
    await loadUserFavorites();
    assert.equal(replacement.likedItemIds.size, 0);

    appState.session.user = original;
    assert.equal((await setUserLike('recCatalog', true)).success, false);
    assert.equal(replacement.likedItemIds.size, 0);
});

test('an unsuccessful write does not change the heart state', async () => {
    const user = { id: 'owner', isAuthenticated: true, likedItemIds: new Set(['recCatalog']) };
    const { setUserLike } = loadClient({ session: { user } }, {
        async fetch() { return { ok: false, status: 500 }; }
    });
    await assert.rejects(setUserLike('recCatalog', false), /Could not save your favorite/);
    assert.deepEqual([...user.likedItemIds], ['recCatalog']);
});

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { getTableName } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { catalogAccess } from '../netlify/functions/utils/published-catalog.mjs';

const liveOrigin = 'https://whatthefun.wtf';
const releaseOrigin = 'https://release-example--whatthefunfinder.netlify.app';
const previewOrigin = 'https://deploy-preview-10--whatthefunfinder.netlify.app';
const storeId = 'recStoreExample';
const endpoint = new URL('../netlify/functions/public-catalog.ts', import.meta.url);
const dialect = new PgDialect();
const queries = [];
const fixtures = {};
const fixtureKey = Symbol.for('test.shared-store-catalog.db');
globalThis[fixtureKey] = {
    select: () => ({ from: table => ({ where: condition => {
        const name = getTableName(table);
        queries.push({ name, ...dialect.sqlToQuery(condition) });
        return fixtures[name] ?? [];
    } }) }),
};
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL === endpoint.href && specifier === '../../db/index.js') {
        return { url: 'data:text/javascript,export const db = globalThis[Symbol.for("test.shared-store-catalog.db")];', shortCircuit: true };
    }
    if (context.parentURL === endpoint.href && specifier === './utils/shared-catalog.js') {
        // The shared catalog record syncs through Blobs; it has its own tests.
        return { url: 'data:text/javascript,export const syncSharedStore = async () => {}; export const syncAllSharedStores = async () => {}; export const markSharedRecordRemoved = async () => {}; export const readSharedItemEdits = async () => [];', shortCircuit: true };
    }
    if (context.parentURL === endpoint.href && specifier === '../../db/schema.js') {
        return nextResolve('../../db/schema.ts', context);
    }
    return nextResolve(specifier, context);
} });
const { default: handler } = await import(endpoint.href);
hooks.deregister();

const request = (origin, path = `?storeId=${storeId}`, init) => new Request(`${origin}/api/public-catalog${path}`, init);
const listing = {
    id: 12, storeId, catalogStatus: 'published', hidden: false, catalogItemId: null,
    name: 'Kayak rental', currentVariationId: 23, originSessionId: 'private-plan-reference',
    data: { fields: { Options: 'Double kayak', CollaboratorIDs: ['not-public'] } },
};

test('releases and previews read the same live listings, including removal, without forwarding identity', async context => {
    fixtures.public_items = [
        listing,
        { ...listing, id: 13, catalogStatus: 'recommended' },
        { ...listing, id: 14, catalogStatus: 'pending' },
        { ...listing, id: 15, hidden: true },
        { ...listing, id: 16, storeId: 'a-different-store' },
        { ...listing, id: 17, catalogItemId: 'recCurated' },
    ];
    fixtures.item_variations = [
        { id: 23, publicItemId: 12, status: 'approved', hidden: false, name: 'Sunset rental', reviewNote: 'not-public' },
        { id: 24, publicItemId: 12, status: 'pending', hidden: false },
    ];
    context.mock.method(globalThis, 'fetch', async (url, init) => {
        assert.equal(url.origin, liveOrigin);
        assert.equal(url.searchParams.get('storeId'), storeId);
        assert.equal(url.searchParams.get('view'), 'published');
        assert.equal(new Headers(init.headers).has('authorization'), false);
        assert.equal(new Headers(init.headers).has('cookie'), false);
        assert.equal(init.redirect, 'error');
        return handler(new Request(url));
    });

    for (const origin of [liveOrigin, releaseOrigin, previewOrigin]) {
        const response = await handler(request(origin, `?storeId=${storeId}&view=published`, {
            headers: { authorization: 'Bearer fixture', cookie: 'fixture=test' },
        }));
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const payload = await response.json();
        assert.equal(payload.viewerIsPublisher, false);
        assert.deepEqual(payload.items.map(item => item.id), [12]);
        assert.equal(payload.items[0].currentVariationId, 23);
        assert.deepEqual(payload.items[0].variations.map(version => version.name), ['Sunset rental']);
        assert.deepEqual(payload.items[0].data.fields, { Options: 'Double kayak' });
        assert.doesNotMatch(JSON.stringify(payload), /private-plan-reference|not-public/);
    }
    assert.ok(queries.some(query => query.name === 'public_items' && query.params.includes(storeId) && query.params.includes('published')));
    fixtures.public_items = [{ ...listing, catalogStatus: 'recommended' }];
    const response = await handler(request(releaseOrigin));
    assert.deepEqual((await response.json()).items, []);
});

test('non-live URLs cannot mutate the catalog even when given forwarded-host headers', async () => {
    for (const [path, method] of [['publish', 'POST'], ['unpublish', 'POST'], ['current-variation', 'POST'], ['items', 'DELETE']]) {
        const response = await handler(request(previewOrigin, `/${path}`, {
            method, headers: { 'x-forwarded-host': new URL(liveOrigin).host },
        }));
        assert.equal(response.status, 403);
    }
    assert.equal((await handler(request(liveOrigin, '/publish', { method: 'POST' }))).status, 401);
    assert.equal(catalogAccess(new URL('http://localhost:8889/'), 'true'), 'local');
    assert.equal(catalogAccess(new URL('http://localhost:8889/')), 'read-only');
    assert.equal(catalogAccess(new URL(previewOrigin), 'true'), 'read-only');
});

test('a shared catalog outage does not fall back to an old release database', async context => {
    context.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'unavailable' }, { status: 503 }));
    const readCount = queries.length;
    const response = await handler(request(releaseOrigin));
    assert.equal(response.status, 503);
    assert.equal(queries.length, readCount);
});

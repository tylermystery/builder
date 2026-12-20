import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createStoreSettingsHandler } from '../netlify/functions/store-settings.mjs';
import { buildPatch, valuesFromFields } from '../utils/storeSettingsFields.mjs';

const SECRET = 'test-only-secret';
const storeId = 'recStore111111111';
const publisher = 'recPublisher11111';
const token = (userId = publisher) => `Bearer ${jwt.sign({ userId, email: 'p@example.test', name: 'Pat' }, SECRET)}`;

function setup(t, { fields: initial = {}, missingColumns = [] } = {}) {
    const previous = { ...process.env };
    const realFetch = globalThis.fetch;
    Object.assign(process.env, { JWT_SECRET: SECRET, NETLIFY_DEV: 'true', AIRTABLE_PAT: 'x', BASE_ID: 'base', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's', CLOUDINARY_CLOUD_NAME: 'c' });
    const store = {
        id: storeId,
        fields: {
            Name: 'Hum Bum Glass', PublishPermission: [publisher], Items: ['recGroup111111111', 'recThing111111111'],
            'Store Details json': JSON.stringify({ businessInfo: { companyName: 'Hum Bum', taxId: 'keep-me' }, extra: { keep: true } }),
            ...initial,
        },
    };
    const patches = [];
    const uploads = [];
    globalThis.fetch = async (url, init = {}) => {
        const u = new URL(String(url));
        if (u.hostname === 'api.cloudinary.com') { uploads.push(init.body); return Response.json({ secure_url: 'https://img.example/logo.png' }); }
        if (u.pathname.endsWith(`/Stores/${storeId}`)) {
            if (init.method === 'PATCH') {
                const { fields } = JSON.parse(init.body);
                const missing = Object.keys(fields).find(column => missingColumns.includes(column));
                if (missing) return Response.json({ error: { type: 'UNKNOWN_FIELD_NAME', message: `Unknown field name: "${missing}"` } }, { status: 422 });
                patches.push(fields);
                for (const [k, v] of Object.entries(fields)) { if (v === null) delete store.fields[k]; else store.fields[k] = v; }
                return Response.json(store);
            }
            return Response.json(store);
        }
        if (u.pathname.endsWith('/Stores')) {
            const formula = u.searchParams.get('filterByFormula') || '';
            return Response.json({ records: formula.includes("'taken'") ? [{ id: 'recOther111111111', fields: { Name: 'Taken' } }] : [] });
        }
        if (u.pathname.endsWith('/tblUA4uuS8IYlhKpD')) {
            return Response.json({ records: [
                { id: 'recGroup111111111', fields: { Name: 'Activities', 'Item Type': 'Grouping' } },
                { id: 'recThing111111111', fields: { Name: 'Kayak', 'Item Type': 'Event' } },
            ] });
        }
        return new Response('{}', { status: 404 });
    };
    const history = [];
    const pool = {
        query: async (sql, params = []) => {
            if (sql.includes('INSERT INTO store_detail_changes')) {
                for (let i = 0; i < params.length; i += 6) history.unshift({ id: history.length + 1, store_id: params[i], field_key: params[i + 1], previous_value: JSON.parse(params[i + 2]), new_value: JSON.parse(params[i + 3]), changed_by_name: params[i + 5], created_at: new Date().toISOString() });
                return { rows: [] };
            }
            if (sql.includes('FROM store_detail_changes')) return { rows: history.filter(row => row.store_id === params[0]) };
            return { rows: [] };
        },
    };
    t.after(() => { globalThis.fetch = realFetch; process.env = previous; });
    return { store, patches, uploads, history, handler: createStoreSettingsHandler({ getPool: () => pool }) };
}

const call = (handler, method, body, auth = token(), origin = 'http://localhost:8889') => handler(new Request(
    method === 'GET' ? `${origin}/api/store-settings?storeId=${body}` : `${origin}/api/store-settings`,
    { method, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body) },
));

test('only the store’s publishers can read or change its details', async t => {
    const { handler, patches } = setup(t);
    assert.equal((await call(handler, 'GET', storeId, null)).status, 401);
    assert.equal((await call(handler, 'GET', storeId, token('recSomeoneElse111'))).status, 403);
    assert.equal((await call(handler, 'PATCH', { storeId, changes: { Description: 'x' } }, token('recSomeoneElse111'))).status, 403);
    assert.equal(patches.length, 0);

    const response = await call(handler, 'GET', storeId);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.values.Name, 'Hum Bum Glass');
    assert.equal(data.values['businessInfo.companyName'], 'Hum Bum');
    assert.deepEqual(data.groupings, [{ id: 'recGroup111111111', name: 'Activities' }]);
    assert.equal(data.canEdit, true);
});

test('access columns cannot be edited and invalid values are rejected', async t => {
    const { handler, patches } = setup(t);
    const blocked = await call(handler, 'PATCH', { storeId, changes: { PublishPermission: [publisher, 'recEvil1111111111'], OwnerDashboardID: 'x' } });
    assert.equal(blocked.status, 400);
    const invalid = await (await call(handler, 'PATCH', { storeId, changes: { Name: '  ', ContactEmail: 'nope', EnabledFilters: ['Bogus'] } })).json();
    assert.deepEqual(Object.keys(invalid.errors).sort(), ['ContactEmail', 'EnabledFilters', 'Name']);
    assert.equal(patches.length, 0);
});

test('saving merges JSON settings, keeps unknown keys, and records history', async t => {
    const { handler, patches, history, store } = setup(t);
    const response = await call(handler, 'PATCH', {
        storeId,
        changes: { Description: 'New description', 'businessInfo.contact.phone': '555-0100', 'App_Pay_JSON.venmo': '@hum', LogoKeepBackground: true },
        baseline: { Description: '', 'businessInfo.contact.phone': '', 'App_Pay_JSON.venmo': '', LogoKeepBackground: false },
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(patches.length, 1);
    const details = JSON.parse(store.fields['Store Details json']);
    assert.equal(details.businessInfo.contact.phone, '555-0100');
    assert.equal(details.businessInfo.taxId, 'keep-me');
    assert.deepEqual(details.extra, { keep: true });
    assert.equal(JSON.parse(store.fields.App_Pay_JSON).venmo, '@hum');
    assert.equal(data.values.Description, 'New description');
    assert.equal(history.length, 4);
    assert.deepEqual(history.find(row => row.field_key === 'Description'), { ...history.find(row => row.field_key === 'Description'), previous_value: '', new_value: 'New description', changed_by_name: 'Pat' });
    assert.equal(data.history.length, 4);
});

test('a setting changed elsewhere since the form loaded is reported, not overwritten', async t => {
    const { handler, patches } = setup(t, { fields: { Description: 'Changed in Airtable' } });
    const response = await call(handler, 'PATCH', { storeId, changes: { Description: 'Mine' }, baseline: { Description: 'Original' } });
    assert.equal(response.status, 409);
    const data = await response.json();
    assert.deepEqual(data.conflicts.map(c => c.key), ['Description']);
    assert.equal(data.values.Description, 'Changed in Airtable');
    assert.equal(patches.length, 0);
});

test('a column missing from Airtable is skipped and the rest still saves', async t => {
    const { handler, store } = setup(t, { missingColumns: ['ContactEmail'] });
    const data = await (await call(handler, 'PATCH', { storeId, changes: { ContactEmail: 'orders@example.test', Description: 'Saved anyway' } })).json();
    assert.deepEqual(data.saved, ['Description']);
    assert.deepEqual(data.skipped.map(s => s.column), ['ContactEmail']);
    assert.equal(store.fields.Description, 'Saved anyway');
});

test('renaming to another shop’s name is refused', async t => {
    const { handler, patches } = setup(t);
    assert.equal((await call(handler, 'PATCH', { storeId, changes: { Name: 'Taken' } })).status, 409);
    assert.equal(patches.length, 0);
});

test('previews are read-only', async t => {
    const { handler, patches } = setup(t);
    const preview = 'https://deploy-preview-1--whatthefunfinder.netlify.app';
    const data = await (await call(handler, 'GET', storeId, token(), preview)).json();
    assert.equal(data.canEdit, false);
    assert.equal((await call(handler, 'PATCH', { storeId, changes: { Description: 'x' } }, token(), preview)).status, 403);
    assert.equal(patches.length, 0);
});

test('uploading a logo stores it under a new tag and points LogoTag at it', async t => {
    const { handler, store, uploads, history } = setup(t, { fields: { LogoTag: 'old-logo' } });
    assert.equal((await call(handler, 'POST', { action: 'upload-logo', storeId, imageData: 'data:image/svg+xml;base64,AAAA' })).status, 400);
    const data = await (await call(handler, 'POST', { action: 'upload-logo', storeId, imageData: 'data:image/png;base64,iVBORw0KGgo=' })).json();
    assert.equal(uploads.length, 1);
    assert.match(store.fields.LogoTag, /^store-logo-recStore111111111-\d+$/);
    assert.equal(data.logoUrl, 'https://img.example/logo.png');
    assert.deepEqual([history[0].field_key, history[0].previous_value], ['LogoTag', 'old-logo']);
});

test('clearing every key of a JSON column empties it, and unreadable JSON is left alone', () => {
    assert.deepEqual(buildPatch({ 'App_Pay_JSON.venmo': '' }, { App_Pay_JSON: '{"venmo":"@a"}' }), { App_Pay_JSON: null });
    assert.throws(() => buildPatch({ 'App_Pay_JSON.venmo': '@b' }, { App_Pay_JSON: '{broken' }), /not valid JSON/);
    assert.equal(valuesFromFields({ LogoKeepBackground: true }).LogoKeepBackground, true);
});

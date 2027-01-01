import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { catalogBackup, ITEM_FIELDS } from '../netlify/functions/utils/catalog-backup.mjs';
import { createCatalogBackupHandler } from '../netlify/functions/catalog-backup.mjs';
import { backupReport, LATE_HOURS } from '../utils/backupReport.mjs';

const item = (n, more = {}) => ({ id: `recItem${n}`, fields: { Name: `Item ${n}`, 'Liked By Users': ['recPrivate'], ...more } });
const shop = { id: 'recStore111111111', fields: { Name: 'Shop', OwnerDashboardID: 'key', ContactEmail: 'x', PublishPermission: ['recMe'] } };

function setup(items = [item(1), item(2), item(3)], stores = [shop]) {
    const blobs = new Map();
    const source = { items, stores };
    const store = { get: async key => structuredClone(blobs.get(key) ?? null), setJSON: async (key, value) => { blobs.set(key, structuredClone(value)); } };
    const backup = catalogBackup({ store: () => store, load: async table => (table === 'Stores' ? source.stores : source.items), now: () => 1000 });
    const handler = createCatalogBackupHandler({
        backup, authenticate: request => (request.headers.get('authorization') ? { userId: request.headers.get('authorization') } : null),
        loadStore: async (_, user) => { if (user.userId !== 'recMe') throw Object.assign(new Error('Not a publisher'), { status: 403 }); }
    });
    const ask = (method = 'GET', query = '', who) => handler(new Request(`https://site.test/api/catalog-backup${query}`, { method, ...(method === 'POST' && { body: JSON.stringify({ storeId: shop.id }) }), headers: who ? { authorization: who } : {} }));
    return { blobs, source, backup, ask };
}

test('a backup is served to everyone, without anything private', async () => {
    const { backup, blobs, ask } = setup();
    assert.equal((await ask()).status, 404);
    assert.deepEqual(await backup.save(), { timestamp: 1000, itemCount: 3, storeCount: 1 });
    const data = await (await ask()).json();
    assert.equal(data.items.length, 3);
    assert.equal(data.backupTimestamp, 1000);
    assert.doesNotMatch(JSON.stringify([...blobs.values()]), /recPrivate|OwnerDashboardID|ContactEmail/);
    assert.deepEqual((await (await ask('GET', '?summary=1')).json()).backup, { timestamp: 1000, itemCount: 3, storeCount: 1 });
});

test('an empty or suspiciously short read never replaces a good backup', async () => {
    const { backup, source, blobs, ask } = setup();
    await backup.save();
    source.items = [item(1)];
    await assert.rejects(backup.save(), /last backup was kept/);
    source.items = [];
    await assert.rejects(backup.save({ force: true }), /empty/);
    assert.equal(blobs.get('catalog').items.length, 3);
    source.items = [item(1)];
    assert.equal((await ask('POST', '', 'recMe')).status, 200, 'a publisher can save it anyway');
    assert.equal(blobs.get('catalog').items.length, 1);
});

test('only publishers can start a backup, and storage trouble is not a crash', async () => {
    const { ask, blobs, backup } = setup();
    assert.equal((await ask('POST')).status, 401);
    assert.equal((await ask('POST', '', 'recStranger')).status, 403);
    assert.equal(blobs.size, 0);
    backup.read = async () => { throw new Error('down'); };
    const log = console.error; console.error = () => {};
    try { assert.equal((await ask()).status, 503); } finally { console.error = log; }
});

test('it holds every field the catalog loads, except file links that expire', () => {
    const list = /const fieldsToFetch = \[([\s\S]*?)\];/.exec(fs.readFileSync('api.js', 'utf8'))[1].match(/'([^']+)'/g).map(name => name.slice(1, -1));
    assert.deepEqual([...ITEM_FIELDS].sort(), list.filter(name => name !== 'Curated Images').sort());
});

test('the older function format never asks for strong consistency', () => {
    for (const name of fs.readdirSync('netlify/functions').filter(file => /\.(js|mjs|ts|cts)$/.test(file))) {
        const code = fs.readFileSync(`netlify/functions/${name}`, 'utf8');
        if (/exports\.handler/.test(code)) assert.doesNotMatch(code, /consistency:\s*'strong'/, name);
    }
});

test('the dashboard says how old the backup is, and when it is late', () => {
    const now = 1e12, ago = hours => backupReport({ timestamp: now - hours * 36e5, itemCount: 302, storeCount: 1 }, now);
    assert.deepEqual(ago(2), { text: 'Last backed up 2 hours ago: 302 items and 1 store.', warning: false });
    assert.equal(ago(LATE_HOURS).warning, true);
    assert.match(ago(72).text, /3 days ago.*late/);
    assert.equal(backupReport(null).warning, true);
});

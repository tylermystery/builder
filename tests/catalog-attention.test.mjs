import test from 'node:test';
import assert from 'node:assert/strict';
import { createCatalogAttentionHandler, hasPrice } from '../netlify/functions/catalog-attention.mjs';

const id = name => `rec${name.padEnd(14, '0')}`;
const storeId = id('Store');
const item = (name, fields = {}) => ({ id: id(name), fields: { Name: name, Status: 'Available', 'Item Type': 'Bookable Item', Stores: [storeId], Price: '10', 'Media Tags': 'seen', ...fields } });

function memoryStore(initial = null) {
    let value = initial, etag = 1, conflicts = 0;
    return {
        get: async () => value,
        getWithMetadata: async () => (value ? { data: value, etag: String(etag) } : null),
        setJSON: async (key, next, { onlyIfMatch, onlyIfNew }) => {
            if (conflicts-- > 0) { etag += 1; return { modified: false }; }
            if (value ? onlyIfMatch !== String(etag) : !onlyIfNew) return { modified: false };
            value = next; etag += 1;
            return { modified: true };
        },
        clash: times => { conflicts = times; },
        read: () => value
    };
}

function setup({ records, rows = [], links = [], access = 'live', saved = null, choices = {}, look = async tags => tags === 'seen' } = {}) {
    const marks = memoryStore(saved);
    const handler = createCatalogAttentionHandler({
        marks: () => marks, access: () => access, look, readRecords: async () => records, rowsFor: async () => rows,
        directory: async () => ({ statuses: {}, links }), readChoices: async () => choices, now: () => new Date('2027-01-01T20:00:00Z'),
        authenticate: request => (request.headers.get('authorization') ? { userId: request.headers.get('authorization') } : null),
        loadStore: async (wanted, user) => {
            if (wanted !== storeId || user.userId !== 'publisher') throw Object.assign(new Error('Only publishers'), { status: 403 });
            return { id: storeId, fields: { 'Store Details json': '{"catalog":{"availabilityStatuses":[{"name":"On Request","available":true,"hidden":false}]}}' } };
        }
    });
    const call = (body, who = 'publisher') => handler(new Request(`https://x.test/api/catalog-attention?storeId=${storeId}`, {
        ...(body && { method: 'POST', body: JSON.stringify({ storeId, ...body }) }), headers: who ? { authorization: who } : {} }));
    return { marks, call, problems: async () => Object.fromEntries((await (await call()).json()).items.map(entry => [entry.name, entry.problems])) };
}

test('a price can be on the item or on an option, and free counts', () => {
    for (const fields of [{ Price: '$5' }, { Price: 0 }, { Price: 'Free' }, { Options: 'Bus, price: 32\nRide' }, { Options: '[Size]\nBig [price: +10]' }, { Options: 'Alcatraz, price: $0' }]) assert.ok(hasPrice(fields), JSON.stringify(fields));
    for (const fields of [{}, { Price: ' ' }, { Options: 'Archery Tag\nTarget Course' }, { Options: 'Best price: ask us' }]) assert.ok(!hasPrice(fields), JSON.stringify(fields));
});

test('only what shoppers can see is listed, with what it is missing', async () => {
    const { problems } = setup({
        records: [
            item('Good'), item('Bare', { Price: undefined, 'Media Tags': '' }), item('Untagged match', { 'Media Tags': 'nothing' }),
            item('Attached', { 'Media Tags': '', 'Curated Images': [{}] }), item('Old tickets', { Date: '2026-07-19' }), item('On request', { Status: 'On Request', Price: '' }),
            item('Weekly', { 'Item Type': 'Event', Price: undefined }), item('Next', { 'Item Type': 'Event', Price: undefined, Date: '2027-03-13' }), item('Shop link', { Price: undefined }),
            ...[{ Status: 'Coming Soon' }, { Status: undefined }, { 'Item Type': 'Project' }, { 'Item Type': 'Grouping' }, { Stores: [id('Other')] }].map((fields, n) => item(`Hidden ${n}`, { ...fields, Price: undefined }))
        ],
        links: [{ itemKey: id('Shop link'), storeId: id('Other') }]
    });
    assert.deepEqual(await problems(), { Bare: ['price', 'photo'], 'Old tickets': ['past'], 'On request': ['price'], 'Untagged match': ['photo'], Weekly: ['date'] });
});

test('edits made on the site count, and so do published ideas and arranged photos', async () => {
    const { problems } = setup({
        records: [item('Edited', { Price: undefined, 'Media Tags': '' }), item('Sold', { Price: '' }), item('Arranged', { 'Media Tags': '' })],
        rows: [
            { id: 1, catalog_item_id: id('Edited'), version_name: 'Renamed', version_price: '25', version_data: { photos: ['https://x.test/a.jpg'] } },
            { id: 2, catalog_item_id: id('Sold'), version_data: { details: { Status: 'Sold Out' } } },
            { id: 3, catalog_item_id: null, name: 'Idea', price: null, image_url: 'https://x.test/b.jpg', data: { fields: { Status: 'Public Idea' } } }
        ],
        choices: { [id('Arranged')]: { order: ['a'], hidden: [] } }
    });
    assert.deepEqual(await problems(), { Idea: ['price'] });
});

test('finished events are apart, and a photo that can’t be checked isn’t called missing', async () => {
    const { call } = setup({ look: async () => { throw new Error('busy'); }, records: [item('Party', { 'Item Type': 'Event', Date: '2026-07-19', Price: undefined, LinkedSession: [id('Plan')] }), item('Good')] });
    const data = await (await call()).json();
    assert.deepEqual(data.items, []);
    assert.deepEqual([data.finished.map(event => [event.name, event.planId]), data.checked, data.unchecked], [[['Party', id('Plan')]], 1, 1]);
});

test('a mark is kept per problem, survives others saving, and can be taken back', async () => {
    const other = { [id('Else')]: { photo: { by: 'someone' } } };
    const { call, marks } = setup({ records: [item('Bare', { Price: undefined, 'Media Tags': '' })], saved: other });
    marks.clash(2);
    assert.equal((await call({ itemId: id('Bare'), problem: 'price', fine: true })).status, 200);
    const [{ problems, fine }] = (await (await call()).json()).items;
    assert.deepEqual([problems, fine], [['price', 'photo'], ['price']]);
    assert.equal((await call({ itemId: id('Bare'), problem: 'price', fine: false })).status, 200);
    assert.deepEqual(marks.read(), other);
});

test('only the store’s publishers see or mark its items, and only on the live site', async () => {
    const records = [item('Mine'), item('Theirs', { Stores: [id('Other')] })];
    const { call, marks } = setup({ records });
    const good = { itemId: id('Mine'), problem: 'price', fine: true };
    assert.deepEqual([(await call(null, '')).status, (await call(null, 'stranger')).status], [401, 403]);
    assert.deepEqual([(await call(good, '')).status, (await call(good, 'stranger')).status], [401, 403]);
    for (const bad of [{ problem: '__proto__' }, { fine: 'yes' }, { itemId: 'x' }]) assert.equal((await call({ ...good, ...bad })).status, 400);
    assert.equal((await call({ ...good, itemId: id('Theirs') })).status, 403);
    assert.equal(marks.read(), null);
    const preview = setup({ records, access: 'read-only' });
    assert.equal((await preview.call(good)).status, 403);
    assert.equal((await (await preview.call()).json()).canEdit, false);
});

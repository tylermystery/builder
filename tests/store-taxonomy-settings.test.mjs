import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createStoreSettingsHandler } from '../netlify/functions/store-settings.mjs';
import { FIELD_BY_KEY, buildPatch, readValue, validateValue } from '../utils/storeSettingsFields.mjs';
import { getStoreCategoryNames, getStoreTaxonomy, getStoreTaxonomySettings, storeSearchPlaceholderFor } from '../utils/storeTaxonomy.mjs';

const SECRET = 'test-only-secret';
const storeId = 'recStore111111111';
const publisher = 'recPublisher11111';
const pillars = FIELD_BY_KEY.get('catalog.pillars');

test('pillars read the older linked column until names are saved, and stay cleared once emptied', () => {
    const fields = { Pillars: ['recGroup111111111', 'Venues'] };
    const context = { groupingNames: new Map([['recGroup111111111', 'Activities']]) };
    assert.deepEqual(readValue(pillars, fields, context), ['Activities', 'Venues']);

    const { value } = validateValue(pillars, ['Activities', ' Night  Tours ', 'activities']);
    assert.deepEqual(value, ['Activities', 'Night Tours']);
    const saved = { ...fields, ...buildPatch({ 'catalog.pillars': value }, fields) };
    assert.deepEqual(readValue(pillars, saved, context), ['Activities', 'Night Tours']);

    const cleared = { ...saved, ...buildPatch({ 'catalog.pillars': [] }, saved) };
    assert.deepEqual(readValue(pillars, cleared, context), [], 'an emptied list does not fall back to the old column');
    assert.ok(validateValue(pillars, ['x'.repeat(61)]).error);
});

test('names added to Pillars or Categories become categories items can use, tags stay tags', () => {
    const store = { id: storeId, fields: { 'Store Details json': JSON.stringify({ catalog: { pillars: ['Night Tours', 'Outdoor'], categories: ['Workshops'] } }) } };
    const records = [{ id: 'recItem1111111111', fields: { Stores: [storeId], Categories: 'Activities', Subcategories: 'Outdoor' } }];
    assert.deepEqual(getStoreTaxonomySettings(store), { pillars: ['Night Tours', 'Outdoor'], categories: ['Workshops'] });
    const taxonomy = getStoreTaxonomy(store, records);
    assert.deepEqual(taxonomy.categories, ['Activities', 'Workshops', 'Night Tours']);
    assert.deepEqual(taxonomy.tags, ['Outdoor']);
});

test('the dashboard gets legacy pillars as names plus the categories and tags the store uses', async t => {
    const previous = { ...process.env };
    const realFetch = globalThis.fetch;
    Object.assign(process.env, { JWT_SECRET: SECRET, NETLIFY_DEV: 'true', AIRTABLE_PAT: 'x', BASE_ID: 'base' });
    t.after(() => { globalThis.fetch = realFetch; process.env = previous; });
    globalThis.fetch = async url => {
        const u = new URL(String(url));
        if (u.pathname.endsWith(`/Stores/${storeId}`)) return Response.json({ id: storeId, fields: { Name: 'Shop', PublishPermission: [publisher], Pillars: ['recGroup111111111'] } });
        if (u.pathname.endsWith('/tblUA4uuS8IYlhKpD')) {
            if (u.searchParams.get('filterByFormula')?.includes('RECORD_ID()')) return Response.json({ records: [{ id: 'recGroup111111111', fields: { Name: 'Activities', 'Item Type': 'Grouping' } }] });
            return Response.json({ records: [
                { id: 'recA', fields: { Stores: [storeId], Status: 'Available', Categories: 'Food & Drink, Activities', Subcategories: ['Outdoor', 'Kids'] } },
                { id: 'recB', fields: { Stores: ['recOther111111111'], Categories: 'Elsewhere', Subcategories: 'Hidden tag' } },
            ] });
        }
        return new Response('{}', { status: 404 });
    };
    const handler = createStoreSettingsHandler({ getPool: () => ({ query: async sql => sql.includes('item_variations') ? { rows: [
        { data: { fields: { Subcategories: 'Sunset' }, _categorization: { baseCategories: ['Night Tours'], tags: ['Glow'] } }, version_data: null },
        { data: null, version_data: { categories: ['Activities'], tags: ['Kids', 'Waterfront'] } },
    ] } : { rows: [] } }) });
    const response = await handler(new Request(`http://localhost/api/store-settings?storeId=${storeId}`, { headers: { authorization: `Bearer ${jwt.sign({ userId: publisher }, SECRET)}` } }));
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(data.values['catalog.pillars'], ['Activities']);
    // Airtable items plus what Edit Item saved (public items and approved versions).
    assert.deepEqual(data.usedCategories, ['Activities', 'Food & Drink', 'Night Tours']);
    assert.deepEqual(data.usedTags, ['Glow', 'Kids', 'Outdoor', 'Sunset', 'Waterfront']);
});

test('the filter panel and search hint use pillars first, then the store’s categories', () => {
    const linked = { id: 'recGroup111111111', fields: { Name: 'Activities', 'Item Type': 'Grouping' } };
    const legacy = { id: storeId, fields: { Items: ['recGroup111111111'] } };
    assert.deepEqual(getStoreCategoryNames(legacy, [linked]), ['Activities'], 'unchanged until names are saved');

    const pillarsOnly = { ...legacy, fields: { ...legacy.fields, 'Store Details json': JSON.stringify({ catalog: { pillars: ['Sunset', 'activities'] } }) } };
    assert.deepEqual(getStoreCategoryNames(pillarsOnly, [linked]), ['Sunset', 'activities']);

    const both = { ...legacy, fields: { ...legacy.fields, 'Store Details json': JSON.stringify({ catalog: { pillars: ['Sunset'], categories: ['Workshops'] } }) } };
    assert.deepEqual(getStoreCategoryNames(both, [linked]), ['Sunset', 'Workshops'], 'saved categories replace the linked records');
    assert.equal(storeSearchPlaceholderFor(['Sunset', 'Workshops', 'More']), 'Search Sunset or Workshops');
    assert.equal(storeSearchPlaceholderFor([]), 'Search this store');
});

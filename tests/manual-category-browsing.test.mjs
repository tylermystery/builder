import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { isFinishedEvent } from '../utils/eventEnd.mjs';
import { categoryBranchKeys, getStoreNesting, getBrowsingCategories, getBrowsingSubcategories, getStoreCatalogRecords, isLocalManualItem, taxonomyKey } from '../utils/storeTaxonomy.mjs';

function readFunction(file, name, bindings) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const start = source.indexOf(`function ${name}(`);
    const end = source.indexOf('\n}', start) + '\n}'.length;
    return runInNewContext(`${source.slice(start, end)}\n${name}`, bindings);
}

const storeId = 'store-local';
const manualRecord = () => ({
    id: 'manual-add-123',
    fields: { Name: 'My picnic', 'Item Type': 'Bookable Item', Stores: [storeId] }
});
const categorize = record => {
    record._categorization = { baseCategories: ['Food Trucks', 'Games, Puzzles & More'], tags: ['Late Night'] };
    return record;
};

test('category and subcategory filters see edits on the existing manual record', () => {
    const filter = readFunction('filtering.js', 'filterByCategoryAndSubcategory', {
        categoryBranchKeys, getBrowsingCategories, getBrowsingSubcategories, taxonomyKey,
        getRecordMeta: record => ({ parentNameLower: record.fields['Parent Item']?.toLowerCase() || '' })
    });
    const curated = {
        id: 'recFood',
        fields: { Stores: [storeId], Categories: 'Food Trucks', Subcategories: 'Lunch' },
        _categorization: { baseCategories: ['Local override'] }
    };
    const manual = manualRecord();
    const records = getStoreCatalogRecords(storeId, [curated, manual, { ...manual, planSourceId: 'recFood' }]);

    assert.deepEqual([...filter(records, 'food trucks', [])], [curated]);
    categorize(manual);
    assert.deepEqual([...filter(records, ' Food  Trucks ', [])], [curated, manual]);
    assert.deepEqual([...filter(records, 'food trucks', ['late night'])], [manual]);
    assert.deepEqual([...filter(records, 'games, puzzles & more', [])], [manual]);
    manual._categorization.baseCategories = ['Live Music'];
    assert.deepEqual([...filter(records, 'food trucks', [])], [curated]);
});

test('carousels include the categorized manual item, even when the default preview is full', () => {
    const children = readFunction('ui.js', 'getChildItemsForGrouping', {
        categoryBranchKeys, getBrowsingCategories, isLocalManualItem, taxonomyKey,
        activeStoreNesting: records => getStoreNesting({ id: storeId, fields: {} }, records),
        state: { ui: { activeShopId: storeId } },
        getActiveCatalogStatusFilter: () => 'Available',
        childItemMatchesStatusFilter: () => true,
        isFinishedEvent, ageHidden: () => false
    });
    const preview = readFunction('ui.js', 'selectGroupingPreviewItems', { isLocalManualItem });
    const curated = Array.from({ length: 12 }, (_, index) => ({
        id: `recFood${index}`,
        fields: { 'Item Type': 'Bookable Item', Categories: 'Food Trucks' }
    }));
    const manual = categorize(manualRecord());
    const otherStore = { ...manual, id: 'manual-add-other', fields: { ...manual.fields, Stores: ['different-store'] } };
    const group = { fields: { Name: 'FOOD Trucks' } };
    const childItems = children(group, [...curated, otherStore, manual]);

    assert.deepEqual([...childItems], [...curated, manual]);
    assert.deepEqual([...preview(childItems, 2, false)], [manual, ...curated.slice(0, 7)]);
    assert.deepEqual([...preview(childItems, 2, true)], curated.slice(0, 8));
    manual._categorization.baseCategories = ['Live Music'];
    assert.deepEqual([...children(group, [...curated, manual])], curated);
});

test('a manual item’s category and tags survive the saved plan JSON', () => {
    const manual = categorize(manualRecord());
    const emptyMap = () => new Map();
    const buildSessionData = readFunction('api.js', 'buildSessionData', {
        state: {
            session: { reactions: emptyMap(), userProfiles: emptyMap(), itemPositions: emptyMap(), user: {} },
            cart: { items: emptyMap(), lockedItems: new Map([[manual.id, { quantity: 1 }]]) },
            eventDetails: { combined: emptyMap() },
            records: { all: [manual] }
        },
        console: { log() {} },
        isLocalManualItem, isPlanItemInstanceId: () => false,
        getOpenConversationSnapshotForSave: () => ({}),
        serializeAllIterations: () => ({}),
        getActiveVariationIndices: () => ({})
    });

    const savedRecord = JSON.parse(JSON.stringify(buildSessionData())).aiRecords[manual.id];
    assert.deepEqual(savedRecord._categorization, manual._categorization);
    assert.deepEqual(getBrowsingCategories(savedRecord), ['Food Trucks', 'Games, Puzzles & More']);
    assert.deepEqual(getBrowsingSubcategories(savedRecord), ['Late Night']);
});

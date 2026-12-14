import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getItemTaxonomySelection, getLinkedStoreCategoryRecords, getStoreTaxonomy } from '../utils/storeTaxonomy.mjs';

test('store taxonomy follows catalog links and only collects labels from the active store', () => {
    const store = { id: 'store-one', fields: { Items: 'recFood, recMissing, recGames' } };
    const food = { id: 'recFood', fields: { Name: 'Food Trucks' } };
    const games = { id: 'recGames', fields: { Name: 'Games, Puzzles & More', 'Item Type': 'Grouping' } };
    const localGrouping = { id: 'recMusic', fields: { Name: 'Live Music', 'Item Type': 'Grouping', Stores: ['store-one'] } };
    const records = [games, food, localGrouping,
        { id: 'recItem', fields: { Stores: ['store-one'], Categories: 'food  trucks, Pop-Ups', Subcategories: 'Tacos, Late Night', 'Media Tags': 'product-photo' } },
        { id: 'recOtherItem', fields: { Stores: ['store-one'], Categories: ['Live Music'], Subcategories: ['late night', 'Jazz'] } },
        { id: 'recAway', fields: { Stores: ['store-two'], Categories: 'Offsite', Subcategories: 'Other Store Tag' } },
        { id: 'plan-instance-example', planSourceId: 'recItem', fields: { Stores: ['store-one'], Categories: 'Plan Category', Subcategories: 'Plan Tag' } },
        { id: 'manual-example', fields: { Stores: ['store-one'], Categories: 'Custom', Subcategories: 'Private Tag' } }
    ];

    assert.deepEqual(getLinkedStoreCategoryRecords(store, records), [food, games]);
    assert.deepEqual(getStoreTaxonomy(store, records), {
        categories: ['Food Trucks', 'Games, Puzzles & More', 'Live Music', 'Pop-Ups'],
        tags: ['Tacos', 'Late Night', 'Jazz']
    });
    assert.deepEqual(getStoreTaxonomy({ id: 'store-two' }, records), {
        categories: ['Offsite'], tags: ['Other Store Tag']
    });
    assert.deepEqual(getStoreTaxonomy(undefined, records), { categories: [], tags: [] });
});

test('edit selections use catalog labels by default and preserve saved custom values', () => {
    const fields = { Categories: ' food trucks, Vendor Category ', Subcategories: 'tacos, Custom Tag, TACOS' };
    const categories = ['Food Trucks', 'Live Music'];
    const tags = ['Tacos', 'Jazz'];

    assert.deepEqual(getItemTaxonomySelection({ fields }, categories, tags), {
        selectedCategories: new Set(['Food Trucks', 'Vendor Category']),
        selectedTags: new Set(['Tacos', 'Custom Tag'])
    });
    assert.deepEqual(getItemTaxonomySelection({ fields, _categorization: { baseCategories: ['live music'], tags: [] } }, categories, tags), {
        selectedCategories: new Set(['Live Music']), selectedTags: new Set()
    });
    assert.deepEqual(getItemTaxonomySelection({ fields, _categorization: { baseCategories: ['Retired Category'], tags: ['Saved Custom Tag'] } }, categories, tags), {
        selectedCategories: new Set(['Retired Category']), selectedTags: new Set(['Saved Custom Tag'])
    });
});

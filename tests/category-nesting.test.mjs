import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCategoryTree, buildNesting, categoryAncestors, categoryBranchKeys, childCategories, getStoreCategoryTree, getStoreNesting, getStoreTaxonomy } from '../utils/storeTaxonomy.mjs';
import { FIELD_BY_KEY, buildPatch, readValue, validateValue } from '../utils/storeSettingsFields.mjs';

const storeId = 'recStore111111111';
const grouping = (id, name, categories) => ({ id, fields: { Name: name, 'Item Type': 'Grouping', Stores: [storeId], Categories: categories } });
const storeWith = catalog => ({ id: storeId, fields: { 'Store Details json': JSON.stringify({ catalog }) } });

test('a category covers everything nested in it, at any depth', () => {
    const nesting = buildNesting([], [{ name: 'Food Trucks', parent: 'Food & Drink' }, { name: 'Tacos', parent: 'food  trucks' }]);
    assert.deepEqual([...categoryBranchKeys('Food & Drink', nesting)], ['food & drink', 'food trucks', 'tacos']);
    assert.deepEqual([...categoryBranchKeys('Tacos', nesting)], ['tacos']);
    assert.deepEqual(categoryAncestors('tacos', nesting), ['Food & Drink', 'Food Trucks']);
    assert.deepEqual(childCategories('Food & Drink', nesting), ['Food Trucks']);
});

test('nesting on category records applies until that category is moved in the settings', () => {
    const records = [grouping('recA', 'Tacos', 'Food, Late Night'), grouping('recB', 'Food', 'Food'), grouping('recC', 'Jazz', 'Music')];
    const nesting = getStoreNesting(storeWith({ nesting: [{ name: 'Jazz', parent: '' }] }), records);
    assert.deepEqual(nesting.get('tacos').parents, ['Food', 'Late Night']);
    assert.equal(nesting.has('food'), false, 'a category is not inside itself');
    assert.deepEqual(nesting.get('jazz'), { name: 'Jazz', parents: [], saved: true });
});

test('circular records end instead of looping', () => {
    const nesting = buildNesting([{ name: 'A', parents: ['B'] }, { name: 'B', parents: ['A'] }]);
    assert.deepEqual([...categoryBranchKeys('A', nesting)].sort(), ['a', 'b']);
    assert.deepEqual(buildCategoryTree(['A', 'B'], nesting).map(node => node.name).sort(), ['A', 'B']);
});

test('the filter list is unchanged without nesting, and indents nested categories with it', () => {
    const catalog = { pillars: ['Venues'], categories: ['Food Trucks', 'Music'] };
    assert.deepEqual(getStoreCategoryTree(storeWith(catalog), []), ['Venues', 'Food Trucks', 'Music'].map(name => ({ name, depth: 0 })));
    const store = storeWith({ ...catalog, nesting: [{ name: 'Food Trucks', parent: 'Food & Drink' }] });
    assert.deepEqual(getStoreCategoryTree(store, []), [
        { name: 'Venues', depth: 0 }, { name: 'Food & Drink', depth: 0 }, { name: 'Food Trucks', depth: 1 }, { name: 'Music', depth: 0 },
    ]);
    assert.ok(getStoreTaxonomy(store, []).categories.includes('Food & Drink'), 'Edit Item offers it');
});

test('saved nesting is validated and keeps the store’s other settings', () => {
    const field = FIELD_BY_KEY.get('catalog.nesting');
    const { value } = validateValue(field, [{ name: ' Tacos ', parent: 'Food' }, { name: 'Games, Puzzles & More', parent: '' }]);
    assert.deepEqual(value, [{ name: 'Games, Puzzles & More', parent: '' }, { name: 'Tacos', parent: 'Food' }]);
    for (const bad of [[{ name: 'A', parent: 'a' }], [{ name: 'A', parent: 'B' }, { name: 'B', parent: 'A' }], [{ name: '', parent: '' }], 'A']) assert.ok(validateValue(field, bad).error);
    const fields = storeWith({ pillars: ['Venues'] }).fields;
    const saved = buildPatch({ 'catalog.nesting': value }, fields);
    assert.deepEqual(readValue(field, saved), value);
    assert.deepEqual(JSON.parse(saved['Store Details json']).catalog.pillars, ['Venues']);
});

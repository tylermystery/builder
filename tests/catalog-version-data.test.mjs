import test from 'node:test';
import assert from 'node:assert/strict';
import { applyVersionData, restoreVersionFields, sanitizeVersionData, snapshotVersionFields, versionDiffers, versionFromRecord } from '../utils/catalogVersionData.mjs';
import { publishedCatalogItems } from '../netlify/functions/utils/published-catalog.mjs';

const edit = {
    pricingType: 'per person',
    photos: [{ url: 'https://res.cloudinary.com/a.jpg' }, { url: 'data:image/png;base64,AAA' }, 'https://x.test/b.png', { url: 'https://x.test/c.png', isAIGenerated: true }],
    categories: ['Food', 'Food', ' Drinks '],
    tags: ['Outdoor'],
    options: 'Size\n- Small\n- Large',
    evil: '<script>'
};

test('sanitizeVersionData keeps only known, hosted details', () => {
    assert.deepEqual(sanitizeVersionData(edit), {
        pricingType: 'per person',
        photos: [{ url: 'https://res.cloudinary.com/a.jpg' }, { url: 'https://x.test/b.png' }, { url: 'https://x.test/c.png', isAIGenerated: true }],
        categories: ['Food', 'Drinks'],
        tags: ['Outdoor'],
        options: 'Size\n- Small\n- Large'
    });
    assert.equal(sanitizeVersionData(null), null);
    assert.equal(sanitizeVersionData([]), null);
    assert.equal(sanitizeVersionData({ evil: 1 }), null);
});

test('a version overlays every edited detail and restores the original item', () => {
    const fields = { Name: 'Cake', Categories: ['Bakery'], Options: 'Old' };
    const snapshot = snapshotVersionFields(fields);
    assert.equal(applyVersionData(fields, edit), true);
    assert.equal(fields['Pricing Type'], 'per person');
    assert.equal(fields._customImages.length, 3);
    assert.deepEqual(fields.Categories, ['Food', 'Drinks']);
    assert.deepEqual(fields.Subcategories, ['Outdoor']);
    assert.equal(fields.Options, 'Size\n- Small\n- Large');

    restoreVersionFields(fields, snapshot);
    assert.deepEqual(fields, { Name: 'Cake', Categories: ['Bakery'], Options: 'Old' });
});

test('versions without extra details leave the item untouched', () => {
    const fields = { Name: 'Cake', Options: 'Old' };
    assert.equal(applyVersionData(fields, null), false);
    assert.deepEqual(fields, { Name: 'Cake', Options: 'Old' });
});

test('the published catalog view carries a version’s cleaned details', () => {
    const [item] = publishedCatalogItems([{
        id: 7, storeId: 'recStore', catalogStatus: 'published', hidden: false, catalogItemId: null,
        currentVariationId: 3, data: { fields: {} },
        variations: [{ id: 3, publicItemId: 7, status: 'approved', hidden: false, name: 'Cake v2', data: edit }]
    }], 'recStore');
    assert.equal(item.currentVariationId, 3);
    assert.deepEqual(item.variations[0].data, sanitizeVersionData(edit));
});

test('versions carry the editable additional details', async () => {
    const { applyVersionData, sanitizeVersionData } = await import('../utils/catalogVersionData.mjs');
    const data = sanitizeVersionData({ details: { 'Location Details': ' Oakland ', 'Additional Information': '', Secret: 'x', Duration: 5 } });
    assert.deepEqual(data, { details: { 'Location Details': 'Oakland', 'Additional Information': '' } });
    const fields = { 'Additional Information': 'old', Capacity: '10' };
    applyVersionData(fields, data);
    assert.deepEqual(fields, { 'Location Details': 'Oakland', Capacity: '10' });
});

test('versions carry a known availability status and drop anything else', () => {
    assert.deepEqual(sanitizeVersionData({ details: { Status: 'Sold Out' } }), { details: { Status: 'Sold Out' } });
    assert.equal(sanitizeVersionData({ details: { Status: 'Public Idea' } }), null);
    assert.equal(sanitizeVersionData({ details: { Status: '' } }), null);

    const fields = { Name: 'Cake', Status: 'Available' };
    const snapshot = snapshotVersionFields(fields);
    applyVersionData(fields, { details: { Status: 'Coming Soon' } });
    assert.equal(fields.Status, 'Coming Soon');
    applyVersionData(fields, { details: { Duration: '2 hours' } });
    assert.equal(fields.Status, 'Coming Soon', 'a version without a status leaves it alone');
    restoreVersionFields(fields, snapshot);
    assert.deepEqual(fields, { Name: 'Cake', Status: 'Available' });
});

test('an edited copy of an item is told apart from an unchanged one', () => {
    const version = fields => versionFromRecord({ fields: { Name: 'Class', Description: 'One\nTwo', Price: 20, Status: 'Available', ...fields } });
    const shown = version({});
    assert.equal(versionDiffers(version({ Description: 'One\r\nTwo ', Price: '20.00', Status: 'Public Idea', 'Pricing Type': 'Flat Rate' }), shown), false);
    assert.equal(versionDiffers(versionFromRecord({ fields: { Name: 'Class' } }), shown), false, 'missing details are not edits');
    for (const change of [{ Name: 'Class 2' }, { Description: 'New' }, { Price: 25 }, { Options: '[Size]\nBig' }, { Categories: ['Art'] },
        { Duration: '2 hours' }, { Status: 'Sold Out' }, { 'Pricing Type': 'per guest' }, { _customImages: [{ url: 'https://x.test/a.png' }] }]) {
        assert.equal(versionDiffers(version(change), shown), true, JSON.stringify(change));
    }
});

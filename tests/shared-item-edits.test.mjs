import { test } from 'node:test';
import assert from 'node:assert/strict';
import seeds from '../netlify/functions/utils/shared-item-edits-seed.mjs';
import { isShared, itemEditsUid, publisherStamp, recordIsLive, shownItemEdits } from '../netlify/functions/utils/shared-catalog-core.mjs';
import { applyVersionData, sanitizeVersionData } from '../utils/catalogVersionData.mjs';
import { keyFacts } from '../utils/priceBreakdown.mjs';

const TYLERS = 'reclj1bpe0wjlZsFz';
const seedFor = id => seeds.find(record => record.storeId === TYLERS && record.item.catalogItemId === id);

test('the recovered edits show the confirmed group sizes, and change nothing else', () => {
    const sizes = Object.fromEntries(seeds.filter(record => record.storeId === TYLERS).map(record => [record.item.name, record.variations[0].data.details.Capacity]));
    assert.deepEqual(sizes, { 'Fort Battle': '8-200', 'Ponchos for Charity': '8-40', 'Life-Sized Board Game': '12-100', 'Murder Mystery': '8-50' });
    for (const record of seeds) {
        assert.ok(recordIsLive(record));
        assert.equal(record.uid, itemEditsUid(record.item.catalogItemId));
        const [version] = shownItemEdits(record).variations;
        const fields = { Name: 'N', Description: 'D', Duration: '2', Options: 'O', Capacity: '1-2', 'Pricing Type': 'per item', Categories: ['C'] };
        applyVersionData(fields, sanitizeVersionData(version.data));
        assert.deepEqual([version.name, version.description, version.price], [null, null, null]);
        assert.deepEqual({ ...fields, Capacity: 0, 'Pricing Type': 0 }, { Name: 'N', Description: 'D', Duration: '2', Options: 'O', Capacity: 0, 'Pricing Type': 0, Categories: ['C'] });
        assert.equal(fields['Pricing Type'], record.item.name === 'Ponchos for Charity' ? 'per guest' : 'per item');
    }
});

test('a later edit counts as newer than a recovered one', () => {
    const seed = seedFor('rec5Fl0iWKOakWgZl');
    const later = structuredClone(seed);
    later.variations.push({ ...seed.variations[0], ref: '9', reviewedAt: '2026-12-30T00:00:00.000Z' });
    later.item.currentVariationRef = '9';
    assert.ok(publisherStamp(later) > publisherStamp(seed));
});

test('releases that only read are given the current approved version and nothing private', () => {
    const record = structuredClone(seedFor('recCJn77KnfVTRyt4'));
    record.comments.push({ body: 'private?' });
    record.variations.push({ ...record.variations[0], ref: '2', status: 'pending', name: 'Not yet' });
    assert.doesNotMatch(JSON.stringify(shownItemEdits(record)), /private|Not yet|authorId|reviewed/);
    record.item.currentVariationRef = '2';
    assert.equal(shownItemEdits(record), null);
    record.item.currentVariationRef = null;
    assert.equal(shownItemEdits(record), null, 'back to the original details');
    assert.equal(isShared({ catalogItemId: null, catalogStatus: 'recommended', hidden: false }), false, 'ideas stay out');
});

test('the facts line doesn’t repeat a minimum the group size already gives', () => {
    assert.deepEqual(keyFacts({ Duration: '2', Capacity: '8-200' }, 8), ['2 hours', '8-200 guests']);
    assert.deepEqual(keyFacts({ Capacity: '16-100' }, 8), ['16-100 guests', '8 minimum']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStoreStatuses, cleanStatusName, normalizeStatusConfig, statusConfigFromList, statusCountsAsAvailable } from '../utils/storeStatuses.mjs';
import { FIELD_BY_KEY, buildPatch, readValue, validateValue } from '../utils/storeSettingsFields.mjs';
import { sanitizeVersionData } from '../utils/catalogVersionData.mjs';

test('status names are cleaned and reserved names refused', () => {
    assert.equal(cleanStatusName('  Returning   Soon '), 'Returning Soon');
    assert.equal(cleanStatusName('coming soon'), 'Coming Soon');
    assert.equal(cleanStatusName('Public Idea'), null);
    assert.equal(cleanStatusName('show all'), null);
    assert.equal(cleanStatusName('x'.repeat(41)), null);
});

test('a store lists standard, in-use and added statuses with their settings', () => {
    const list = buildStoreStatuses({
        configured: [{ name: 'Members Only', available: true }, { name: 'Hidden', hidden: true }, { name: 'Pop-up' }],
        used: ['Members Only', 'Hidden', 'Returning Soon', 'Featured', 'Public Idea'],
    });
    assert.deepEqual(list.map(s => s.name), ['Available', 'Featured', 'Coming Soon', 'Sold Out', 'Hidden', 'Members Only', 'Pop-up', 'Returning Soon']);
    assert.equal(statusCountsAsAvailable('Members Only', list), true);
    assert.equal(statusCountsAsAvailable('Returning Soon', list), false);
    assert.equal(statusCountsAsAvailable('Featured', list), true);
    assert.equal(list.find(s => s.name === 'Hidden').hidden, true);
    assert.equal(list.find(s => s.name === 'Available').canHide, false);
});

test('saving an untouched list changes nothing; edits and additions are kept', () => {
    const configured = normalizeStatusConfig([{ name: 'Pop-up', available: false, hidden: false }]);
    const list = buildStoreStatuses({ configured, used: ['Returning Soon'] });
    assert.deepEqual(statusConfigFromList(list), configured);
    list.find(s => s.name === 'Sold Out').hidden = true;
    list.find(s => s.name === 'Returning Soon').available = true;
    list.push({ name: 'Members Only', available: false, hidden: false, configurable: true, added: true });
    assert.deepEqual(statusConfigFromList(list).map(s => s.name), ['Members Only', 'Pop-up', 'Returning Soon', 'Sold Out']);
});

test('the store setting validates and saves inside Store Details json', () => {
    const entry = FIELD_BY_KEY.get('catalog.availabilityStatuses');
    assert.equal(validateValue(entry, [{ name: 'Public Idea' }]).error !== undefined, true);
    const { value } = validateValue(entry, [{ name: ' Pop-up ', available: true }, { name: 'Available', hidden: true }]);
    assert.deepEqual(value, [{ name: 'Available', available: true, hidden: false }, { name: 'Pop-up', available: true, hidden: false }]);
    const fields = { 'Store Details json': JSON.stringify({ businessInfo: { companyName: 'Keep' } }) };
    const patch = buildPatch({ 'catalog.availabilityStatuses': value }, fields);
    const saved = JSON.parse(patch['Store Details json']);
    assert.equal(saved.businessInfo.companyName, 'Keep');
    assert.deepEqual(readValue(entry, patch), value);
    const cleared = JSON.parse(buildPatch({ 'catalog.availabilityStatuses': [] }, patch)['Store Details json']);
    assert.equal(cleared.catalog?.availabilityStatuses, undefined);
});

test('versions carry a store’s own status but never the idea status', () => {
    assert.deepEqual(sanitizeVersionData({ details: { Status: 'Returning Soon' } }), { details: { Status: 'Returning Soon' } });
    assert.equal(sanitizeVersionData({ details: { Status: 'Public Idea' } }), null);
});

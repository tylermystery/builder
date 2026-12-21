import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIELD_BY_KEY, buildPatch, readValue, storeEnabledFilters } from '../utils/storeSettingsFields.mjs';

const entry = FIELD_BY_KEY.get('EnabledFilters');

test('unchecking every filter is kept, instead of falling back to showing all', () => {
    const fields = { EnabledFilters: ['Headcount'], 'Store Details json': JSON.stringify({ businessInfo: { keep: true } }) };
    const patch = buildPatch({ EnabledFilters: [] }, fields);
    assert.equal(patch.EnabledFilters, null);
    // Airtable leaves the emptied column out of the record.
    const saved = { 'Store Details json': patch['Store Details json'] };
    assert.equal(JSON.parse(saved['Store Details json']).businessInfo.keep, true);
    assert.deepEqual(readValue(entry, saved), []);
    assert.deepEqual(storeEnabledFilters(saved), []);
});

test('a saved choice is used; stores that never saved one keep the default', () => {
    const patch = buildPatch({ EnabledFilters: ['Location'] }, {});
    assert.deepEqual(storeEnabledFilters(patch), ['Location']);
    assert.deepEqual(readValue(entry, patch), ['Location']);
    assert.equal(storeEnabledFilters({}), null);
    assert.deepEqual(storeEnabledFilters({ EnabledFilters: ['Headcount', 'Location'] }), ['Headcount', 'Location']);
});

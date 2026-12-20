import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { state } from '../state.js';
import { applyCalendarChoice, getCalendarSource, normalizeCalendarUrl, resolveItemCalendarUrl } from '../utils/itemCalendar.js';
import { applyVersionData, sanitizeVersionData } from '../utils/catalogVersionData.mjs';

test('calendar choice: none, store calendar or the item\'s own link', () => {
    const stores = state.stores.all;
    try {
        state.stores.all = [{ id: 'recStore', fields: { iCal: 'webcal://cal.example/store.ics' } }];
        const fields = { Stores: ['recStore'] };
        assert.equal(getCalendarSource({ fields }), 'none');
        assert.equal(resolveItemCalendarUrl({ fields }), '');

        applyCalendarChoice(fields, 'store', '', 'https://cal.example/store.ics');
        assert.equal(getCalendarSource({ fields }), 'store');
        state.stores.all[0].fields.iCal = 'https://cal.example/new.ics';
        assert.equal(resolveItemCalendarUrl({ fields }), 'https://cal.example/new.ics');

        assert.equal(applyCalendarChoice(fields, 'custom', 'not a url'), false);
        assert.equal(applyCalendarChoice(fields, 'custom', 'webcal://cal.example/item.ics'), true);
        assert.equal(resolveItemCalendarUrl({ fields }), 'https://cal.example/item.ics');

        applyCalendarChoice(fields, 'none');
        assert.equal(resolveItemCalendarUrl({ fields }), '');
        assert.equal(getCalendarSource({ fields: { 'iCal URL': 'https://old.example/a.ics' } }), 'custom');
        assert.equal(normalizeCalendarUrl('javascript:alert(1)'), '');
    } finally {
        state.stores.all = stores;
    }
});

test('catalog versions carry the calendar choice and drop unsafe values', () => {
    const clean = sanitizeVersionData({ details: { 'Calendar Source': 'custom', 'iCal URL': 'https://cal.example/a.ics' } });
    assert.deepEqual(clean.details, { 'Calendar Source': 'custom', 'iCal URL': 'https://cal.example/a.ics' });
    assert.equal(sanitizeVersionData({ details: { 'Calendar Source': 'evil', 'iCal URL': 'javascript:1' } }), null);
    const fields = { 'iCal URL': 'https://old.example/a.ics' };
    applyVersionData(fields, { details: { 'Calendar Source': '', 'iCal URL': '' } });
    assert.deepEqual(fields, {});
});

test('modern function wrapper passes requests to the classic handler', async () => {
    const { runLegacyHandler } = createRequire(import.meta.url)('../netlify/functions/utils/legacy-handler.js');
    let seen;
    const response = await runLegacyHandler(async event => {
        seen = event;
        return { statusCode: 201, headers: { 'Content-Type': 'application/json' }, body: '{"ok":true}' };
    }, new Request('https://site.example/api/x?action=list', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: '{"a":1}' }));
    assert.equal(seen.httpMethod, 'POST');
    assert.equal(seen.headers.authorization, 'Bearer t');
    assert.equal(seen.queryStringParameters.action, 'list');
    assert.equal(seen.body, '{"a":1}');
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { ok: true });
});

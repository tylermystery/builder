import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { toCalendarFeedUrl } from '../utils/calendarUrl.mjs';
import { normalizeCalendarUrl } from '../utils/itemCalendar.js';
import { FIELD_BY_KEY, validateValue } from '../utils/storeSettingsFields.mjs';

const id = `${'a1'.repeat(32)}@group.calendar.google.com`;
const feed = `https://calendar.google.com/calendar/ical/${encodeURIComponent(id)}/public/basic.ics`;
const share = value => `https://calendar.google.com/calendar/u/0?cid=${Buffer.from(value).toString('base64url')}`;

test('Google share and embed links become feed links', () => {
    assert.equal(toCalendarFeedUrl(share(id)), feed);
    assert.equal(normalizeCalendarUrl(share(id)), feed);
    assert.equal(toCalendarFeedUrl(`https://calendar.google.com/calendar/embed?src=${encodeURIComponent(id)}&ctz=UTC`), feed);
    assert.equal(toCalendarFeedUrl(share('pat@gmail.com')), 'https://calendar.google.com/calendar/ical/pat%40gmail.com/public/basic.ics');
});

test('a share link that lost its last characters is completed', () => {
    for (let cut = 1; cut <= 20; cut++) assert.equal(toCalendarFeedUrl(share(id).slice(0, -cut)), feed, `cut ${cut}`);
    const short = share('a1b2').slice(0, -1);
    assert.equal(toCalendarFeedUrl(short), short); // no recoverable id
});

test('other links are left alone', () => {
    for (const url of [feed, 'webcal://cal.example/a.ics', 'https://cal.example/a?cid=abc', 'not a url']) assert.equal(toCalendarFeedUrl(url), url);
});

test('store settings save the feed link', () => {
    assert.deepEqual(validateValue(FIELD_BY_KEY.get('iCal'), share(id)), { value: feed });
});

test('the calendar function rejects pages and private calendars instead of reporting no bookings', async t => {
    const require = createRequire(import.meta.url);
    let reply; const seen = [];
    const path = require.resolve('node-fetch');
    require(path);
    const original = require.cache[path].exports;
    require.cache[path].exports = async url => { seen.push(url); return reply; };
    t.after(() => { require.cache[path].exports = original; });
    const { handler } = require('../netlify/functions/calendar.js');
    const call = async (status, body) => {
        reply = { ok: status < 400, status, statusText: '', text: async () => body };
        return handler({ queryStringParameters: { url: 'https://cal.example/a%23b.ics' } });
    };
    assert.equal((await call(200, '<!doctype html>')).statusCode, 422);
    assert.equal((await call(404, '')).statusCode, 422);
    assert.equal((await call(503, '')).statusCode, 500);
    const ok = await call(200, 'BEGIN:VCALENDAR\r\nEND:VCALENDAR');
    assert.deepEqual([ok.statusCode, ok.body], [200, '[]']);
    assert.equal(seen[0], 'https://cal.example/a%23b.ics');
});

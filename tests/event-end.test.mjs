import test from 'node:test';
import assert from 'node:assert/strict';
import { hasEnded, isFinishedEvent, lastEventDay } from '../utils/eventEnd.mjs';
import { loadPublicIndex } from '../netlify/functions/utils/public-index.mjs';

const at = text => new Date(text);

test('an event is over the day after it ends, in Pacific time', () => {
    const fields = { Date: '2027-03-13', Time: '10:00 AM - 10:00 PM', Duration: '12' };
    assert.equal(hasEnded(fields, at('2027-03-13T23:59:00-08:00')), false);
    assert.equal(hasEnded(fields, at('2027-03-14T00:01:00-08:00')), true);
    assert.equal(hasEnded({ Date: '2027-07-04' }, at('2027-07-04T23:59:00-07:00')), false);
    for (const Date of ['', undefined, null, 'soon']) assert.equal(hasEnded({ Date }, at('2099-01-01T00:00:00Z')), false);
});

test('a party past midnight ends the next day, however its time was entered', () => {
    const last = fields => lastEventDay({ Date: '2026-12-31', ...fields });
    assert.equal(last({ Start_time: '9:00 PM', End_time: '2:00 AM' }), '2027-01-01');
    assert.equal(last({ Start_time: '9:00 PM', Duration: '5' }), '2027-01-01');
    assert.equal(last({ Time: '9 pm - 2 am' }), '2027-01-01');
    assert.equal(last({ Start_time: '7:00 PM', Duration: '5' }), '2026-12-31');
    assert.equal(last({ Start_time: '7:00 PM', End_time: '12:00 AM' }), '2026-12-31');
    assert.equal(last({ Duration: '48' }), '2027-01-01');
    for (const Time of ['7pm sign up, 8pm show', '11 am - 9 pm', '5 - 8 pm', '11 - 6', undefined]) assert.equal(last({ Time }), '2026-12-31', Time);
});

test('only events leave the store', () => {
    const now = at('2027-01-01T12:00:00Z');
    const past = type => isFinishedEvent({ fields: { 'Item Type': type, Date: '2026-07-19' } }, now);
    assert.deepEqual(['Event', 'Project', 'Bookable Item', undefined].map(past), [true, false, false, false]);
    assert.equal(isFinishedEvent(null, now), false);
});

test('search engines are not sent to finished events', async () => {
    const { items } = await loadPublicIndex(new URL('https://whatthefun.wtf/sitemap.xml'), {
        loadShops: async () => [],
        loadItems: async () => [['Old party', 'Event', '2020-01-01'], ['Next party', 'Event', '2999-01-01'], ['Weekly night', 'Event'], ['Studio', 'Bookable Item', '2020-01-01']]
            .map(([Name, type, Date]) => ({ id: `rec${Name}`, fields: { Name, 'Item Type': type, Date } }))
    });
    assert.deepEqual(items.map(item => item.name), ['Next party', 'Studio', 'Weekly night']);
});

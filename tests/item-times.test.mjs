import test from 'node:test';
import assert from 'node:assert/strict';
import { durationWords, itemWhen, minutesOf, shortTimeRange, startOrder } from '../utils/itemTimes.mjs';

test('times are short, and never lose their end', () => {
    assert.equal(shortTimeRange('5:00 PM', '7:00 PM'), '5 – 7 PM');
    assert.equal(shortTimeRange('11:00 AM', '1:30 PM'), '11 AM – 1:30 PM');
    assert.equal(shortTimeRange('11:00 PM', '1:00 AM'), '11 PM – 1 AM');
    assert.equal(shortTimeRange('5:00 PM', '4:00 PM'), '5 PM – 4 PM');
    assert.equal(shortTimeRange('12:00 PM', '12:45 PM'), '12 – 12:45 PM');
    assert.equal(shortTimeRange('17:00', ''), '5 PM');
    assert.equal(shortTimeRange('5:00 PM', '5:00 PM'), '5 PM');
    assert.equal(shortTimeRange('After dinner', ''), 'After dinner');
    assert.deepEqual(['12:00 AM', '12:00 PM', '25:00', '13:00 PM', '5:99', ''].map(minutesOf), [0, 720, null, null, null, null]);
    assert.deepEqual([90, 120, 45, 0].map(durationWords), ['1 hr 30 min', '2 hr', '45 min', '']);
});

test('a card names the day only when it isn’t the event’s', () => {
    const eventDate = '2027-06-05T12:00:00';
    const info = { itemStartTime: '3:00 PM', itemEndTime: '5:00 PM' };
    assert.equal(itemWhen({ ...info, itemDate: '2027-06-05T00:00:00' }, { eventDate }), '3 – 5 PM');
    assert.equal(itemWhen({ ...info, itemDate: '2027-06-06T00:00:00' }, { eventDate }), 'Sun, Jun 6 · 3 – 5 PM');
    assert.equal(itemWhen({ itemDuration: 90 }, { minutes: 60 }), '1 hr 30 min');
    assert.equal(itemWhen({}, { minutes: 60 }), '1 hr');
    assert.equal(itemWhen({}), '');
});

test('items go in the order they happen, and those without a time last', () => {
    const eventDate = '2027-06-05T12:00:00';
    const at = [{ itemStartTime: '5:00 PM' }, {}, { itemStartTime: '9:00 AM', itemDate: '2027-06-06T00:00:00' }, { itemStartTime: '3:00 PM' }];
    assert.deepEqual([...at].sort((a, b) => (startOrder(a, eventDate) < startOrder(b, eventDate) ? -1 : 1)), [at[3], at[0], at[2], at[1]]);
});

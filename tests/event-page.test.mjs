import test from 'node:test';
import assert from 'node:assert/strict';
import { eventDay, eventPlan, goingLabel, hasEnded, ticketLabel } from '../utils/eventPage.mjs';
import { PALETTES, contrast, pageColours } from '../utils/storeStyle.mjs';

const plan = data => ({ id: 'recPlan', fields: { 'Items with Variations': JSON.stringify(data) } });

test('confirmed items and ideas are listed apart, in the plan’s order, without the event itself', () => {
    const shown = eventPlan('recEvent', plan({
        lockedInItems: { recA: {}, recB: {}, recEvent: {} },
        ideasItems: { recC: {}, recB: {}, recD: {}, recOld: {} },
        planItemOrder: ['recB', 'recD', 'recA'],
        archivedItems: ['recOld']
    }));
    assert.deepEqual(shown.confirmed, ['recB', 'recA']);
    assert.deepEqual(shown.ideas, ['recD', 'recC']);
    assert.equal(shown.showPlace, true);
    assert.equal(shown.ticket, null);
});

test('what a host hides from guests is left out, and so is the exact address', () => {
    const shown = eventPlan('recEvent', plan({
        lockedInItems: { recA: {}, recSecret: {} },
        ideasItems: { recB: {}, recSurprise: {} },
        guestPage: { style: 'game-night', items: { recSecret: 'behind', recSurprise: 'behind' } }
    }));
    assert.deepEqual([shown.confirmed, shown.ideas], [['recA'], ['recB']]);
    assert.equal(shown.showPlace, false);
    assert.equal(shown.style, 'game-night');
});

test('a missing or unreadable plan still gives a page', () => {
    for (const value of [null, {}, { fields: { 'Items with Variations': '{oops' } }, plan(null)]) {
        assert.deepEqual(eventPlan('recEvent', value), { style: '', confirmed: [], ideas: [], saved: {}, showPlace: true, ticket: null });
    }
});

test('tickets show their price only while on sale', () => {
    const page = onSale => plan({ guestPage: { join: 'ticket', tickets: { general: { price: 25, onSale } } } });
    assert.equal(ticketLabel(eventPlan('recEvent', page(true)).ticket), '$25');
    assert.equal(eventPlan('recEvent', page(false)).ticket, null);
    assert.equal(ticketLabel({ price: 12.5, from: true }), 'From $12.50');
});

test('the number going is said from ten people, counting parties', () => {
    assert.equal(goingLabel(undefined), '');
    assert.equal(goingLabel(['a', 'b'], { a: 4, b: 5 }), '');
    assert.equal(goingLabel(['a', 'b'], { a: 4, b: 6 }), '10 going');
    assert.equal(goingLabel(['a', 'a'], { a: 9 }), '');
});

test('an event is over once its day is', () => {
    assert.equal(hasEnded('2027-03-13', new Date(2027, 2, 13, 23, 59)), false);
    assert.equal(hasEnded('2027-03-13', new Date(2027, 2, 14)), true);
    assert.equal(hasEnded('', new Date()), false);
    assert.equal(eventDay('2027-03-13T10:00').full, 'Saturday, March 13, 2027');
    assert.equal(eventDay('soon'), null);
});

test('every palette gives a page people can read', () => {
    for (const { id } of PALETTES) {
        const colours = pageColours({ palette: id });
        if (!colours) continue;
        assert.ok(contrast(colours.deep, colours['on-deep']) >= 4.5, `${id}: heading`);
        assert.ok(contrast(colours.deep, colours.accent) >= 4.5, `${id}: accent on the opening`);
        assert.ok(contrast(colours.accent, colours['on-accent']) >= 4.5, `${id}: button`);
    }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasGuestSettings, planDataForGuest, planRecordForGuest, totalHidden } from '../utils/guestPageData.mjs';
import { SWAY_SECONDS, decodeSway, encodeSway, swayAt } from '../utils/backgroundSway.mjs';
import { guestBudget, isPerGuest } from '../utils/guestBudget.mjs';
import { describePlanChanges, mergeSessionData } from '../utils/planMerge.js';
import { duplicatePlanData } from '../netlify/functions/utils/plan-duplicate-data.mjs';

const plan = guestPage => ({
    lockedInItems: { recGame: { quantity: 20, overridePrice: 31 }, recHall: { quantity: 1 }, recStaff: { quantity: 2, overridePrice: 77, note: 'Night crew' } },
    ideasItems: {}, planItemOrder: ['recGame', 'recStaff', 'recHall'], completedItems: ['recStaff'],
    aiRecords: { recStaff: { id: 'recStaff', fields: { Name: 'Security', Price: 77 } },
        recGame: { id: 'recGame', fields: { Name: 'Game', Price: 31, 'Pricing Type': 'Per Guest', Options: '[Size]\nSmall, $40\nLarge +$10\nVIP [price: +25] [img: vip]\nMember -10%' } } },
    itemReactions: { 'recStaff::photo::1': { a: ['x'] }, recGame: { a: ['x'] } },
    eventDetails: { eventName: 'Party', _taskStatuses: { 'item:recStaff': 'gtg', 'detail:date': 'gtg' } },
    relatedGroups: [{ id: 'g', items: ['recGame', 'recStaff'] }],
    planActivity: { createdBy: 'recOwner' }, guestPage
});
const ticketed = { join: 'ticket', tickets: { general: { price: 100, expected: 40, max: 60 } }, items: { recStaff: 'behind', recHall: 'location' } };

test('guests of a ticketed event get their price, and nothing private', () => {
    const copy = planDataForGuest(plan(ticketed));
    const text = JSON.stringify(copy);
    for (const secret of ['recStaff', 'Security', 'Night crew', '31', '77', '$40', '$10', '+25', '10%', '"expected"', '"max"']) assert.ok(!text.includes(secret), secret);
    assert.deepEqual(copy.guestPage, { join: 'ticket', showItemPrices: false, items: { recHall: 'location' }, hasHidden: true, tickets: { general: { price: 100 } } });
    assert.equal(copy.aiRecords.recGame.fields.Options, '[Size]\nSmall\nLarge\nVIP [img: vip]\nMember');
    assert.equal(copy.aiRecords.recGame.fields['Pricing Type'], 'Per Guest');
    assert.deepEqual(copy.relatedGroups, []);
    assert.deepEqual(copy.eventDetails._taskStatuses, { 'detail:date': 'gtg' });
    assert.equal(copy.planActivity.createdBy, 'recOwner');
    assert.equal(copy.guestCopy, true);
});

test('item prices stay when the host shows them, or when it is a free RSVP; hidden items never do', () => {
    for (const page of [{ ...ticketed, showItemPrices: true }, { ...ticketed, join: 'rsvp' }]) {
        const copy = planDataForGuest(plan(page));
        assert.equal(copy.lockedInItems.recGame.overridePrice, 31);
        assert.ok(!JSON.stringify(copy).includes('recStaff'));
        assert.ok(totalHidden(copy.guestPage));
    }
    assert.equal(planDataForGuest(plan({ ...ticketed, join: 'rsvp' })).guestPage.tickets, undefined);
});

test('a plan without guest settings is left exactly as it is', () => {
    const record = { id: 'recPlan', fields: { 'Items with Variations': JSON.stringify(plan(undefined)), PaymentHistory: '[]' } };
    assert.equal(planDataForGuest(plan(undefined)), null);
    assert.equal(planRecordForGuest(record), record);
    assert.equal(hasGuestSettings(record), false);
    assert.equal(totalHidden(null), false);
});

test('what was paid is left out with the total', () => {
    const record = page => ({ id: 'recPlan', fields: { Name: 'Party', PaymentHistory: '[1]', 'Amount Received': 5, 'Items with Variations': JSON.stringify(plan(page)) } });
    assert.deepEqual(Object.keys(planRecordForGuest(record(ticketed)).fields), ['Name', 'Items with Variations']);
    assert.equal(planRecordForGuest(record({ join: 'rsvp', items: {} })).fields['Amount Received'], 5);
});

test('a guest copy open while someone became a collaborator cannot remove what it left out', () => {
    const stored = plan(ticketed);
    const seen = planDataForGuest(stored);
    const { merged } = mergeSessionData(seen, { ...seen, eventDetails: { ...seen.eventDetails, eventName: 'New name' } }, stored);
    assert.deepEqual(merged.lockedInItems, stored.lockedInItems);
    assert.deepEqual(merged.guestPage, stored.guestPage);
    assert.equal(merged.eventDetails.eventName, 'New name');
    assert.equal(merged.guestCopy, undefined);
});

test('two people changing guest settings at once keep both changes', () => {
    const base = plan(ticketed);
    const mine = structuredClone(base), theirs = structuredClone(base);
    mine.guestPage.tickets.general.price = 120;
    theirs.guestPage.items.recGame = 'location';
    const { guestPage } = mergeSessionData(base, mine, theirs).merged;
    assert.equal(guestPage.tickets.general.price, 120);
    assert.equal(guestPage.items.recGame, 'location');
    // A page from before this existed knows nothing of the settings, and leaves them alone.
    const old = plan(undefined);
    assert.deepEqual(mergeSessionData(old, { ...old, goalItems: ['recGame'] }, base).merged.guestPage, base.guestPage);
});

test('plan history says what changed for guests', () => {
    const texts = (before, after) => describePlanChanges(plan(before), plan(after)).map(change => change.text);
    assert.deepEqual(texts(undefined, { join: 'ticket', tickets: { general: { price: 90 } } }), ['Switched guests to a paid ticket', 'Set the ticket price to $90']);
    assert.deepEqual(texts(ticketed, { ...ticketed, items: {} }), ['Changed what guests see']);
    assert.deepEqual(texts(ticketed, { ...ticketed, tickets: { general: { price: 100, max: 80 } } }), ['Updated the guest ticket']);
});

test('a copied plan keeps the guest settings, and the last day to buy only with its dates', () => {
    const page = { ...ticketed, tickets: { general: { price: 100, lastDay: '2027-01-05' } } };
    const copy = dates => duplicatePlanData(plan(page), { name: 'Copy', actor: { id: 'recMe', name: 'Me' }, dates, reactions: false }).guestPage;
    assert.deepEqual(copy(false).tickets.general, { price: 100 });
    assert.equal(copy(true).tickets.general.lastDay, '2027-01-05');
    assert.deepEqual(copy(false).items, ticketed.items);
});

const line = (total, quantity = 1, perGuest = false, minimum = 1) => ({ name: 'x', total, quantity, perGuest, minimum });

test('the budget separates fixed costs from costs per guest', () => {
    const lines = [line(1000), line(600, 20, true)]; // $30 a guest
    const budget = guestBudget(lines, { guests: 40, price: 60 });
    assert.deepEqual([budget.flat, budget.perGuest, budget.perGuestTotal, budget.total, budget.costPerGuest, budget.suggestedPrice], [1000, 30, 1200, 2200, 55, 55]);
    assert.deepEqual([budget.income, budget.leftOver, budget.breakEven, budget.complete], [2400, 200, 34, true]);
    assert.deepEqual(budget.bookedFor, [20]);
});

test('minimums, limits and impossible prices are taken into account', () => {
    const lines = [line(800, 10, true, 10)]; // $80 a guest, at least 10
    assert.equal(guestBudget(lines, { guests: 4 }).total, 800);
    assert.equal(guestBudget(lines, { guests: 4, price: 100 }).breakEven, 8);
    assert.equal(guestBudget(lines, { guests: 4, price: 100, max: 6 }).belowMax, false);
    assert.equal(guestBudget([line(1000), line(50, 1, true)], { guests: 10, price: 40 }).breakEven, null);
});

test('missing prices and guest counts are said, not guessed', () => {
    assert.equal(guestBudget([line(NaN), line(10)], { guests: 1 }).complete, false);
    const none = guestBudget([line(10)], { guests: 0 });
    assert.deepEqual([none.costPerGuest, none.suggestedPrice, none.leftOver], [null, null, null]);
    assert.equal(guestBudget([line(100)], { guests: 3 }).suggestedPrice, 34);
});

test('only prices per person count as per guest', () => {
    assert.deepEqual(['Per Guest', 'per person', 'Per Hour', 'Flat', undefined].map(isPerGuest), [true, true, false, false, false]);
});

test('guests get how the background swings, only with a look of the event’s own', () => {
    const sent = page => planDataForGuest(plan({ join: 'rsvp', items: {}, ...page })).guestPage.sway;
    assert.equal(sent({ style: '1.classic', sway: '20-80' }), '20-80');
    for (const page of [{ sway: '20-80' }, { style: '1.classic', sway: '80-20' }, { style: '1.classic', sway: '20-180' }, { style: '1.classic', sway: { min: 1 } }, { style: '1.classic' }]) assert.equal(sent(page), undefined);
});

test('the background swings as a pendulum does', () => {
    const range = decodeSway('20-80');
    assert.deepEqual(range, { min: 20, max: 80 });
    assert.equal(encodeSway(range), '20-80');
    assert.equal(decodeSway('50-55'), null, 'too close together to see');
    const at = part => Math.round(swayAt(range, SWAY_SECONDS * part) * 1000) / 1000;
    assert.deepEqual([0, 0.25, 0.5, 0.75, 1].map(at), [0.5, 0.8, 0.5, 0.2, 0.5]);
    assert.ok(swayAt(range, 2) - swayAt(range, 0) > 0.2, 'plainly moving within two seconds of opening the page');
    assert.ok(at(0.25) - at(0.2) < (at(0.025) - at(-0.025)) / 4, 'slow at the ends, fast in the middle');
});

test('two people moving the ends at once keep one person’s pair', () => {
    const base = plan({ join: 'rsvp', items: {}, style: '1.classic', sway: '20-40' });
    const mine = structuredClone(base), theirs = structuredClone(base);
    mine.guestPage.sway = '50-70';
    theirs.guestPage.sway = '0-30';
    assert.ok(['50-70', '0-30'].includes(mergeSessionData(base, mine, theirs).merged.guestPage.sway));
    assert.deepEqual(describePlanChanges(base, mine).map(change => change.text), ['Changed how the event looks']);
});

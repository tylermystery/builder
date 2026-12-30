// Every effect of the shared status changes, Move to Ideas and Remove.
// Run with --experimental-test-module-mocks.
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
const track = (name) => (...args) => { calls.push([name, ...args]); };
const state = {};
const access = { readOnly: false };
let onRender = () => {};
let removedInvalidations = 0;
const url = (path) => new URL(path, import.meta.url).href;
const stub = (path, namedExports) => mock.module(url(path), { namedExports });

stub('../state.js', {
    state,
    getRecordById: id => state.records.all.find(r => r.id === id),
    invalidateRecordsIndex: () => { removedInvalidations++; },
    getAggregateReactions: () => new Map()
});
stub('../utils/planAccess.js', { blockIfCannotEditPlan: () => access.readOnly, cannotEditPlan: () => access.readOnly, isPlanReadOnly: () => access.readOnly, isPlanGuest: () => false });
stub('../utils/workDone.js', { workDone: track('workDone') });
stub('../components/guestNamePrompt.js', { ensureGuestNameConfirmed: async () => track('guestName')() });
stub('../ui.js', Object.fromEntries(['showToast', 'updateCardIcon', 'updateCardButtonText', 'updateEventPlanSection',
    'updateIdeasCarousel', 'updateTotalCost', 'updateLockedItemStatusIcons', 'updateMobileBarAvailability'].map(n => [n, track(n)])));
stub('../events.js', {
    triggerSave: () => { onRender(); track('save')(); },
    handleUmwAddition: track('umwAdded'), handleUmwRemoval: track('umwRemoved'), updateAllCardAvailabilityIcons: track('availability')
});
stub('../utils/realtimeUpdates.js', { broadcastItemAdded: track('broadcastAdded'), broadcastItemRemoved: track('broadcastRemoved') });
stub('../utils/planStateSync.js', { syncPlanState: track('sync') });
stub('../components/backgroundEngine.js', { updateProgress: track('progress') });
stub('../components/modal.js', { refreshModalInPlanState: record => track('detail')(record.id) });
stub('../components/collab/planStatusControl.js', { refreshPlanStatuses: track('statuses') });

const { cleanup, init, lockItem, moveToIdeas, completeItem, archiveItem, deleteItem } = await import('../components/presentation/itemActions.js');
const { setPlanItemStatus, movePlanItemToIdeas, removePlanItem } = await import('../components/planItemActions.js');
const { getPlanItemStatus } = await import('../utils/planItemStatus.js');

const SHARED = ['guestName', 'progress', 'save', 'showToast', 'updateCardIcon', 'updateCardButtonText', 'updateEventPlanSection',
    'updateIdeasCarousel', 'updateTotalCost', 'availability', 'updateLockedItemStatusIcons', 'updateMobileBarAvailability',
    'broadcastRemoved', 'sync', 'detail', 'statuses'];
const names = () => new Set(calls.map(c => c[0]));
const call = (name) => calls.find(c => c[0] === name);
const has = (list) => list.forEach(n => assert.ok(names().has(n), `${n} happened`));

let view = 'presentation-active', answer = true, asked = 0;
beforeEach(() => {
    calls.length = 0; asked = 0; answer = true; view = 'presentation-active'; access.readOnly = false; removedInvalidations = 0; onRender = () => {};
    Object.assign(state, {
        cart: {
            items: new Map([['idea', { quantity: 3 }]]),
            lockedItems: new Map([['item', { quantity: 2, selections: { group0: 1 } }], ['plan-instance-1', { quantity: 1 }], ['hall', { quantity: 1 }]])
        },
        session: {
            id: 'recPlan', completedItems: new Set(['other']), archivedItems: new Set(['archived']), goalItems: new Set(['item']),
            planItemOrder: ['idea', 'item', 'hall'], relatedGroups: [{ id: 'g', items: ['item', 'idea'] }], combinedItems: { item: ['idea'] }
        },
        records: { all: [
            { id: 'item', fields: { Name: 'Item' } }, { id: 'idea', fields: { Name: 'Idea' } },
            { id: 'plan-instance-1', planSourceId: 'item', fields: { Name: 'Item' } }, { id: 'hall', fields: { Name: 'Union Machine Works' } }
        ] }
    });
    globalThis.document = {
        body: { classList: { contains: c => c === view } },
        getElementById: () => ({ classList: { contains: () => true } })
    };
    globalThis.window = { confirm: () => { asked++; return answer; } };
    init({
        renderAllItems: () => { onRender(); track('render')(); }, generateItemsSummary: track('summary'),
        updatePresentationHeaderTotal: track('headerTotal'), updatePlanSummaryDashboard: track('dashboard'),
        planFocus: { renderGoalChips: track('goalChips') }
    });
});

test('Move to Ideas does everything both earlier versions did, from the plan view and outside it', async () => {
    const info = state.cart.lockedItems.get('item');
    assert.equal(await moveToIdeas('item'), true);
    assert.equal(state.cart.items.get('item'), info, 'quantity and options come along');
    assert.equal(state.cart.lockedItems.has('item'), false);
    has([...SHARED, 'render', 'summary', 'headerTotal', 'dashboard', 'goalChips']);
    assert.deepEqual(call('broadcastRemoved'), ['broadcastRemoved', 'item', 'Item']);
    assert.deepEqual(call('progress'), ['progress', -0.0004]);
    assert.deepEqual(call('updateCardButtonText'), ['updateCardButtonText', 'item', false]);
    assert.equal(call('sync')[1], 'presentation', 'the plan view is drawn once');
    assert.ok(state.session.goalItems.has('item'), 'a goal stays a goal');
    assert.deepEqual(state.session.planItemOrder, ['idea', 'item', 'hall']);
    assert.equal(asked, 0);

    calls.length = 0; view = ''; state.cart.lockedItems.set('item', info); state.cart.items.delete('item');
    await movePlanItemToIdeas('item');
    has(SHARED);
    assert.equal(names().has('render'), false);
    assert.equal(call('sync')[1], 'catalog');
});

test('a completed item reopens, alone, before rendering and saving', async () => {
    const observed = [];
    onRender = () => observed.push(state.session.completedItems.has('item'));
    state.session.completedItems.add('item');
    await moveToIdeas('item');
    state.session.completedItems.add('item');
    await lockItem('item');
    assert.deepEqual(state.session.completedItems, new Set(['other']));
    assert.deepEqual(state.session.archivedItems, new Set(['archived']));
    assert.deepEqual(observed, [false, false, false, false]);
});

test('Remove asks once, cleans up everywhere and tells collaborators', async () => {
    answer = false;
    assert.equal(await deleteItem('item'), false);
    assert.equal(asked, 1);
    assert.ok(state.cart.lockedItems.has('item'));
    assert.deepEqual(calls, []);

    answer = true;
    state.session.completedItems.add('item'); state.session.archivedItems.add('item');
    assert.equal(await deleteItem('item'), true);
    assert.equal(asked, 2);
    for (const set of ['completedItems', 'archivedItems', 'goalItems']) assert.equal(state.session[set].has('item'), false);
    assert.deepEqual(state.session.planItemOrder, ['idea', 'hall']);
    has([...SHARED, 'render', 'goalChips']);

    calls.length = 0;
    assert.equal(await removePlanItem('hall', { confirmed: true }), true);
    assert.equal(asked, 2, 'the quantity prompt has already asked');
    has(['umwRemoved']);

    calls.length = 0;
    await removePlanItem('idea');
    has(['broadcastRemoved', 'save']);
    assert.equal(names().has('progress'), false, 'an idea had not moved the plan forward');
});

test('an additional instance is removed with its record, and never becomes an idea', async () => {
    assert.equal(await movePlanItemToIdeas('plan-instance-1'), false);
    assert.ok(state.cart.lockedItems.has('plan-instance-1'));
    assert.equal(names().has('save'), false);
    await removePlanItem('plan-instance-1');
    assert.equal(state.records.all.some(r => r.id === 'plan-instance-1'), false);
    assert.equal(removedInvalidations, 1);
    has(['detail']);
});

test('Done and Archived keep the place in the plan, and Idea or Confirmed brings the item back', async () => {
    const status = (id) => getPlanItemStatus(state, id);
    for (const id of ['item', 'idea']) {
        await completeItem(id);
        assert.equal(status(id), 'done');
        await archiveItem(id);
        assert.equal(status(id), 'archived');
        await setPlanItemStatus(id, 'done');
        assert.equal(status(id), 'done', 'choosing Done takes it out of the archive');
        await archiveItem(id);
    }
    assert.equal(names().has('broadcastRemoved'), false);
    assert.equal(names().has('progress'), false);
    assert.ok(state.cart.lockedItems.has('item') && state.cart.items.has('idea'));

    calls.length = 0;
    await setPlanItemStatus('item', 'confirmed');
    assert.equal(status('item'), 'confirmed');
    assert.equal(names().has('broadcastAdded'), false, 'it never left the confirmed list');
    await setPlanItemStatus('idea', 'idea');
    assert.equal(status('idea'), 'idea');
    await setPlanItemStatus('idea', 'confirmed');
    assert.equal(status('idea'), 'confirmed');
    has(['broadcastAdded']);
    assert.deepEqual(call('updateCardButtonText'), ['updateCardButtonText', 'idea', true]);
    await archiveItem('item');
    await moveToIdeas('item');
    assert.equal(status('item'), 'idea');
    assert.deepEqual(state.session.relatedGroups, [{ id: 'g', items: ['item', 'idea'] }], 'combined items stay combined');
    assert.deepEqual(state.session.combinedItems, { item: ['idea'] });
});

test('quantity 0, the venue rule, view-only plans and unchanged statuses', async () => {
    Object.assign(state.cart.lockedItems.get('item'), { quantity: 0, lastAttemptedQuantity: 5 });
    await movePlanItemToIdeas('item');
    assert.equal(state.cart.items.get('item').quantity, 5);
    await setPlanItemStatus('hall', 'idea');
    has(['umwRemoved']);
    await setPlanItemStatus('hall', 'confirmed');
    has(['umwAdded']);

    calls.length = 0;
    assert.equal(await setPlanItemStatus('hall', 'confirmed'), false);
    assert.equal(await archiveItem('nowhere'), false);
    assert.deepEqual([...names()].sort(), ['guestName', 'showToast']);
    access.readOnly = true;
    for (const change of [() => moveToIdeas('hall'), () => completeItem('hall'), () => deleteItem('hall')]) assert.equal(await change(), false);
    assert.equal(asked, 0);
    assert.equal(getPlanItemStatus(state, 'hall'), 'confirmed');

    access.readOnly = false;
    await lockItem('nowhere'); // the action menu can still bring an item in
    assert.deepEqual(state.cart.lockedItems.get('nowhere'), { quantity: 1, selections: {} });
    cleanup();
    await completeItem('hall'); // no plan view set up
    assert.equal(getPlanItemStatus(state, 'hall'), 'done');
});

test('Done and Archived are celebrated once saved, other changes are not', async () => {
    await setPlanItemStatus('item', 'done');
    await setPlanItemStatus('item', 'done');
    await setPlanItemStatus('item', 'archived');
    await setPlanItemStatus('item', 'confirmed');
    assert.deepEqual(calls.filter(c => c[0] === 'workDone').map(c => c[1]), [
        { kind: 'item', how: 'done', name: 'Item' }, { kind: 'item', how: 'archived', name: 'Item' }]);
});

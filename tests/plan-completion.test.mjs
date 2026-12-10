import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculatePlanCompletion } from '../utils/planCompletion.js';
import { cleanup, init, lockItem, moveToIdeas } from '../components/presentation/itemActions.js';

test('items start open and require their own completion plus every linked conversation', () => {
    const itemIds = ['venue', 'food'];
    const completed = new Set();
    const conversations = [
        { type: 'chats', done: false, itemIds: ['venue'] },
        { type: 'tasks', done: false, itemIds: ['venue'] }
    ];
    const read = () => calculatePlanCompletion(itemIds, completed, new Set(), conversations);
    assert.equal(read().status, 'open');
    assert.equal(read().byItem.get('venue').status, 'open');

    completed.add('venue');
    assert.equal(read().percent, 25);
    assert.equal(read().byItem.get('venue').status, 'in-progress');

    conversations[0].done = true;
    conversations[1].done = true;
    assert.equal(read().byItem.get('venue').status, 'complete');
    assert.equal(read().byItem.get('food').status, 'open');
    assert.equal(read().counts.items.done, 1);

    completed.add('food');
    assert.equal(read().status, 'complete');
    assert.equal(read().percent, 100);
    conversations[0].done = false;
    assert.equal(read().percent, 75);
    assert.equal(read().byItem.get('venue').status, 'in-progress');
});

test('standalone work counts equally and a shared task only counts once toward the plan', () => {
    const completion = calculatePlanCompletion(['venue', 'food', 'venue'], new Set(['venue', 'food']), null, [
        { type: 'tasks', done: false, itemIds: ['venue', 'food', 'food'] },
        { type: 'tasks', done: true, itemIds: [] },
        { type: 'chats', done: false, itemIds: [] }
    ]);
    assert.equal(completion.total, 5);
    assert.equal(completion.done, 3);
    assert.equal(completion.percent, 60);
    assert.equal(completion.byItem.get('venue').total, 2);
    assert.equal(completion.byItem.get('food').total, 2);
    assert.deepEqual(completion.counts.tasks, { done: 1, total: 2 });
});

test('empty and archive-only plans are not complete, but standalone chats can complete a plan', () => {
    const itemIds = ['archived-venue'];
    const archived = new Set(itemIds);
    const completed = new Set(['removed-item']);
    const empty = calculatePlanCompletion(itemIds, completed, archived, []);
    assert.equal(empty.status, 'empty');
    assert.equal(empty.byItem.size, 0);

    const chat = { type: 'chats', done: false, itemIds: ['removed-item'] };
    assert.equal(calculatePlanCompletion(itemIds, completed, archived, [chat]).status, 'open');
    chat.done = true;
    assert.equal(calculatePlanCompletion(itemIds, completed, archived, [chat]).status, 'complete');
});

test('moving a completed item between Ideas and Locked In reopens just that item before rendering and saving', async (context) => {
    context.after(cleanup);
    const itemInfo = { quantity: 2, selections: { group0: 1 } };
    const state = {
        cart: { items: new Map(), lockedItems: new Map([['item', itemInfo]]) },
        session: { completedItems: new Set(['item', 'other']), archivedItems: new Set(['archived']) }
    };
    const observed = [];
    const observe = () => observed.push(state.session.completedItems.has('item'));
    init({
        getState: () => state,
        getRecordById: () => ({ fields: { Name: 'Item' } }),
        renderAllItems: observe,
        generateItemsSummary() {},
        updatePresentationHeaderTotal() {},
        showToast() {},
        triggerSave: observe
    });

    await moveToIdeas('item');
    assert.equal(state.cart.items.get('item'), itemInfo);
    assert.equal(state.cart.lockedItems.has('item'), false);

    state.session.completedItems.add('item');
    await lockItem('item');
    assert.equal(state.cart.lockedItems.get('item'), itemInfo);
    assert.equal(state.cart.items.has('item'), false);
    assert.deepEqual(state.session.completedItems, new Set(['other']));
    assert.deepEqual(state.session.archivedItems, new Set(['archived']));
    assert.deepEqual(observed, [false, false, false, false]);
});

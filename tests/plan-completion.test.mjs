import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculatePlanCompletion, planDetailTasks, planRsvpTasks, planStatusText } from '../utils/planCompletion.js';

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

test('the status line says what is left and how much is settled', () => {
    assert.equal(planStatusText({ done: 5, total: 12, percent: 41 }), '7 TBD · 41% settled');
    assert.equal(planStatusText({ done: 0, total: 1, percent: 0 }), '1 TBD · 0% settled');
    assert.equal(planStatusText({ done: 3, total: 3, percent: 100 }), 'All settled');
    assert.equal(planStatusText({ done: 0, total: 0, percent: 0 }), 'Nothing here yet');
});

test('the event date and description count as tasks for collaborators', () => {
    const details = new Map();
    assert.deepEqual(planDetailTasks(details, false), [], 'an empty plan has nothing to settle yet');
    assert.deepEqual(planDetailTasks(details, true).map(task => [task.id, task.status, task.done]), [['date', 'none', false], ['goals', 'none', false]]);
    details.set('date', '2027-06-05').set('_taskStatuses', { 'detail:date': 'gtg', 'detail:goals': 'needs-attention', 'item:recA': 'gtg' });
    assert.deepEqual(planDetailTasks(details, false).map(task => task.done), [true, false]);
    details.get('_taskStatuses')['detail:goals'] = 'no-action';
    const completion = calculatePlanCompletion(['recA'], new Set(), null, planDetailTasks(details, true));
    assert.deepEqual([completion.done, completion.total], [2, 3]);
});

test('every invited person’s RSVP counts: an answer is good to go, unless a host marks it otherwise', () => {
    const people = [{ id: 'recA', name: 'Ana', response: 'yes' }, { id: 'recB', name: 'Bo', response: 'no' }, { id: 'recC', name: 'Cy', response: 'maybe' }, { id: 'recD', inviteId: 'invite-9', name: 'Di', response: null }];
    const read = statuses => calculatePlanCompletion(['venue'], new Set(['venue']), null, planRsvpTasks(people, statuses));
    assert.deepEqual(planRsvpTasks(people).map(task => task.status), ['gtg', 'gtg', 'gtg', 'none']);
    assert.deepEqual([read().done, read().total, read().status], [4, 5, 'in-progress'], 'no answer yet is still open');
    assert.deepEqual(read().counts.rsvps, { done: 3, total: 4 });
    assert.equal(read({ 'rsvp:recB': 'needs-attention' }).done, 3);
    assert.equal(read({ 'rsvp:recB': 'check' }).done, 3);
    assert.equal(read({ 'rsvp:recD': 'no-action' }).status, 'complete', 'a host can settle it for them');
    assert.equal(read({ 'rsvp:invite-9': 'gtg' }).status, 'complete', 'also from before they joined');
});

test('games add to what is done and to the total, but only once something is on the plan', () => {
    const read = (items, done, games) => calculatePlanCompletion(items, new Set(done), null, [], games);
    assert.deepEqual([read(['a', 'b'], ['a'], 2)].map(({ done, total, percent, counts }) => [done, total, percent, counts.games]), [[3, 4, 75, { done: 2, total: 2 }]]);
    assert.equal(read(['a'], [], 50).status, 'in-progress', 'playing never settles the rest');
    assert.equal(read(['a'], ['a'], 5).status, 'complete');
    assert.equal(read([], [], 5).status, 'empty');
});

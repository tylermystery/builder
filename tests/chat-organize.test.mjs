import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chosenTaskFields, describeMerge, nestedTasks, planMerge, quickDates, sameValue, subTaskProgress, subTasksByParent, taskNameFor } from '../utils/chatOrganize.mjs';

const chat = (key, extra) => ({ key, kind: 'chat', name: key, messageId: key, taskId: null, done: false, guests: false, shared: false, ...extra });
const work = (id, extra) => ({ key: `task:${id}`, kind: 'task', name: id, messageId: null, taskId: id, done: false, guests: false, shared: false, ...extra });
const task = (id, ParentTask, Status = 'pending') => ({ id, fields: { Name: id, Status, ...(ParentTask && { ParentTask: [ParentTask] }) } });

test('chats merged under a chat become replies, tasks under a task sub-tasks', () => {
    assert.deepEqual(planMerge([chat('a'), chat('b'), chat('c')], ['a']), { steps: [{ do: 'reply', key: 'b', parent: 'a' }, { do: 'reply', key: 'c', parent: 'a' }], becomeTasks: [], detach: [], reopen: [] });
    assert.deepEqual(planMerge([work('t'), work('u'), chat('c')], ['task:t']).steps, [{ do: 'sub-task', key: 'task:u', parent: 'task:t' }, { do: 'reply', key: 'c', parent: 'task:t' }]);
});

test('with several parents, each of the others goes where it was put, or under the first', () => {
    const plan = planMerge([chat('a'), chat('b'), chat('c'), chat('d')], ['a', 'b'], { c: 'b', d: 'gone' });
    assert.deepEqual(plan.steps.map(({ key, parent }) => `${key}>${parent}`), ['c>b', 'd>a']);
});

test('there is nothing to merge without a parent, or with nothing but parents', () => {
    assert.equal(planMerge([chat('a'), chat('b')], []), null);
    assert.equal(planMerge([chat('a'), chat('b')], ['a', 'b']), null);
    assert.equal(planMerge([chat('a'), chat('b')], ['elsewhere']), null);
});

test('a chat that gets a task under it becomes a task; one with only chats under it does not', () => {
    assert.deepEqual(planMerge([chat('a'), work('t'), chat('b')], ['a', 'b']).becomeTasks, ['a']);
    assert.deepEqual(planMerge([chat('a'), chat('b')], ['a']).becomeTasks, []);
});

test('merging a task under its own sub-task turns them round instead of going in a circle', () => {
    const parents = { child: 'top', grandchild: 'child' };
    const plan = planMerge([work('top'), work('grandchild')], ['task:grandchild'], {}, id => parents[id] || null);
    assert.deepEqual(plan.detach, ['task:grandchild']);
    assert.deepEqual(planMerge([work('top'), work('other')], ['task:top'], {}, id => parents[id] || null).detach, []);
});

test('a resolved chat opens again when something unfinished goes under it', () => {
    assert.deepEqual(planMerge([chat('a', { done: true }), chat('b')], ['a']).reopen, ['a']);
    assert.deepEqual(planMerge([chat('a', { done: true }), chat('b', { done: true })], ['a']).reopen, []);
});

test('what merging does is said before it is done, and so is who will see more', () => {
    const entries = [chat('Food', { guests: true }), chat('Secret'), work('Book')];
    const { text, notes } = describeMerge(entries, planMerge(entries, ['Food']));
    assert.equal(text, '1 task becomes a sub-task and 1 chat becomes a reply.');
    assert.deepEqual(notes, ['“Food” becomes a task, so it can have sub-tasks.', 'Guests can see “Food”, so they will see what goes under it.']);
    const open = [chat('A', { guests: true }), chat('B', { guests: true })];
    assert.deepEqual(describeMerge(open, planMerge(open, ['A'])).notes, []);
});

test('progress counts sub-tasks, leaving out archived ones unless they are all there is', () => {
    assert.equal(subTaskProgress([]), null);
    assert.deepEqual(subTaskProgress([task('a', 'p', 'completed'), task('b', 'p'), task('c', 'p', 'archived')]), { done: 1, total: 2 });
    assert.deepEqual(subTaskProgress([task('c', 'p', 'archived')]), { done: 1, total: 1 });
});

test('no task is ever lost from the list, whatever its parent is', () => {
    const tasks = [task('p'), task('a', 'p'), task('b', 'gone'), task('x', 'y'), task('y', 'x'), task('self', 'self')];
    assert.deepEqual([...subTasksByParent(tasks)].map(([id, list]) => [id, list.map(t => t.id)]), [['p', ['a']]]);
    const inside = new Set([...nestedTasks(tasks).values()].flat().map(t => t.id));
    assert.deepEqual(tasks.filter(t => !inside.has(t.id)).map(t => t.id), ['p', 'b', 'x', 'y', 'self']);
});

test('an unfinished sub-task of a finished task is listed by itself', () => {
    assert.deepEqual(nestedTasks([task('p', null, 'completed'), task('a', 'p'), task('b', 'p', 'completed')]).get('p').map(t => t.id), ['b']);
});

test('only what was chosen is saved on a task', () => {
    const choices = { status: 'in_progress', due: '', priority: 'none' };
    assert.deepEqual(chosenTaskFields(choices, new Set()), {});
    assert.deepEqual(chosenTaskFields(choices, new Set(['status'])), { Status: 'in_progress' });
    assert.deepEqual(chosenTaskFields(choices, new Set(['due', 'priority'])), { DueDate: null, Priority: null });
    assert.deepEqual(chosenTaskFields({ due: '2027-01-08', time: '15:30' }, new Set(['due'])), { DueDate: '2027-01-08' }, 'each task keeps its own time');
    assert.deepEqual(chosenTaskFields({ due: '2027-01-08', time: '15:30' }, new Set(['due', 'time'])), { DueDate: '2027-01-08', DueTime: '15:30' });
    assert.deepEqual(chosenTaskFields({ status: 'nonsense', due: 'soon', priority: 'high' }, new Set(['status', 'due', 'priority'])), { DueDate: null, Priority: 'high' });
});

test('names and dates', () => {
    assert.equal(taskNameFor('\n  Book it \nfor six'), 'Book it');
    assert.equal(taskNameFor('x'.repeat(200)).length, 100);
    assert.equal(taskNameFor(''), '');
    assert.deepEqual(quickDates(new Date(2026, 11, 30, 23, 30)).map(d => `${d.label} ${d.value}`), ['Today 2026-12-30', 'Tomorrow 2026-12-31', 'Friday 2027-01-01', 'In a week 2027-01-06']);
    assert.deepEqual(quickDates(new Date(2026, 11, 31)).map(d => d.label), ['Today', 'Tomorrow', 'In a week'], 'Friday is tomorrow');
    assert.equal(sameValue(['a', 'a']), 'a');
    assert.equal(sameValue(['a', 'b']), undefined);
});

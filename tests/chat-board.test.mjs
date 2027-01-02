import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { applyDrop, cardFor, dropDone, dropHint, isAbout, itemCounts, matchesSearch, orderChanges, planCards, planDrop, savedItems } from '../utils/chatBoard.mjs';
import { contentForTask } from '../utils/taskDiscussion.js';
import { createChatFinishedHandler, withFinishedChats } from '../netlify/functions/chat-finished.mjs';

const message = (id, Content, min, fields = {}) => ({ id, createdTime: `2027-01-01T10:${String(min).padStart(2, '0')}:00Z`, fields: { Content, SenderID: 'u2', SenderName: 'Sam', ...fields } });
const task = (id, Name, Order, fields = {}) => ({ id, createdTime: '2027-01-01T09:00:00Z', fields: { Name, Status: 'pending', Order, ...fields } });
const plan = (id, parts) => ({ id, name: id === 'A' ? 'Beach' : 'Wedding', messages: [], tasks: [], links: {}, resolved: {}, shared: new Set(), ...parts });
const two = () => new Map([
    ['A', plan('A', {
        messages: [message('boats', 'Who books the boats?', 1), message('ido', 'I can', 5, { ParentMessageID: 'boats' }), message('lunch', 'Lunch ideas', 3), message('late', 'Cups?', 2), message('talk', '[TASK:t1] Task: Book', 1), message('said', 'Booked half', 4, { ParentMessageID: 'talk' })],
        tasks: [task('t1', 'Book the captain', 1), task('t2', 'Call them', 2, { ParentTask: ['t1'] }), task('t3', 'Buy ice', 3), task('t4', 'Pack', 4)], links: { late: 't3' }, resolved: {}
    })],
    ['B', plan('B', { messages: [message('flowers', 'Flowers?', 1), message('cake', 'Cake tasting', 2)], tasks: [task('w1', 'Send invites', 1), task('w2', 'Hire band', 2)], shared: new Set(['flowers']) })]
]);
const item = (planId, key) => ({ planId, key });
const names = cards => cards.map(card => card.name);

test('a plan’s cards: tasks in order with sub-tasks inside, chats latest first, each conversation once', () => {
    const { tasks, chats } = planCards(two().get('A'));
    assert.deepEqual(names(tasks), ['Book the captain', 'Buy ice', 'Pack']);
    assert.deepEqual(names(tasks[0].subTasks), ['Call them']);
    assert.deepEqual(tasks[0].progress, { done: 0, total: 1 });
    assert.equal(tasks[0].replyCount, 1);
    assert.equal(tasks[0].messageId, null, 'its thread was not a chat someone wrote');
    assert.equal(tasks[1].messageId, 'late', 'a chat that is a task is shown as the task');
    assert.deepEqual(names(chats), ['Who books the boats?', 'Lunch ideas']);
    assert.equal(chats[0].replyCount, 1);
});

test('dropping on a card merges under it, by what both are', () => {
    const plans = two();
    const chatOnChat = planDrop(plans, [item('A', 'lunch')], { planId: 'A', under: 'boats' });
    assert.equal(dropHint(chatOnChat), 'Put under “Who books the boats?”');
    assert.equal(applyDrop(plans, chatOnChat).get('A').messages.find(m => m.id === 'lunch').fields.ParentMessageID, 'boats');
    const taskOnChat = planDrop(plans, [item('A', 'task:t3')], { planId: 'A', under: 'boats' });
    assert.match(dropHint(taskOnChat), /which becomes a task/);
    const after = planCards(applyDrop(plans, taskOnChat).get('A'));
    const made = after.tasks.find(card => card.name === 'Who books the boats?');
    assert.deepEqual(names(made.subTasks), ['Buy ice']);
    assert.ok(!after.chats.some(card => card.key === 'boats'));
    assert.equal(planCards(plans.get('A')).chats.length, 2, 'the plans given are not changed');
});

test('a drop on a card in another plan moves there and merges, with sub-tasks and replies going along', () => {
    const plans = two();
    const op = planDrop(plans, [item('A', 'task:t1'), item('A', 'task:t2'), item('A', 'boats')], { planId: 'B', under: 'task:w1' });
    assert.deepEqual(op.entries.map(entry => entry.key), ['task:t1', 'boats'], 'the sub-task goes with its task');
    assert.deepEqual(op.entries[0].takes, ['t1', 't2']);
    assert.equal(dropDone(op), 'Moved 1 chat and 1 task to Wedding, under “Send invites”.');
    const next = applyDrop(plans, op);
    const top = planCards(next.get('B')).tasks.find(card => card.taskId === 'w1');
    assert.deepEqual(names(top.subTasks), ['Book the captain']);
    assert.deepEqual(names(top.subTasks[0].subTasks), ['Call them']);
    assert.equal(top.subTasks[0].replyCount, 1);
    assert.equal(top.replyCount, 2, 'the chat and its reply');
    assert.deepEqual(names(planCards(next.get('A')).tasks), ['Buy ice', 'Pack']);
});

test('dropping between cards moves: order, out of a task, into another plan, and a chat becomes a task there', () => {
    const plans = two();
    const first = planDrop(plans, [item('A', 'task:t4')], { planId: 'A', section: 'tasks', parent: null, before: 't1' });
    assert.deepEqual(names(planCards(applyDrop(plans, first).get('A')).tasks), ['Pack', 'Book the captain', 'Buy ice']);
    const out = planDrop(plans, [item('A', 'task:t2')], { planId: 'A', section: 'tasks', parent: null, before: null });
    assert.equal(dropHint(out), 'Make it its own task');
    assert.deepEqual(names(planCards(applyDrop(plans, out).get('A')).tasks).at(-1), 'Call them');
    const across = planDrop(plans, [item('A', 'task:t3')], { planId: 'B', section: 'tasks', parent: null, before: 'w2' });
    assert.deepEqual(names(planCards(applyDrop(plans, across).get('B')).tasks), ['Send invites', 'Buy ice', 'Hire band']);
    const made = planDrop(plans, [item('A', 'lunch')], { planId: 'B', section: 'tasks', parent: null, before: 'w1' });
    assert.equal(dropHint(made), 'Move to Wedding and make it a task');
    assert.deepEqual(names(planCards(applyDrop(plans, made).get('B')).tasks), ['Lunch ideas', 'Send invites', 'Hire band']);
    const chat = planDrop(plans, [item('A', 'boats')], { planId: 'B', section: 'chats' });
    assert.deepEqual(names(planCards(applyDrop(plans, chat).get('B')).chats), ['Who books the boats?', 'Cake tasting', 'Flowers?']);
});

test('tasks are grouped by priority with “Not prioritized” before low, and a drop in a group sets it', () => {
    const plans = two();
    const of = (id, tasks) => plans.set(id, { ...plans.get(id), tasks });
    of('A', [task('t1', 'Low one', 1, { Priority: 'low' }), task('t2', 'Nobody said', 2), task('t3', 'High one', 9, { Priority: 'High' }), task('t4', 'Medium one', 3, { Priority: 'medium' }), task('t5', 'High two', 10, { Priority: 'high' })]);
    assert.deepEqual(names(planCards(plans.get('A')).tasks), ['High one', 'High two', 'Medium one', 'Nobody said', 'Low one']);
    const up = planDrop(plans, [item('A', 'task:t1')], { planId: 'A', section: 'tasks', parent: null, before: 't5', priority: 'high' });
    assert.equal(dropHint(up), 'Change to: High priority');
    assert.equal(dropDone(up), 'Changed “Low one” to: High priority.');
    assert.deepEqual(names(planCards(applyDrop(plans, up).get('A')).tasks), ['High one', 'Low one', 'High two', 'Medium one', 'Nobody said']);
    const empty = planDrop(plans, [item('A', 'task:t3')], { planId: 'A', section: 'tasks', parent: null, before: null, priority: null });
    assert.equal(dropHint(empty), 'Change to: Not prioritized');
    assert.deepEqual(names(planCards(applyDrop(plans, empty).get('A')).tasks), ['High two', 'Medium one', 'Nobody said', 'High one', 'Low one']);
    assert.equal(planDrop(plans, [item('A', 'task:t5')], { planId: 'A', section: 'tasks', parent: null, before: null, priority: 'high' }), null, 'it is there already');
    const across = planDrop(plans, [item('A', 'task:t2'), item('A', 'boats')], { planId: 'B', section: 'tasks', parent: null, before: null, priority: 'low' });
    assert.equal(dropHint(across), 'Move to Wedding and make tasks, low priority');
    assert.deepEqual(planCards(applyDrop(plans, across).get('B')).tasks.slice(-2).map(card => [card.name, card.task.fields.Priority]), [['Nobody said', 'low'], ['Who books the boats?', 'low']]);
    const kept = planDrop(plans, [item('A', 'task:t3')], { planId: 'B', section: 'tasks' });
    assert.equal(dropHint(kept), 'Move to Wedding');
    assert.equal(planCards(applyDrop(plans, kept).get('B')).tasks[0].name, 'High one', 'without a group it keeps its own');
});

test('sub-tasks keep their priority when it fits where they are put', () => {
    const plans = two();
    plans.set('A', { ...plans.get('A'), tasks: [task('t1', 'Top', 1), ...[['a', 'high'], ['b', 'medium'], ['c', 'medium'], ['d', 'low']].map(([id, Priority], n) => task(id, id, n + 1, { Priority, ParentTask: ['t1'] }))] });
    const subs = op => planCards(applyDrop(plans, op).get('A')).tasks[0].subTasks.map(card => `${card.name}:${card.task.fields.Priority}`).join(' ');
    const put = (id, before) => planDrop(plans, [item('A', `task:${id}`)], { planId: 'A', section: 'tasks', parent: 't1', before });
    assert.equal(subs(put('c', 'b')), 'a:high c:medium b:medium d:low');
    assert.equal(subs(put('d', 'b')), 'a:high d:medium b:medium c:medium');
    assert.equal(subs(put('b', 'd')), 'a:high c:medium b:medium d:low');
});

test('dropping on one of the plan’s items links it, with the chat it was made from, and moves it there first', () => {
    const plans = two();
    plans.set('A', { ...plans.get('A'), items: [{ id: 'recKayaks11111', name: 'Kayaks' }, { id: 'manual-1', name: 'Cake' }] });
    plans.set('B', { ...plans.get('B'), items: [{ id: 'recBand1111111', name: 'The band' }] });
    const chat = planDrop(plans, [item('A', 'lunch')], { planId: 'A', item: 'manual-1' });
    assert.equal(dropHint(chat), 'Put with “Cake”');
    let after = applyDrop(plans, chat);
    assert.match(after.get('A').messages.find(m => m.id === 'lunch').fields.Content, /^\[PLAN_COMMENT:item:manual-1\] Lunch ideas$/);
    assert.equal(planCards(after.get('A')).byKey.get('lunch').itemId, 'manual-1');
    assert.equal(planDrop(after, [item('A', 'lunch')], { planId: 'A', item: 'manual-1' }), null, 'it is there already');
    const off = planDrop(after, [item('A', 'lunch')], { planId: 'A', item: null });
    assert.deepEqual([dropHint(off), dropDone(off)], ['Take off its item', 'Took “Lunch ideas” off its item.']);
    assert.equal(planCards(applyDrop(after, off).get('A')).byKey.get('lunch').itemId, null);
    after = applyDrop(plans, planDrop(plans, [item('A', 'task:t3')], { planId: 'A', item: 'recKayaks11111' }));
    assert.deepEqual(after.get('A').messages.find(m => m.id === 'late').fields['Item Link'], ['recKayaks11111'], 'the chat it was made from too');
    const sub = applyDrop(plans, planDrop(plans, [item('A', 'task:t2')], { planId: 'A', item: 'recKayaks11111' })).get('A');
    assert.deepEqual(sub.tasks.find(each => each.id === 't2').fields.ParentTask, ['t1'], 'a sub-task stays where it is');
    assert.deepEqual([isAbout(planCards(sub).tasks[0], 'recKayaks11111'), isAbout(planCards(sub).tasks[1], 'recKayaks11111')], [true, false]);
    assert.deepEqual([itemCounts(sub).get('recKayaks11111'), itemCounts(sub).get(null)], [1, 5]);
    const across = planDrop(plans, [item('A', 'task:t3')], { planId: 'B', item: 'recBand1111111' });
    assert.equal(dropDone(across), 'Moved “Buy ice” to Wedding, about “The band”.');
    assert.equal(planCards(applyDrop(plans, across).get('B')).byKey.get('task:t3').itemId, 'recBand1111111');
    assert.equal(planDrop(plans, [item('A', 'lunch')], { planId: 'B', item: 'manual-1' }), null, 'not an item of that plan');
    assert.deepEqual(savedItems({ lockedInItems: { a: {}, x: {} }, ideasItems: { 'manual-1': {}, a: {} }, archivedItems: ['x'], aiRecords: { 'manual-1': { fields: { Name: 'Cake' } } } }, id => (id === 'a' ? 'Boat' : null)),
        [{ id: 'a', name: 'Boat' }, { id: 'manual-1', name: 'Cake' }]);
});

test('a finished chat stays finished in the plan it moves to', () => {
    const plans = two();
    plans.set('A', { ...plans.get('A'), resolved: { lunch: { at: 'x' } } });
    const op = planDrop(plans, [item('A', 'lunch')], { planId: 'B', section: 'chats' });
    assert.equal(planCards(applyDrop(plans, op).get('B')).byKey.get('lunch').done, true);
});

test('a reply can be taken out, or put under something else', () => {
    const plans = two();
    assert.equal(cardFor(plans.get('A'), 'reply:ido').homeKey, 'boats');
    assert.equal(cardFor(plans.get('A'), 'reply:boats'), null);
    const out = planDrop(plans, [item('A', 'reply:ido')], { planId: 'A', section: 'chats' });
    assert.equal(dropHint(out), 'Make it its own chat');
    assert.ok(planCards(applyDrop(plans, out).get('A')).byKey.has('ido'));
    assert.equal(planDrop(plans, [item('A', 'reply:ido')], { planId: 'A', under: 'boats' }), null, 'it is there already');
    const away = planDrop(plans, [item('A', 'reply:ido')], { planId: 'B', under: 'cake' });
    assert.equal(planCards(applyDrop(plans, away).get('B')).byKey.get('cake').replyCount, 1);
});

test('drops that change nothing, or go round in a circle, do nothing', () => {
    const plans = two();
    const none = (key, target) => assert.equal(planDrop(plans, [item('A', key)], { planId: 'A', ...target }), null);
    none('boats', { under: 'boats' });
    none('boats', { section: 'chats' });
    none('task:t1', { under: 'task:t2' });
    none('task:t1', { section: 'tasks', parent: 't2' });
    none('task:t2', { under: 'task:t1' });
    none('task:t3', { section: 'tasks', parent: null, before: 't4' });
    none('task:t3', { section: 'chats' });
    none('gone', { section: 'chats' });
});

test('guests are asked about only when they would start seeing something', () => {
    const plans = two();
    assert.deepEqual(planDrop(plans, [item('A', 'lunch')], { planId: 'B', under: 'flowers' }).exposes, ['Lunch ideas']);
    assert.deepEqual(planDrop(plans, [item('A', 'lunch')], { planId: 'B', under: 'cake' }).exposes, []);
    assert.deepEqual(planDrop(plans, [item('B', 'cake')], { planId: 'B', under: 'flowers' }).exposes, ['Cake tasting']);
    plans.set('A', { ...plans.get('A'), shared: new Set(['lunch', 'boats']) });
    assert.deepEqual(planDrop(plans, [item('A', 'lunch')], { planId: 'A', under: 'boats' }).exposes, [], 'they see it already');
    assert.equal(planDrop(plans, [item('A', 'lunch')], { planId: 'B', under: 'flowers' }).exposes.length, 1, 'the other plan has other guests');
});

test('orders: only what has to change is saved', () => {
    const list = [task('a', 'a', 10), task('b', 'b', 20), task('c', 'c', 21)];
    assert.deepEqual(orderChanges(list, ['x'], 'b'), [{ taskId: 'x', order: 11 }]);
    assert.deepEqual(orderChanges(list, ['x']), [{ taskId: 'x', order: 22 }]);
    assert.deepEqual(orderChanges(list, ['x'], 'c').map(({ taskId, order }) => `${taskId}${order}`), ['a1', 'b2', 'x3', 'c4']);
    assert.deepEqual(orderChanges([task('a', 'a'), task('b', 'b')], ['x'], 'b').map(({ taskId, order }) => `${taskId}${order}`), ['a1', 'x2', 'b3']);
});

test('search looks in the names, the conversation, the people and what is under it', () => {
    const { tasks } = planCards(two().get('A'));
    assert.ok(matchesSearch(tasks[0], 'call'));
    assert.ok(matchesSearch(tasks[0], 'booked HALF'));
    assert.ok(matchesSearch(tasks[1], 'lee ice', () => ['Lee']));
    assert.ok(!matchesSearch(tasks[1], 'boats'));
});

test('a message says which task it is, and keeps its item', () => {
    assert.equal(contentForTask('Hi', 'rec1'), '[CHAT_TASK:rec1] Hi');
    assert.equal(contentForTask('[PLAN_COMMENT:item:manual-1] [CHAT_TASK:rec1] Hi', null), '[PLAN_COMMENT:item:manual-1] Hi');
    assert.equal(contentForTask('[PLAN_COMMENT:item:manual-1] Hi', 'rec2'), '[PLAN_COMMENT:item:manual-1] [CHAT_TASK:rec2] Hi');
});

test('finishing chats in another plan changes only them, and only for its collaborators', async () => {
    const PLAN = 'recPlanAAAAAAAAAA', CHAT = 'recChatAAAAAAAAAA', ME = 'recMeAAAAAAAAAAAA';
    const data = { items: [1], eventDetails: { eventName: 'X', _resolvedChatThreads: { old: { by: 'a' } } } };
    assert.deepEqual(withFinishedChats(data, [CHAT], true, { by: ME }), { items: [1], eventDetails: { eventName: 'X', _resolvedChatThreads: { old: { by: 'a' }, [CHAT]: { by: ME } } } });
    assert.deepEqual(withFinishedChats(data, ['old'], false).eventDetails._resolvedChatThreads, {});
    process.env.JWT_SECRET ||= 'test-secret';
    const token = jwt.sign({ userId: ME, name: 'Me' }, process.env.JWT_SECRET);
    let saved;
    const handler = allowed => createChatFinishedHandler({ getPool: () => null, save: async (request, pool, options) => {
        assert.equal(options.requireEditor, true);
        if (!allowed) return Response.json({ error: 'no' }, { status: 403 });
        saved = { ...await request.json(), stored: JSON.parse(options.edit({ 'Items with Variations': JSON.stringify(data) })['Items with Variations']) };
        return Response.json({});
    } });
    const ask = (body, signedIn = true, allowed = true) => handler(allowed)(new Request('http://x/api/chat-finished', { method: 'POST', headers: signedIn ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }));
    assert.equal((await ask({ planId: PLAN, messageIds: [CHAT], done: true }, false)).status, 401);
    for (const bad of [{}, { planId: PLAN, messageIds: [], done: true }, { planId: PLAN, messageIds: ['x'], done: true }, { planId: PLAN, messageIds: [CHAT] }]) assert.equal((await ask(bad)).status, 400);
    assert.equal((await ask({ planId: PLAN, messageIds: [CHAT], done: true }, true, false)).status, 403);
    assert.equal((await ask({ planId: PLAN, messageIds: [CHAT], done: true, operationId: 'op' })).status, 200);
    assert.equal(saved.record, PLAN);
    assert.equal(saved.operationId, 'op');
    assert.equal(saved.stored.eventDetails._resolvedChatThreads[CHAT].by, ME);
    assert.equal(saved.stored.eventDetails.eventName, 'X');
});

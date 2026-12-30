const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function harness() {
    const listeners = {};
    const state = {
        session: { id: 'plan-a' },
        tasks: { all: new Map(), byProject: new Map() },
        eventDetails: { combined: new Map() }
    };
    let saves = 0;
    const target = { addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); }, dispatchEvent: (e) => (listeners[e.type] || []).forEach(fn => fn(e)) };
    const context = vm.createContext({ workDone: what => (globalThis.workDoneCalls ||= []).push(what),
        state, window: target, document: target, setTimeout, clearTimeout,
        getProjectTaskLoadState: () => ({ loaded: !!state.__tasksLoaded }),
        isPlanReadOnly: () => false, cannotEditPlan: () => false, isPlanGuest: () => !!state.__guest,
        CustomEvent: class { constructor(type, options = {}) { this.type = type; this.detail = options.detail; } },
        taskMessageId: content => String(content).replace(/^\[PLAN_COMMENT:item:[^\]]+\]\s*/, '').match(/^\[TASK:([^\]]+)\]\s*/)?.[1] || null
    });
    vm.runInContext(fs.readFileSync('utils/openConversations.js', 'utf8').replace(/^import .*;\n/gm, '').replace(/^export /gm, ''), context);
    const run = code => vm.runInContext(code, context);
    run('initOpenConversations({ triggerSave: () => { globalThis.__saves = (globalThis.__saves || 0) + 1; } })');
    const load = records => target.dispatchEvent(new context.CustomEvent('plan-messages-loaded', { detail: { sessionId: 'plan-a', records } }));
    return { state, run, load, context };
}

const msg = (id, fields = {}) => ({ id, fields: { SenderID: 'u1', Content: 'hi', ...fields } });

test('counts unresolved top-level chats and open tasks for the plan and each item', () => {
    const { state, run, load } = harness();
    state.tasks.byProject.set('plan-a', [
        { id: 't1', fields: { Status: 'pending', LinkedItem: ['recA'] } },
        { id: 't2', fields: { Status: 'completed', LinkedItem: ['recA'] } },
        { id: 't3', fields: { Status: 'in_progress', LinkedItem: [] } },
        { id: 't4', fields: { Status: 'blocked', LinkedItem: ['recA', 'recB'], SourceCommentId: 'm5' } }
    ]);
    state.eventDetails.combined.set('_commentTaskLinks', { m4: 't2' });
    load([
        msg('m1'),                                                      // plan chat
        msg('m2', { 'Item Link': ['recA'] }),                           // item chat
        msg('m3', { ParentMessageID: 'm2', 'Item Link': ['recA'] }),     // reply: not a thread
        msg('m4', { 'Item Link': ['recA'] }),                           // linked to a task
        msg('m5', { Content: '[PLAN_COMMENT:item:custom-1] x' }),       // task source comment
        msg('m6', { Content: '[PLAN_COMMENT:item:custom-1] y' }),       // custom item chat
        msg('m7', { IsDeleted: true }),
        msg('m8', { SenderID: 'system', Content: '{}' }),
        msg('m9', { Content: '[TASK:t1] discussion' })
    ]);
    const { plan, byItem } = run('getOpenConversationCounts()');
    assert.equal(plan.chats, 3);   // m1, m2, m6
    assert.equal(plan.tasks, 3);   // t1, t3, t4
    assert.equal(plan.total, 6);
    assert.equal(byItem.get('recA').chats, 1);
    assert.equal(byItem.get('recA').tasks, 2);
    assert.equal(byItem.get('recB').total, 1);
    assert.equal(byItem.get('custom-1').chats, 1);
    // A task linked to two options in a group counts once.
    assert.equal(run("getOpenCountsForItems(['recA', 'recB']).tasks"), 2);
});

test('resolving a thread removes it from the counts, persists, and can be reopened', () => {
    const { state, run, load } = harness();
    load([msg('m1'), msg('m2', { 'Item Link': ['recA'] })]);
    run("setThreadResolved('m2', true, { id: 'u1', name: 'Ann' })");
    assert.deepEqual({ ...globalThis.workDoneCalls.at(-1), name: undefined }, { kind: 'chat', how: 'resolved', name: undefined });
    assert.equal(run('getOpenConversationCounts().plan.chats'), 1);
    assert.equal(run("getOpenConversationCounts().byItem.get('recA').chats"), 0);
    assert.equal(state.eventDetails.combined.get('_resolvedChatThreads').m2.byName, 'Ann');
    assert.equal(run('globalThis.__saves'), 1);
    run("setThreadResolved('m2', false)");
    assert.equal(run('getOpenConversationCounts().plan.chats'), 2);
});

test('completion uses saved task and thread statuses, counting converted threads only as tasks', () => {
    const { state, run, load } = harness();
    const task = { id: 't1', fields: { Status: 'pending', SourceCommentId: 'reply' } };
    state.tasks.byProject.set('plan-a', [task]);
    state.eventDetails.combined.set('_resolvedChatThreads', { standalone: true });
    load([
        msg('item-thread', { Content: '[PLAN_COMMENT:item:custom-venue] Check the sound' }),
        msg('reply', { ParentMessageID: 'item-thread' }),
        msg('standalone'),
        msg('deleted', { IsDeleted: true }),
        msg('automatic', { SenderID: 'system' })
    ]);
    assert.equal(run('getPlanConversationStatuses().ready'), false);
    state.__tasksLoaded = true;

    const initial = run('getPlanConversationStatuses()');
    assert.equal(initial.ready, true);
    assert.equal(initial.entries.length, 2);
    assert.equal(initial.entries[0].type, 'tasks');
    assert.equal(initial.entries[0].done, false);
    assert.deepEqual([...initial.entries[0].itemIds], ['custom-venue']);
    assert.equal(initial.entries[1].type, 'chats');
    assert.equal(initial.entries[1].done, true);

    state.tasks.all.set('t1', { ...task, fields: { ...task.fields, Status: 'completed', LinkedItem: ['new-venue'] } });
    run("setThreadResolved('standalone', false)");
    const updated = run('getPlanConversationStatuses()').entries;
    assert.equal(updated[0].done, true);
    assert.deepEqual([...updated[0].itemIds], ['new-venue']);
    assert.equal(updated[1].done, false);
    state.tasks.all.set('t1', { ...task, fields: { ...task.fields, Status: 'archived' } });
    assert.equal(run('getOpenConversationCounts().plan.tasks'), 0);
    assert.equal(run('getOpenConversationCounts().plan.chats'), 1);
    assert.equal(run('getPlanConversationStatuses().entries.length'), 1);
    state.session.id = 'plan-b';
    assert.equal(run('getPlanConversationStatuses().ready'), false);
});

test('a guest’s status counts the chats they can see, never tasks', () => {
    const { state, run, load } = harness();
    const task = (id, Status, fields = {}) => ({ id, fields: { Status, LinkedItem: ['recA'], ...fields } });
    state.tasks.byProject.set('plan-a', [task('t1', 'pending', { SourceCommentId: 'became-task' }), task('t2', 'completed', { SourceCommentId: 'task-done' }), task('t3', 'pending')]);
    state.eventDetails.combined.set('_resolvedChatThreads', { resolved: true });
    state.__tasksLoaded = true;
    load([msg('became-task'), msg('task-done'), msg('resolved'), msg('open', { 'Item Link': ['recA'] }), msg('reply', { ParentMessageID: 'open' })]);
    const status = () => [...run('getPlanConversationStatuses()').entries].map(e => [e.type, e.done]);
    assert.deepEqual(status(), [['tasks', false], ['tasks', true], ['tasks', false], ['chats', true], ['chats', false]]);
    state.__guest = true;
    assert.deepEqual(status(), [['chats', false], ['chats', true], ['chats', true], ['chats', false]]);
});

test('ignores messages loaded for another plan', () => {
    const { run, context } = harness();
    run("window.dispatchEvent(new CustomEvent('plan-messages-loaded', { detail: { sessionId: 'plan-b', records: [{ id: 'x', fields: { SenderID: 'u', Content: 'hi' } }] } }))");
    assert.equal(run('getOpenConversationCounts().plan.chats'), 0);
});

test('snapshot is only produced once messages and tasks are loaded, and falls back to the saved one', () => {
    const { state, run, load } = harness();
    state.session.openConversationsSnapshot = { chats: 4, tasks: 1, total: 5 };
    assert.equal(run('getOpenConversationSnapshot()'), null);
    assert.equal(run('getOpenConversationSnapshotForSave()').total, 5); // keeps the saved one
    load([msg('m1')]);
    assert.equal(run('getOpenConversationSnapshot()'), null);            // tasks not loaded yet
    state.__tasksLoaded = true;
    const fresh = run('getOpenConversationSnapshotForSave()');
    assert.equal(fresh.chats, 1);
    assert.equal(fresh.total, 1);
    assert.equal(state.session.openConversationsSnapshot.total, 1);
});

test('reads saved snapshots defensively', () => {
    const { run } = harness();
    assert.equal(run('readSavedOpenConversations({})'), null);
    assert.equal(run("readSavedOpenConversations({ openConversations: 'x' })"), null);
    assert.equal(run("readSavedOpenConversations({ openConversations: { chats: 2, tasks: '3' } }).total"), 5);
});

test('a chat turned into a task counts once, even when the task came from a reply', () => {
    const { state, run, load } = harness();
    state.tasks.byProject.set('plan-a', [{ id: 't1', fields: { Status: 'pending' } }]);
    state.eventDetails.combined.set('_commentTaskLinks', { r1: 't1' });
    load([msg('m1', { Content: 'Book the boat' }), msg('r1', { ParentMessageID: 'm1', Content: 'I will do it' })]);
    const { plan } = run('getOpenConversationCounts()');
    assert.equal(plan.chats, 0);
    assert.equal(plan.total, 1);
});

test('chats converted to tasks whose saved link is missing are recognised, and the link is repaired', async () => {
    const { state, run, load } = harness();
    state.session.user = { isAuthenticated: true };
    state.__tasksLoaded = true;
    const long = 'Call the venue about parking for the whole group and confirm the arrival time with them before Friday please ok';
    state.tasks.byProject.set('plan-a', [
        { id: 't1', createdTime: '2026-11-10T10:05:00Z', fields: { Name: 'Book the boat', Description: 'From comment by Ann: Book the boat', Status: 'pending' } },
        { id: 't2', createdTime: '2026-11-10T10:06:00Z', fields: { Name: long.slice(0, 100) + '...', Status: 'in_progress' } },
        { id: 't3', createdTime: '2026-11-10T10:07:00Z', fields: { Name: 'Unrelated task', Status: 'pending' } }
    ]);
    load([
        msg('m1', { Content: 'Book the boat', Timestamp: '2026-11-10T10:00:00Z' }),
        msg('m2', { Content: `[PLAN_COMMENT:item:custom-1] ${long}`, Timestamp: '2026-11-10T10:01:00Z' }),
        msg('m3', { Content: 'Still an open question', Timestamp: '2026-11-10T10:02:00Z' }),
        msg('m4', { Content: 'Book the boat', Timestamp: '2026-11-10T11:00:00Z' }) // posted after the task: not its source
    ]);
    const { plan } = run('getOpenConversationCounts()');
    assert.equal(plan.tasks, 3);
    assert.equal(plan.chats, 2); // m3 and m4
    assert.equal(plan.total, 5);
    await new Promise(r => setTimeout(r, 1700));
    const links = state.eventDetails.combined.get('_commentTaskLinks');
    assert.equal(links.m1, 't1');
    assert.equal(links.m2, 't2');
    assert.deepEqual(Array.from(state.tasks.byProject.get('plan-a').find(t => t.id === 't2')?.fields?.LinkedItem || []), ['custom-1']);
    assert.equal(run('globalThis.__saves'), 1);
});

test('tasks created from item chats inherit item association in open and task counts even without explicit LinkedItem', () => {
    const { state, run, load } = harness();
    state.tasks.byProject.set('plan-a', [
        { id: 'task-sec-1', fields: { Status: 'in_progress', Name: 'add security cameras' } },
        { id: 'task-sec-2', fields: { Status: 'in_progress', Name: 'refine egress paths' } },
        { id: 'task-sec-3', fields: { Status: 'pending', Name: 'signage', SourceCommentId: 'msg-reply-1' } },
        { id: 'task-sec-4', fields: { Status: 'pending', Name: 'regulation', SourceCommentId: 'msg-reply-2' } }
    ]);
    state.eventDetails.combined.set('_commentTaskLinks', {
        'msg-root-1': 'task-sec-1',
        'msg-root-2': 'task-sec-2'
    });
    load([
        // Thread 1: item root + reply
        msg('msg-root-1', { 'Item Link': ['recSecurityMeasures'], Content: 'add cameras' }),
        msg('msg-reply-eufy', { ParentMessageID: 'msg-root-1', Content: 'we do have more eufy available' }),
        // Thread 2: item root + 3 replies (2 became tasks, 1 open chat)
        msg('msg-root-2', { 'Item Link': ['recSecurityMeasures'], Content: 'refine egress' }),
        msg('msg-reply-outline', { ParentMessageID: 'msg-root-2', Content: 'Then next outline paths' }),
        msg('msg-reply-1', { ParentMessageID: 'msg-root-2', Content: 'And then also add signage' }),
        msg('msg-reply-2', { ParentMessageID: 'msg-root-2', Content: 'Automate regulation' }),
        // Unconverted open chats on the item
        msg('msg-open-1', { 'Item Link': ['recSecurityMeasures'], Content: 'Check night vision' }),
        msg('msg-open-2', { 'Item Link': ['recSecurityMeasures'], Content: 'Keycard access' })
    ]);
    const { byItem } = run('getOpenConversationCounts()');
    const secCounts = byItem.get('recSecurityMeasures');
    assert.equal(secCounts.chats, 2, '2 open chats on Security Measures');
    assert.equal(secCounts.tasks, 4, '4 open tasks on Security Measures');
    assert.equal(secCounts.total, 6, 'Total 6 open conversations on Security Measures');
});

test('plan messages for one item, newest first, skipping deleted and system messages', () => {
    const { run, load } = harness();
    load([
        msg('a', { 'Item Link': ['recA'], Timestamp: '2026-11-20T10:00:00Z' }),
        msg('b', { Content: '[PLAN_COMMENT:item:recA] custom link', Timestamp: '2026-11-20T11:00:00Z' }),
        msg('c', { 'Item Link': ['recA'], IsDeleted: true }),
        msg('d', { 'Item Link': ['recB'] }),
        msg('e', { 'Item Link': ['recA'], SenderID: 'system' })
    ]);
    assert.deepEqual(run("planMessagesForItem('recA').map(r => r.id)"), ['b', 'a']);
    assert.equal(run('planMessagesLoaded()'), true);
    assert.equal(run("getPlanMessage('d').id"), 'd');
});

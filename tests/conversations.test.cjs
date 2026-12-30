// One copy of the plan's messages behind every view, and the list of chats and tasks built from it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const load = (path) => fs.readFileSync(path, 'utf8').replace(/^import [\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const at = (min) => `2026-12-20T10:${String(min).padStart(2, '0')}:00Z`;
const msg = (id, min, fields = {}) => ({ id, fields: { SenderID: 'u1', SenderName: 'Sam', Content: id, Timestamp: at(min), ...fields } });

function harness(records, tasks = [], links = {}, community = []) {
    const listeners = {};
    const fired = [];
    const target = { addEventListener: (type, fn) => (listeners[type] ||= []).push(fn), dispatchEvent: (e) => { fired.push(e); (listeners[e.type] || []).forEach(fn => fn(e)); } };
    const state = {
        session: { id: 'plan-a', user: {} }, eventDetails: { combined: new Map([['_commentTaskLinks', links]]) },
        tasks: { all: new Map(tasks.map(t => [t.id, t])), byProject: new Map([['plan-a', tasks]]) }
    };
    const context = vm.createContext({ workDone: what => (globalThis.workDoneCalls ||= []).push(what),
        state, window: target, document: target, setTimeout, clearTimeout, getProjectTaskLoadState: () => ({ loaded: true }), isPlanReadOnly: () => false, cannotEditPlan: () => false,
        CustomEvent: class { constructor(type, o = {}) { this.type = type; this.detail = o.detail; } },
        getRecordById: (id) => ({ id }), communityCommentsForRecord: () => community
    });
    const run = (code) => vm.runInContext(code, context);
    ['utils/taskDiscussion.js', 'utils/openConversations.js'].forEach(f => run(load(f)));
    run(`{ ${load('components/collab/conversationList.js')}\n globalThis.itemConversations = itemConversations; globalThis.messageReplies = messageReplies; }`);
    run('initOpenConversations({})');
    target.dispatchEvent(new context.CustomEvent('plan-messages-loaded', { detail: { sessionId: 'plan-a', records } }));
    const json = (code) => JSON.parse(JSON.stringify(run(code)));
    return { state, run, json, fired, context };
}
const task = (id, extra = {}) => ({ id, fields: { Name: id, Status: 'pending', ProjectId: ['plan-a'], ...extra } });
const onItem = { 'Item Link': ['recA'] };

test('a task shares its chat’s conversation, and a change in one place reaches the other', () => {
    const t = task('t1');
    const h = harness([msg('chat', 1, { ...onItem, Reactions: '{"👍":["u2"]}' }), msg('reply', 2, { ParentMessageID: 'chat' }), msg('nested', 3, { ParentMessageID: 'reply' })], [t], { chat: 't1' });
    h.context.t = t;
    assert.equal(h.run('getTaskThread(t).root.id'), 'chat');
    assert.equal(h.run('getTaskThread(t).replyCount'), 2);
    assert.deepEqual(h.json("getPlanReplies('chat').map(r => r.id)"), ['reply', 'nested']);
    h.run("setPlanMessageReactions('chat', { '🔥': ['u1', 'u2'] })");
    assert.deepEqual(h.json("getTaskThread(t).root.fields.Reactions"), { '🔥': ['u1', 'u2'] });
    assert.equal(h.fired.filter(e => e.type === 'plan-message-reactions').length, 1);
    h.run("addPlanMessage({ id: 'new', fields: { ParentMessageID: 'chat', Content: 'x' } }); addPlanMessage({ id: 'new', fields: {} })");
    assert.equal(h.run('getTaskThread(t).replyCount'), 3, 'a sent reply is there at once, and only once');
    assert.equal(h.run("getMessageTask('chat').id"), 't1');
    assert.equal(h.run("getMessageTask('reply')"), null);
});

test('a deleted chat no longer carries its task, and messages of another plan are never used', () => {
    const t = task('t1');
    const h = harness([msg('chat', 1, { IsDeleted: true })], [t], { chat: 't1' });
    h.context.t = t;
    assert.equal(h.run('getTaskThread(t).root'), null);
    h.state.session.id = 'plan-b';
    assert.equal(h.run('getPlanMessages().length'), 0);
});

test('an item lists each chat or task once: open first, then the latest active', () => {
    const tasks = [task('t-chat'), task('t-reply'), task('t-own', { LinkedItem: ['recA'] }), task('t-done', { Status: 'completed' }), task('t-elsewhere', { LinkedItem: ['recB'] })];
    const h = harness([
        msg('chat', 1, onItem), msg('late reply', 30, { ParentMessageID: 'chat' }),
        msg('plain', 5, onItem), msg('thread', 6, onItem), msg('became task', 7, { ParentMessageID: 'thread' }),
        msg('finished', 20, onItem), msg('root', 9, { ...onItem, Content: '[TASK:t-own] Task: t-own' }), msg('shared', 3, onItem)
    ], tasks, { chat: 't-chat', 'became task': 't-reply', finished: 't-done' }, [
        { id: 1, author: 'Pat', text: 'Loved it', at: at(4), parentId: null, linkedMessageId: null },
        { id: 2, author: 'Lee', text: 'Same', at: at(8), parentId: 1 },
        { id: 3, author: 'Sam', text: 'shared', at: at(3), parentId: null, linkedMessageId: 'shared' }
    ]);
    assert.deepEqual(h.json("itemConversations('recA').map(e => [e.kind, e.id, e.done])"), [
        ['message', 'chat', false], ['task', 't-own', false], ['task', 't-reply', false], ['message', 'plain', false],
        ['ccomment', 'recA::1', false], ['message', 'shared', false], ['message', 'finished', true]
    ]);
    assert.equal(h.run("itemConversations('recA')[0].task.id"), 't-chat');
    assert.equal(h.run("messageReplies('chat')[0].text"), 'late reply');
});

test('a task’s own thread is told apart from a chat someone wrote', () => {
    const h = harness([]);
    assert.equal(h.run("isTaskRoot('[TASK:t1] Task: Book boats')"), true);
    assert.equal(h.run("isTaskRoot('[PLAN_COMMENT:item:x] [TASK:t1] Task: Book boats')"), true);
    assert.equal(h.run("isTaskRoot('[CHAT_TASK:t1] Task: a chat that moved')"), false);
    assert.equal(h.run("isTaskRoot('Task: just words')"), false);
});

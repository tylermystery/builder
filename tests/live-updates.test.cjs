// What one person changes reaches everyone in the plan: once, in a shape that can be trusted.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const load = (path) => fs.readFileSync(path, 'utf8').replace(/^import [\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const PLAN = 'recPlanA';
const msg = (id, fields = {}) => ({ id, createdTime: '2026-12-20T10:00:00Z', fields: { SenderID: 'u1', SenderName: 'Sam', Content: id, ...fields } });
const task = (id, extra = {}) => ({ id, fields: { Name: id, Status: 'pending', ProjectId: [PLAN], ...extra } });

/** Everyone on the plan's channel; `drop` cuts it. */
function network() {
    const channels = [];
    const sent = [];
    return { sent, connect() {
        const bound = {};
        const channel = { name: `presence-session-${PLAN}`, subscribed: false, bind: (name, fn) => (bound[name] ||= []).push(fn),
            fire: (name, data) => (bound[name] || []).forEach(fn => fn(data)),
            subscribe() { channel.subscribed = true; channel.fire('pusher:subscription_succeeded'); },
            trigger(name, data) { const copy = JSON.stringify(data); sent.push(JSON.parse(copy)); channels.filter(c => c !== channel && c.subscribed).forEach(c => c.fire(name, JSON.parse(copy))); return true; } };
        channels.push(channel);
        return channel;
    } };
}

function person(net, { records = [], tasks = [], user = 'me', stored = null, guest = false } = {}) {
    const listeners = {};
    const fired = [];
    const unread = [];
    const reads = [];
    const target = { visibilityState: 'visible', addEventListener: (type, fn) => (listeners[type] ||= []).push(fn), dispatchEvent: (e) => { fired.push(e.type); (listeners[e.type] || []).forEach(fn => fn(e)); } };
    const state = { session: { id: PLAN, user: {}, reactions: new Map() }, eventDetails: { combined: new Map() }, tasks: { all: new Map(tasks.map(t => [t.id, t])), byProject: new Map([[PLAN, tasks]]) } };
    const context = vm.createContext({ workDone: what => (globalThis.workDoneCalls ||= []).push(what),
        state, window: target, document: target, setTimeout, clearTimeout, TextEncoder, isPlanReadOnly: () => false, cannotEditPlan: () => guest, isPlanGuest: () => guest, GUEST_REFRESH_EVENT: 'client-guest-refresh', noteIncomingChat: (m) => unread.push(m.id),
        CustomEvent: class { constructor(type, o = {}) { this.type = type; this.detail = o.detail; } }
    });
    const run = (code) => vm.runInContext(code, context);
    ['utils/taskDiscussion.js', 'utils/projectTasks.js', 'utils/openConversations.js'].forEach(f => run(load(f)));
    run(`{ ${load('components/collab/liveUpdates.js')}\n Object.assign(globalThis, { initLiveUpdates, bindLiveUpdates, cleanChange }); }`);
    run('initOpenConversations({})');
    const fire = (type, detail) => target.dispatchEvent(new context.CustomEvent(type, { detail }));
    context.initLiveUpdates({ getUserId: () => user, fetchTasks: async () => tasks, fetchMessages: async () => {
        const startedAt = Date.now();
        reads.push(startedAt);
        const found = structuredClone(stored?.() || records);
        fire('plan-messages-loaded', { sessionId: PLAN, records: found, startedAt });
        return found;
    } });
    fire('plan-messages-loaded', { sessionId: PLAN, records: structuredClone(records), startedAt: Date.now() - 60000 });
    const connect = () => { const channel = net.connect(); context.bindLiveUpdates(channel); channel.subscribe(); return channel; };
    return { state, context, fired, unread, reads, connect, fire, target,
        change: (detail) => fire('plan-live-change', detail),
        clean: (change) => { context.input = change; const out = run('JSON.stringify(cleanChange(input))'); return out === 'null' ? null : JSON.parse(out); },
        message: (id) => { const found = run(`JSON.stringify(getPlanMessage(${JSON.stringify(id)}))`); return JSON.parse(found); },
        count: () => run('getPlanMessages().length') };
}

test('a reaction, a reply, an edit, a delete, and a task each reach the other person, once', async () => {
    const net = network();
    const a = person(net, { records: [msg('recChat')], tasks: [task('recT')] });
    const b = person(net, { records: [msg('recChat')], tasks: [task('recT')], user: 'other' });
    // Two connections in one tab, as when the plan view and the chat are both open.
    a.connect(); a.connect(); b.connect(); b.connect();
    await wait(200);
    a.change({ type: 'reactions', id: 'recChat', reactions: { '👍': ['me'] } });
    a.change({ type: 'reactions', id: 'recChat', reactions: { '👍': ['me'], '🔥': ['me'] } });
    a.change({ type: 'message', sessionId: PLAN, record: msg('recReply', { SenderID: 'me', ParentMessageID: 'recChat', SessionID: [PLAN] }) });
    a.change({ type: 'message-fields', id: 'recChat', fields: { Content: 'New words' } });
    a.change({ type: 'task', task: task('recT', { Status: 'completed' }) });
    await wait(250);
    assert.equal(net.sent.length, 1, 'sent together');
    assert.equal(net.sent[0].changes.length, 4, 'only the latest reactions are sent');
    assert.deepEqual(b.message('recChat').fields.Reactions, { '👍': ['me'], '🔥': ['me'] });
    assert.equal(b.message('recChat').fields.Content, 'New words');
    assert.equal(b.count(), 2);
    assert.deepEqual(b.unread, ['recReply']);
    assert.equal(b.state.tasks.all.get('recT').fields.Status, 'completed');
    assert.equal(b.fired.filter(type => type === 'plan-messages-changed').length, 1);
    assert.equal(b.fired.includes('plan-live-change'), false, 'nothing received is sent on');
    assert.equal(a.fired.includes('plan-messages-changed'), false, 'nothing comes back to the sender');
    a.change({ type: 'message-fields', id: 'recReply', fields: { IsDeleted: true } });
    a.change({ type: 'task-deleted', id: 'recT' });
    await wait(250);
    assert.equal(b.message('recReply').fields.IsDeleted, true);
    assert.equal(b.state.tasks.all.has('recT'), false);
});

test('the same person on another device is brought up to date without being told it is new', async () => {
    const net = network();
    const a = person(net, { records: [msg('recChat')] }), b = person(net, { records: [msg('recChat')] });
    a.connect(); b.connect();
    a.change({ type: 'message', record: msg('recMine', { SenderID: 'me' }) });
    a.change({ type: 'message', record: msg('recRoot', { SenderID: 'other', Content: '[TASK:recT] Task: Boats' }) });
    await wait(250);
    assert.equal(b.count(), 3);
    assert.deepEqual(b.unread, [], 'nor is a thread made to hold a task’s reactions');
});

test('changes wait for a connection, stay small enough to send, and never go to another plan', async () => {
    const net = network();
    const a = person(net, { records: [msg('recChat')] }), b = person(net, { records: [msg('recChat')] });
    b.connect();
    for (let i = 0; i < 12; i++) a.change({ type: 'message', record: msg(`recLong${i}`, { Content: 'é'.repeat(900) }) });
    a.change({ type: 'message', record: msg('recTooLong', { Content: 'x'.repeat(9000) }) });
    a.change({ type: 'message', sessionId: 'recPlanB', record: msg('recElsewhere') });
    a.change({ type: 'task', task: task('recT', { ProjectId: ['recPlanB'] }) });
    await wait(250);
    assert.equal(net.sent.length, 0);
    a.connect();
    await wait(1200);
    assert.equal(b.count(), 13);
    for (const batch of net.sent) assert.ok(Buffer.byteLength(JSON.stringify(batch)) <= 9000);
    assert.equal(net.sent.flatMap(batch => batch.changes).filter(c => c.type === 'refresh').length, 1, 'too long to send: read it instead');
    assert.doesNotMatch(JSON.stringify(net.sent), /recElsewhere|recPlanB/);
    // Left unsent for another plan, they are dropped.
    a.change({ type: 'reactions', id: 'recChat', reactions: {} });
    a.state.session.id = 'recPlanB';
    const before = net.sent.length;
    await wait(250);
    assert.equal(net.sent.length, before);
});

test('what arrives is only used if it looks right', () => {
    const { clean } = person(network());
    assert.deepEqual(clean({ type: 'reactions', id: 'recA', reactions: { '👍': ['u1', 'u1', 5], '<img src=x>': ['u1'], '❤️': ['u2'], abc: ['u1'] } }), { type: 'reactions', id: 'recA', reactions: { '👍': ['u1'], '❤️': ['u2'] } });
    assert.equal(clean({ type: 'reactions', id: '"]<b>', reactions: {} }), null);
    assert.deepEqual(clean({ type: 'message-fields', id: 'recA', fields: { Content: 'x', SenderID: 'other', IsDeleted: 'yes' } }).fields, { Content: 'x' });
    assert.equal(clean({ type: 'message-fields', id: 'recA', fields: { constructor: 1 } }), null);
    assert.deepEqual(clean({ type: 'message-fields', id: 'recA', fields: { ParentMessageID: null } }).fields, { ParentMessageID: null });
    assert.equal(clean({ type: 'message-fields', id: 'recA', fields: { ParentMessageID: { a: 1 } } }), null);
    assert.equal(clean({ type: 'message', record: msg('recA', { SenderID: 'system' }) }), null, 'plan events only come from storage');
    assert.equal(clean({ type: 'message', record: msg('recA', { SessionID: ['recPlanB'] }) }), null);
    assert.equal(clean({ type: 'task', task: task('recT', { ProjectId: ['recPlanB'] }) }), null);
    assert.equal(clean({ type: 'task', task: task('recT', { Name: {} }) }), null);
    assert.equal(clean({ type: 'anything' }), null);
    assert.equal(clean(null), null);
});

test('a read that began before a change arrived does not undo it', async () => {
    const net = network();
    const a = person(net, { records: [msg('recChat')] }), b = person(net, { records: [msg('recChat')] });
    a.connect(); b.connect();
    const startedAt = Date.now() - 1;
    a.change({ type: 'reactions', id: 'recChat', reactions: { '👍': ['me'] } });
    a.change({ type: 'message', record: msg('recNew') });
    await wait(250);
    b.fire('plan-messages-loaded', { sessionId: PLAN, records: [msg('recChat')], startedAt });
    assert.equal(b.count(), 2);
    assert.deepEqual(b.message('recChat').fields.Reactions, { '👍': ['me'] });
    // A read that began afterwards is right as it is.
    b.fire('plan-messages-loaded', { sessionId: PLAN, records: [msg('recChat')], startedAt: Date.now() + 5 });
    assert.equal(b.count(), 1);
});

test('after a lost connection, what was missed is read again', async () => {
    const net = network();
    const stored = [msg('recChat')];
    const b = person(net, { records: [msg('recChat')], stored: () => stored });
    const channel = b.connect();
    await wait(200);
    assert.equal(b.reads.length, 0, 'connecting for the first time reads nothing more');
    channel.subscribed = false;
    stored.push(msg('recMissed'));
    // The last read was long enough ago for another.
    vm.runInContext('Date.now = ((now) => () => now() + 60000)(Date.now)', b.context);
    channel.subscribe();
    await wait(1200);
    assert.equal(b.reads.length, 1);
    assert.equal(b.count(), 2);
    assert.ok(b.fired.includes('plan-messages-changed'));
});

test('told that something changed, a guest reads the plan again and a collaborator does not', async () => {
    const net = network();
    const guest = person(net, { records: [msg('recChat')], guest: true });
    const other = person(net, { records: [msg('recChat')], user: 'other' });
    const sender = net.connect();
    guest.connect(); other.connect(); sender.subscribe();
    sender.trigger('client-guest-refresh', { sessionId: PLAN });
    await wait(3400); // reads are at least 3 s apart
    assert.equal(guest.reads.length, 1);
    assert.equal(other.reads.length, 0);
});

test('when a reply came in by email, collaborators and guests both read the chats again', async () => {
    const net = network();
    const stored = [msg('recChat')];
    const people = [{}, { guest: true, user: 'guest' }].map(options => person(net, { records: [msg('recChat')], stored: () => stored, ...options }));
    const server = net.connect();
    people.forEach(one => one.connect()); server.subscribe();
    stored.push(msg('recByEmail', { ParentMessageID: 'recChat' }));
    server.trigger('plan-refresh', {});
    await wait(3600); // reads are at least 3 s apart
    for (const one of people) { assert.equal(one.reads.length, 1); assert.equal(one.count(), 2); }
});

// What collaborators write never travels where guests can receive it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup({ guest = false } = {}) {
    const channels = {};
    const listeners = {};
    const role = { guest };
    const pusher = { connection: { state: 'connected' }, unsubscribe: name => { delete channels[name]; }, subscribe: name => {
        const bound = {};
        return channels[name] = { name, subscribed: false, sent: [], bound, bind: (event, fn) => (bound[event] ||= []).push(fn), unbind_all() {},
            trigger(event, data) { this.sent.push([event, data]); return true; }, fire: (event, data) => (bound[event] || []).forEach(fn => fn(data)),
            open() { this.subscribed = true; this.fire('pusher:subscription_succeeded'); } };
    } };
    const context = vm.createContext({ isPlanGuest: () => role.guest, setTimeout: fn => { fn(); return 1; }, clearTimeout() {}, Date, localStorage: { getItem: () => 'token' },
        window: { addEventListener: (type, fn) => (listeners[type] ||= new Set()).add(fn), removeEventListener: (type, fn) => listeners[type]?.delete(fn) } });
    vm.runInContext(fs.readFileSync('utils/planChannel.js', 'utf8').replace(/^import .*;\n/gm, '').replace(/^export /gm, ''), context);
    context.pusher = pusher;
    const channel = vm.runInContext("openPlanChannel(pusher, 'recPlan')", context);
    return { channel, channels, role, team: () => channels['private-plan-team-recPlan'], presence: channels['presence-session-recPlan'],
        roleChanged: () => listeners['plan-access-changed'].forEach(fn => fn()), context };
}

test('a collaborator’s chat goes over the private channel; guests only hear that something changed', () => {
    const { channel, team, presence } = setup();
    const heard = [];
    channel.bind('client-new-message', data => heard.push(data.content));
    presence.open();
    channel.trigger('client-new-message', { content: 'Secret, before connecting' });
    assert.deepEqual(team().sent, []);
    team().open();
    channel.trigger('client-collab-changes', { changes: ['Secret task'] });
    channel.trigger('client-item-reaction-update', { recordId: 'recItem' });
    assert.deepEqual(team().sent.map(([event]) => event), ['client-new-message', 'client-collab-changes']);
    assert.deepEqual([...new Set(presence.sent.map(([event]) => event))], ['client-guest-refresh', 'client-item-reaction-update']);
    assert.doesNotMatch(JSON.stringify(presence.sent), /Secret/);
    team().fire('client-new-message', { content: 'From a collaborator' });
    presence.fire('client-new-message', { content: 'From a guest' });
    assert.deepEqual(heard, ['From a collaborator', 'From a guest']);
});

test('when the private channel is refused, nothing private is sent at all', () => {
    const { channel, team, presence } = setup();
    presence.open();
    team().fire('pusher:subscription_error');
    channel.trigger('client-new-message', { content: 'Secret' });
    assert.doesNotMatch(JSON.stringify(presence.sent), /Secret/);
});

test('guests write to everyone and never join the private channel, also when their role changes', () => {
    const { channel, team, presence, role, roleChanged } = setup({ guest: true });
    presence.open();
    assert.equal(team(), undefined);
    channel.trigger('client-new-message', { content: 'Hello' });
    assert.equal(presence.sent[0][0], 'client-new-message');
    role.guest = false; roleChanged();
    assert.ok(team());
    role.guest = true; roleChanged();
    assert.equal(team(), undefined);
});

test('the sign-in is read when a channel is authorized', () => {
    const { context } = setup();
    const auth = vm.runInContext("planChannelAuth({ id: 'recMe', name: 'Me' })", context);
    assert.equal(auth.headers.Authorization, 'Bearer token');
    assert.ok(Object.keys(auth.headers).includes('Authorization'), 'Pusher copies headers it can enumerate');
});

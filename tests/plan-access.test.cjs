const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function harness(session) {
    const state = { session };
    const events = [];
    const context = vm.createContext({ state, window: { dispatchEvent: e => events.push(e.type) }, CustomEvent: class { constructor(t) { this.type = t; } }, Date });
    vm.runInContext(fs.readFileSync('utils/planAccess.js', 'utf8').replace(/^import .*;\n/gm, '').replace(/^export /gm, ''), context);
    return { run: code => vm.runInContext(code, context), events };
}

test('guest collaborators with session ID can collaborate on content (Option 1B)', () => {
    const { run } = harness({ id: 'recPlan', user: { isAuthenticated: false }, loadedCollaborators: ['recUser1'] });
    assert.equal(run('isPlanReadOnly()'), false);
    assert.equal(run("blockIfReadOnly('add tasks')"), false);
    assert.equal(run("blockIfReadOnly('send messages')"), false);
});

test('administrative management requires authentication', () => {
    const guest = harness({ id: 'recPlan', user: { isAuthenticated: false }, loadedCollaborators: ['recUser1'] });
    assert.equal(guest.run('canManagePlan()'), false);
    assert.equal(guest.run("blockIfCannotManagePlan('delete plan')"), true);
    assert.deepEqual(guest.events, ['plan-readonly-blocked']);

    const member = harness({ id: 'recPlan', user: { isAuthenticated: true }, loadedCollaborators: ['recUser1'] });
    assert.equal(member.run('canManagePlan()'), true);
    assert.equal(member.run("blockIfCannotManagePlan('delete plan')"), false);
});

test('explicitly archived or read-only sessions are locked', () => {
    assert.equal(harness({ id: 'recPlan', isReadOnly: true, user: { isAuthenticated: false } }).run('isPlanReadOnly()'), true);
    assert.equal(harness({ id: 'recPlan', isArchived: true, user: { isAuthenticated: true } }).run('isPlanReadOnly()'), true);
});

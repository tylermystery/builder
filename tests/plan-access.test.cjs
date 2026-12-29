const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function harness(session, planAccess = null) {
    const state = { session, planAccess };
    const events = [];
    const context = vm.createContext({ state, window: { dispatchEvent: e => events.push(e.type) }, CustomEvent: class { constructor(t) { this.type = t; } }, Date });
    vm.runInContext(fs.readFileSync('utils/planAccess.js', 'utf8').replace(/^import .*;\n/gm, '').replace(/^export /gm, ''), context);
    return { run: code => vm.runInContext(code, context), events };
}

test('anyone with a plan’s link can chat, comment and react', () => {
    const { run } = harness({ id: 'recPlan', user: { isAuthenticated: false }, loadedCollaborators: ['recUser1'] });
    assert.equal(run('isPlanReadOnly()'), false);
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

test('changing a plan is for its collaborators: guests and link visitors are told why not', () => {
    const plan = (user, extra = {}) => ({ id: 'recPlan', user, loadedCollaborators: ['recUser1'], ...extra });
    const visitor = harness(plan({ isAuthenticated: false }));
    assert.equal(visitor.run('isPlanGuest()'), true);
    assert.equal(visitor.run("blockIfCannotEditPlan('add an item')"), true);
    assert.equal(visitor.run("blockIfReadOnly('comment')"), false);
    assert.deepEqual(visitor.events, ['plan-readonly-blocked']);

    const member = { isAuthenticated: true, id: 'recUser2' };
    const access = role => ({ planId: 'recPlan', userId: 'recUser2', role });
    assert.equal(harness(plan(member), access('guest')).run('cannotEditPlan()'), true);
    assert.equal(harness(plan(member), access('editor')).run('cannotEditPlan()'), false);
    assert.equal(harness(plan(member)).run('cannotEditPlan()'), false, 'nothing is taken away before the role is known');
    assert.equal(harness(plan(member), { ...access('guest'), planId: 'recOther' }).run('cannotEditPlan()'), false, 'a role is for one plan');
    assert.equal(harness({ id: 'recPlan', user: { isAuthenticated: false } }).run('cannotEditPlan()'), false, 'a plan nobody has signed in to yet');
    assert.equal(harness({ id: null, user: { isAuthenticated: false }, loadedCollaborators: ['recUser1'] }).run('cannotEditPlan()'), false, 'no plan open');
});

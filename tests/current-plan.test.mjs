import assert from 'node:assert/strict';
import test from 'node:test';
import { belongsHere, currentPlanId, forgetCurrentPlan, rememberCurrentPlan } from '../utils/currentPlan.js';

function browser(t, homeStore) {
    const saved = new Map();
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    globalThis.document = { documentElement: { dataset: homeStore ? { homeStore } : {} } };
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
        getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key)
    } });
    t.after(() => {
        delete globalThis.document;
        if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete globalThis.localStorage;
    });
    return saved;
}

test('a brand domain remembers the plan being worked on until it is forgotten', t => {
    browser(t, 'recStore');
    rememberCurrentPlan('recPlan', 'recStore');
    assert.equal(currentPlanId(), 'recPlan');
    forgetCurrentPlan();
    assert.equal(currentPlanId(), null);
});

test('deleting or archiving some other plan keeps the current one', t => {
    browser(t, 'recStore');
    rememberCurrentPlan('recPlan');
    forgetCurrentPlan('recOther');
    assert.equal(currentPlanId(), 'recPlan');
    forgetCurrentPlan('recPlan');
    assert.equal(currentPlanId(), null);
});

test("a plan built in another store does not replace the brand's own", t => {
    browser(t, 'recStore');
    rememberCurrentPlan('recPlan', 'recStore');
    rememberCurrentPlan('recPartnerPlan', 'recPartner');
    assert.equal(currentPlanId(), 'recPlan');
});

test('whatthefun.wtf is unchanged: nothing is remembered', t => {
    const saved = browser(t);
    rememberCurrentPlan('recPlan', 'recStore');
    assert.equal(saved.size, 0);
    assert.equal(currentPlanId(), null);
});

test("coming back never reopens another shop's plan, which would open that shop instead", t => {
    browser(t, 'recStore');
    assert.equal(belongsHere(['recPartner']), false);
    assert.equal(belongsHere(['recPartner', 'recStore']), true);
    assert.equal(belongsHere([]), true, 'a plan without a shop');
    assert.equal(belongsHere(undefined), true);
});

const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const { creditedAmount, chargedNote, paymentTotal } = require('../utils/paymentHistory.mjs');

const path = require.resolve('../netlify/functions/utils/card-payment-ledger.js');

function ledger(fields) {
    const plan = { id: 'recPlan', createdTime: '2025-01-01T00:00:00Z', fields };
    let writes = 0;
    const fetch = async (url, options = {}) => {
        if (options.method === 'PATCH') { writes += 1; Object.assign(plan.fields, JSON.parse(options.body).fields); }
        return { ok: true, json: async () => structuredClone(plan) };
    };
    const original = Module._load;
    delete require.cache[path];
    Module._load = function(request, ...rest) {
        if (request === 'node-fetch') return fetch;
        if (request === './payment-ledger-lock') return { withPaymentLedgerLock: (_, work) => work({}) };
        return original.call(this, request, ...rest);
    };
    try {
        return { ...require(path), plan, writes: () => writes, history: () => JSON.parse(plan.fields.PaymentHistory) };
    } finally { Module._load = original; }
}
const card = { paymentIntentId: 'pi_1', amount: 103.2, planAmount: 100, processingFee: 3.2, method: 'Card', status: 'succeeded', date: '2026-12-01T20:00:00Z' };

test('only the part of a payment that is for the plan lowers its balance', () => {
    assert.equal(creditedAmount(card), 100);
    assert.equal(creditedAmount({ amount: 50 }), 50);
    assert.equal(creditedAmount({ amount: 20.88, planAmount: 0 }), 0);
    assert.equal(creditedAmount({ ...card, status: 'voided' }), 0);
    assert.equal(creditedAmount({ ...card, status: 'failed' }), 0);
    assert.equal(creditedAmount({ ...card, refundedAmount: 40 }), 60);
    assert.equal(creditedAmount({ ...card, refundedAmount: 103.2, status: 'refunded' }), 0);
    assert.equal(paymentTotal([card, { amount: 25 }]), 125);
    assert.match(chargedNote(card), /\$103\.20 charged with fees/);
    assert.equal(chargedNote({ amount: 25 }), '');
});

test('a payment is recorded once, and a finished one never goes back to processing', async () => {
    const { recordPayment, plan, history, writes } = ledger({ PaymentHistory: JSON.stringify([{ amount: 10, manualPaymentId: 'm', paymentIntentId: null }]) });
    await recordPayment('recPlan', { ...card, status: 'processing' });
    await recordPayment('recPlan', card);
    await recordPayment('recPlan', card);
    await recordPayment('recPlan', { ...card, status: 'processing' });
    assert.deepEqual([history().length, history()[1].status, plan.fields['Amount Received'], writes()], [2, 'succeeded', 110, 2]);
});

test('a bank payment that fails stops counting, and a declined card adds nothing', async () => {
    const { recordPayment, recordFailure, plan, history, writes } = ledger({});
    await recordFailure('recPlan', 'pi_1');
    assert.equal(writes(), 0);
    await recordPayment('recPlan', { ...card, status: 'processing' });
    await recordFailure('recPlan', 'pi_1');
    assert.deepEqual([history()[0].status, plan.fields['Amount Received']], ['failed', 0]);
});

test('refunds raise the balance again, including for payments saved without a Stripe id', async context => {
    context.mock.method(console, 'error', () => {});
    const old = { amount: 103.2, planAmount: 100, date: '2026-12-01T21:00:00Z', note: 'Stripe Payment' };
    const { recordRefund, recordPayment, plan, history } = ledger({ PaymentHistory: JSON.stringify([old]) });
    const refund = refundedCents => recordRefund('recPlan', { paymentIntentId: 'pi_1', amount: 10320, refundedCents, date: '2026-12-01T20:00:00Z' });
    await refund(5000);
    assert.equal(plan.fields['Amount Received'], 50);
    await refund(10320);
    assert.deepEqual([plan.fields['Amount Received'], history()[0].status, history().length], [0, 'refunded', 1]);
    await recordPayment('recPlan', card);
    assert.equal(plan.fields['Amount Received'], 0);
});

function severalPlans() {
    const plans = Object.fromEntries([['recPlan', 'Gordon', 100], ['recJune', 'June', 50], ['recJuly', 'July', 20]].map(([id, Name]) => [id, { id, fields: { Name } }]));
    plans.recJuly.fields.PaymentHistory = JSON.stringify([{ amount: 35, method: 'Cash', manualPaymentId: 'm' }]);
    const broken = new Set();
    const fetch = async (url, options = {}) => {
        const plan = plans[url.split('/').at(-1)];
        if (options.method === 'PATCH') {
            if (broken.has(plan.id)) return { ok: false, status: 503 };
            Object.assign(plan.fields, JSON.parse(options.body).fields);
        }
        return { ok: true, json: async () => structuredClone(plan) };
    };
    const original = Module._load;
    delete require.cache[path];
    Module._load = function(request, ...rest) {
        if (request === 'node-fetch') return fetch;
        if (request === './payment-ledger-lock') return { withPaymentLedgerLock: (_, work) => work({}) };
        return original.call(this, request, ...rest);
    };
    let ledger;
    try { ledger = require(path); } finally { Module._load = original; }
    return { ...ledger, plans, broken, received: () => Object.values(plans).map(plan => plan.fields['Amount Received']), entries: () => Object.values(plans).map(plan => JSON.parse(plan.fields.PaymentHistory || '[]').filter(entry => entry.paymentIntentId)) };
}
const shares = [{ planId: 'recPlan', cents: 10000 }, { planId: 'recJune', cents: 5000 }, { planId: 'recJuly', cents: -1500 }];
const together = { ...card, amount: 139.22, planAmount: 135, processingFee: 4.22, customerEmail: 'pat@example.test', shares };

test('a payment for several plans is recorded on each, with credit moved and nothing private shared', async () => {
    const f = severalPlans();
    const paid = await f.recordPlanPayment('recPlan', together);
    assert.deepEqual(f.received(), [100, 50, 20]);
    assert.deepEqual(paid.shares.map(share => [share.name, share.amount]), [['Gordon', 100], ['June', 50], ['July', -15]]);
    const [[own], [june], [july]] = f.entries();
    assert.equal(own.amount, 139.22);
    assert.match(june.note, /paid with “Gordon”/);
    assert.match(july.note, /Credit moved/);
    assert.match(chargedNote(june), /part of \$139\.22 charged for 3 plans/);
    assert.doesNotMatch(JSON.stringify([june, july]), /pat@example/);
    assert.equal(f.plans.recJune.fields.StripePaymentIntentId, undefined);
    await f.recordPlanPayment('recPlan', together);
    assert.deepEqual(f.entries().map(list => list.length), [1, 1, 1]);
});

test('an interrupted save is finished by trying again, without counting anything twice', async context => {
    context.mock.method(console, 'error', () => {});
    const f = severalPlans();
    f.broken.add('recJune');
    await assert.rejects(f.recordPlanPayment('recPlan', together));
    assert.deepEqual(f.received(), [100, undefined, 20]);
    f.broken.clear();
    await f.recordPlanPayment('recPlan', together);
    assert.deepEqual(f.received(), [100, 50, 20]);
    assert.deepEqual(f.entries().map(list => list.length), [1, 1, 1]);
});

test('refunds and failed bank payments go back to the same plans, and moved credit returns', async () => {
    const f = severalPlans();
    await f.recordPlanPayment('recPlan', { ...together, status: 'processing' });
    await f.recordPlanPayment('recPlan', together);
    const refund = refundedCents => f.recordRefund('recPlan', { paymentIntentId: 'pi_1', amount: 13922, refundedCents, shares });
    await refund(6750); // half of the 135.00
    assert.deepEqual(f.received(), [50, 25, 27.5]);
    await refund(13922);
    await refund(13922);
    assert.deepEqual(f.received(), [0, 0, 35]);
    assert.ok(f.entries().every(([entry]) => entry.status === 'refunded'));

    const bank = severalPlans();
    await bank.recordPlanPayment('recPlan', { ...together, status: 'processing' });
    await bank.recordFailure('recPlan', 'pi_1', shares);
    assert.deepEqual(bank.received(), [0, 0, 35]);
});

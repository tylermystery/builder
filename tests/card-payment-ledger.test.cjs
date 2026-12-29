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

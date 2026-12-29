// Records online payments on a plan. The checkout page (send-payment-receipt) and the
// Stripe webhook both come through here with what Stripe says about the payment, so
// whichever arrives first records it and the other changes nothing.
const fetch = require('node-fetch');
const { paymentTotal } = require('../../../utils/paymentHistory.mjs');
const { sharesAfterRefund } = require('../../../utils/linkedPlanBilling.mjs');
const { withPaymentLedgerLock } = require('./payment-ledger-lock');

const DAY = 86400000;

/** A plan's saved payments. Anything older that isn't a list is kept as one opening entry. */
function readLedger(record) {
  const text = record.fields.PaymentHistory || '';
  const received = Number(record.fields['Amount Received']) || 0;
  let history = [];
  let readable = true;
  try {
    history = JSON.parse(text.trim() || '[]');
    readable = Array.isArray(history);
  } catch {
    readable = false;
  }
  if (readable && (history.length || !received)) return history;
  return [{
    amount: received,
    date: record.createdTime || new Date(0).toISOString(),
    note: readable ? 'Payments recorded earlier' : `Payments recorded earlier: ${text}`,
    method: 'Earlier payments',
    status: 'succeeded',
  }];
}

/** Change a plan's payments while nothing else can. `change(history)` returns the new list, or null for no change. Resolves to the plan as it was. */
async function changeLedger(sessionId, change, extraFields = {}) {
  const { AIRTABLE_PAT, BASE_ID } = process.env;
  const url = `https://api.airtable.com/v0/${BASE_ID}/Sessions/${encodeURIComponent(sessionId)}`;
  const headers = { Authorization: `Bearer ${AIRTABLE_PAT}`, 'Content-Type': 'application/json' };
  return withPaymentLedgerLock(sessionId, async () => {
    const latest = await fetch(url, { headers, timeout: 8000 });
    if (!latest.ok) throw new Error('Could not load the payment ledger');
    const plan = await latest.json();
    const history = change(readLedger(plan));
    if (!history) return plan;
    const fields = { 'Amount Received': paymentTotal(history), PaymentHistory: JSON.stringify(history, null, 2), ...extraFields };
    const saved = await fetch(url, { method: 'PATCH', headers, timeout: 8000, body: JSON.stringify({ fields }) });
    if (!saved.ok) throw new Error(`Could not save the payment ledger: ${saved.status}`);
    return plan;
  });
}

/**
 * Add or update an accepted payment. `payment` comes from describePayment. A bank payment that
 * already finished isn't set back to processing, and a refund isn't undone.
 */
function recordPayment(sessionId, payment, label = payment.method) {
  return changeLedger(sessionId, history => {
    const at = history.findIndex(entry => entry.paymentIntentId === payment.paymentIntentId);
    const existing = history[at];
    if (existing && (['refunded', 'voided'].includes(existing.status) || existing.status === payment.status
      || (existing.status === 'succeeded' && payment.status === 'processing'))) return null;
    const date = existing?.date || payment.date || new Date().toISOString();
    const day = new Date(date).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles' });
    const entry = { ...existing, ...payment, date, note: `${label} on ${day}${payment.status === 'processing' ? ' (processing)' : ''}` };
    return existing ? history.with(at, entry) : [...history, entry];
  }, payment.paidTogether?.planId ? {} : { StripePaymentIntentId: payment.paymentIntentId });
}

/** Do the same for every plan a payment is divided between. One that fails doesn't stop the others. */
async function eachPlan(shares, record) {
  const failed = [];
  for (const share of shares) {
    try {
      await record(share).catch(() => record(share));
    } catch (error) {
      console.error('[card-payment-ledger] Could not update a plan that was paid together with others.', { planId: share.planId, message: error.message });
      failed.push(error);
    }
  }
  if (failed.length) throw failed[0];
}

/**
 * Record a payment on its plan, or each plan's part of it when it was for several.
 * Safe to repeat: plans that already have their part don't change, so trying again after an
 * interruption fills in the rest. Resolves to the payment, with the plans' names for its receipt.
 */
async function recordPlanPayment(sessionId, payment) {
  const { shares, ...whole } = payment;
  if (!shares) {
    await recordPayment(sessionId, payment);
    return payment;
  }
  const own = shares.find(share => share.planId === sessionId) || { planId: sessionId, cents: 0 };
  const others = shares.filter(share => share.planId !== sessionId);
  const { paymentIntentId, method, status, date } = payment;
  const together = { charged: payment.amount, count: shares.length };
  const { AIRTABLE_PAT, BASE_ID } = process.env;
  const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/Sessions/${encodeURIComponent(sessionId)}`, { headers: { Authorization: `Bearer ${AIRTABLE_PAT}` }, timeout: 8000 });
  if (!response.ok) throw new Error('Could not load the plan that was paid');
  const name = (await response.json()).fields.Name || 'another plan';
  const names = new Map([[sessionId, name]]);
  let error;
  await eachPlan(others, async ({ planId, cents }) => {
    const plan = await recordPayment(planId, {
      paymentIntentId, amount: cents / 100, planAmount: cents / 100, method, status, date,
      paidTogether: { ...together, planId: sessionId, name },
    }, cents < 0 ? `Credit moved to plans paid with “${name}”` : `${method}, paid with “${name}”,`);
    names.set(planId, plan.fields.Name || 'Linked plan');
  }).catch(failure => { error = failure; });
  const named = shares.map(({ planId, cents }) => ({ planId, name: names.get(planId) || 'Linked plan', amount: cents / 100 }));
  await recordPayment(sessionId, { ...whole, planAmount: own.cents / 100, paidTogether: { ...together, shares: named } });
  if (error) throw error;
  return { ...payment, shares: named };
}

/** A bank payment that didn't go through stops counting. A declined attempt that was never recorded is ignored. */
function recordFailure(sessionId, paymentIntentId, shares = null) {
  if (shares) return eachPlan(shares, ({ planId }) => recordFailure(planId, paymentIntentId));
  return changeLedger(sessionId, history => {
    const at = history.findIndex(entry => entry.paymentIntentId === paymentIntentId);
    if (at < 0 || history[at].status !== 'processing') return null;
    return history.with(at, { ...history[at], status: 'failed', note: `${history[at].note} | Failed on ${new Date().toLocaleDateString('en-US')}` });
  });
}

/** Take refunded money back off the plan. `refundedCents` is the total refunded so far. */
function recordRefund(sessionId, { paymentIntentId, amount, refundedCents, date, shares = null }) {
  if (shares) {
    const after = new Map(sharesAfterRefund(shares, refundedCents, amount).map(share => [share.planId, share.cents]));
    return eachPlan(shares, ({ planId, cents }) => changeLedger(planId, history => {
      const at = history.findIndex(entry => entry.paymentIntentId === paymentIntentId);
      const refundedAmount = (cents - after.get(planId)) / 100;
      const status = refundedCents >= amount ? 'refunded' : history[at]?.status;
      if (at < 0 || (history[at].refundedAmount === refundedAmount && history[at].status === status)) return null;
      return history.with(at, { ...history[at], refundedAmount, status, note: `${history[at].note || ''} | ${refundedAmount < 0 ? 'Credit returned' : 'Refunded'} $${Math.abs(refundedAmount).toFixed(2)} by ${new Date().toLocaleDateString('en-US')}` });
    }));
  }
  return changeLedger(sessionId, history => {
    let at = history.findIndex(entry => entry.paymentIntentId === paymentIntentId);
    if (at < 0) {
      // Payments saved before their Stripe id was kept: the same amount at the same time.
      const matches = history.flatMap((entry, index) => (!entry.paymentIntentId && !entry.manualPaymentId && !entry.recordedBy
        && Math.round(entry.amount * 100) === amount && Math.abs(Date.parse(entry.date) - Date.parse(date)) < 2 * DAY ? [index] : []));
      if (matches.length !== 1) {
        console.error('[card-payment-ledger] A refunded payment could not be found on its plan.', { sessionId, paymentIntentId });
        return null;
      }
      [at] = matches;
    }
    const existing = history[at];
    const refundedAmount = refundedCents / 100;
    if (existing.refundedAmount === refundedAmount) return null;
    return history.with(at, {
      ...existing, paymentIntentId, refundedAmount, status: refundedCents >= amount ? 'refunded' : existing.status,
      note: `${existing.note || ''} | Refunded $${refundedAmount.toFixed(2)} by ${new Date().toLocaleDateString('en-US')}`,
    });
  });
}

module.exports = { readLedger, recordFailure, recordPayment, recordPlanPayment, recordRefund };

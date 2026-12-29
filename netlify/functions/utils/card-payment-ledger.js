// Records online payments on a plan. The checkout page (send-payment-receipt) and the
// Stripe webhook both come through here with what Stripe says about the payment, so
// whichever arrives first records it and the other changes nothing.
const fetch = require('node-fetch');
const { paymentTotal } = require('../../../utils/paymentHistory.mjs');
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

/** Change a plan's payments while nothing else can. `change(history)` returns the new list, or null for no change. */
async function changeLedger(sessionId, change, extraFields = {}) {
  const { AIRTABLE_PAT, BASE_ID } = process.env;
  const url = `https://api.airtable.com/v0/${BASE_ID}/Sessions/${encodeURIComponent(sessionId)}`;
  const headers = { Authorization: `Bearer ${AIRTABLE_PAT}`, 'Content-Type': 'application/json' };
  return withPaymentLedgerLock(sessionId, async () => {
    const latest = await fetch(url, { headers, timeout: 8000 });
    if (!latest.ok) throw new Error('Could not load the payment ledger');
    const history = change(readLedger(await latest.json()));
    if (!history) return;
    const fields = { 'Amount Received': paymentTotal(history), PaymentHistory: JSON.stringify(history, null, 2), ...extraFields };
    const saved = await fetch(url, { method: 'PATCH', headers, timeout: 8000, body: JSON.stringify({ fields }) });
    if (!saved.ok) throw new Error(`Could not save the payment ledger: ${saved.status}`);
  });
}

/**
 * Add or update an accepted payment. `payment` comes from describePayment. A bank payment that
 * already finished isn't set back to processing, and a refund isn't undone.
 */
function recordPayment(sessionId, payment) {
  return changeLedger(sessionId, history => {
    const at = history.findIndex(entry => entry.paymentIntentId === payment.paymentIntentId);
    const existing = history[at];
    if (existing && (['refunded', 'voided'].includes(existing.status) || existing.status === payment.status
      || (existing.status === 'succeeded' && payment.status === 'processing'))) return null;
    const date = existing?.date || payment.date || new Date().toISOString();
    const day = new Date(date).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles' });
    const entry = { ...existing, ...payment, date, note: `${payment.method} on ${day}${payment.status === 'processing' ? ' (processing)' : ''}` };
    return existing ? history.with(at, entry) : [...history, entry];
  }, { StripePaymentIntentId: payment.paymentIntentId });
}

/** A bank payment that didn't go through stops counting. A declined attempt that was never recorded is ignored. */
function recordFailure(sessionId, paymentIntentId) {
  return changeLedger(sessionId, history => {
    const at = history.findIndex(entry => entry.paymentIntentId === paymentIntentId);
    if (at < 0 || history[at].status !== 'processing') return null;
    return history.with(at, { ...history[at], status: 'failed', note: `${history[at].note} | Failed on ${new Date().toLocaleDateString('en-US')}` });
  });
}

/** Take refunded money back off the plan. `refundedCents` is the total refunded so far. */
function recordRefund(sessionId, { paymentIntentId, amount, refundedCents, date }) {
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

module.exports = { readLedger, recordFailure, recordPayment, recordRefund };

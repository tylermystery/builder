// Money received outside of checkout (cash, Zelle, payments from email) for a plan and the
// linked plans paid with it.
//
// The payment is saved on the plan it was recorded on, with its full amount and what each plan
// gets (`paidTogether.shares`). Each linked plan then gets an entry with the same
// `manualPaymentId` for its part. `dividing` lists linked plans that may not match yet, and is
// removed once they do, so an interrupted change can be finished without adding anything twice.
const { randomUUID } = require('node:crypto');
const { paymentTotal } = require('../../../utils/paymentHistory.mjs');
const { readLedger } = require('./card-payment-ledger');
const { auditFields, fail } = require('./manual-payments');

const toCents = amount => Math.round(Number(amount) * 100);
const saved = history => ({ 'Amount Received': paymentTotal(history), PaymentHistory: JSON.stringify(history, null, 2) });

/** How a payment is divided now. One that isn't is all on its own plan. */
const sharesOf = (planId, payment) => (payment.paidTogether?.shares || [{ planId, amount: payment.amount }])
  .map(share => ({ planId: share.planId, cents: toCents(share.amount) }));

/** Put a division on a payment that is about to be saved on `planId`. `previous` is the payment before the change. */
function applyShares(planId, payment, shares, names, previous = null) {
  const linked = shares.filter(share => share.planId !== planId);
  const dividing = new Set([...(previous?.dividing || []), ...(previous?.paidTogether?.shares || []).map(share => share.planId), ...linked.map(share => share.planId)]);
  dividing.delete(planId);
  delete payment.planAmount;
  delete payment.paidTogether;
  delete payment.dividing;
  if (linked.length) {
    payment.planAmount = (shares.find(share => share.planId === planId)?.cents || 0) / 100;
    payment.paidTogether = {
      charged: payment.amount, count: shares.length,
      shares: shares.map(share => ({ planId: share.planId, name: names.get(share.planId) || 'Linked plan', amount: share.cents / 100 })),
    };
  }
  if (dividing.size) payment.dividing = [...dividing];
}

/** The names already saved with a division, and those of the plans it may go to now. */
const shareNames = (payment, rows = []) => new Map([...(payment?.paidTogether?.shares || []).map(share => [share.planId, share.name]), ...rows.map(row => [row.id, row.name])]);

/** A linked plan's entry for its part of the payment. */
function partOf(payment, share, plan) {
  const { manualPaymentId, manualMethod, method, date, paymentDate, recordedBy, recordedAt, editedBy, editedAt } = payment;
  return {
    paymentIntentId: null, manualPaymentId, manualMethod, method, amount: share.amount, planAmount: share.amount, date, paymentDate, status: 'succeeded',
    note: share.amount < 0 ? `Credit moved to plans paid with “${plan.name}”` : `${method}, paid with “${plan.name}”`,
    recordedBy, recordedAt, editedBy, editedAt,
    paidTogether: { charged: payment.amount, count: payment.paidTogether.count, planId: plan.id, name: plan.name },
  };
}

/** What a linked plan's entry should become, or null when it already matches. */
function nextPart(existing, payment, planId, plan) {
  const share = payment.status !== 'voided' && payment.paidTogether?.shares.find(item => item.planId === planId);
  if (share) {
    const next = partOf(payment, share, plan);
    return JSON.stringify(next) === JSON.stringify(existing) ? null : next;
  }
  if (!existing || existing.status === 'voided') return null;
  return { ...existing, status: 'voided', voidedAt: payment.voidedAt || payment.editedAt, voidedBy: payment.voidedBy || payment.editedBy };
}

/** `load(path)` resolves to a record or null, `save(path, fields)` updates one, `lock(key, work)` runs work alone with a database client. */
function createDividedPayments({ lock, load, save }) {
  async function saveOnLinkedPlan(planId, payment, plan, { storeId, actorId }) {
    await lock(planId, async client => {
      const record = await load(`Sessions/${planId}`);
      if (!record) {
        if (payment.status === 'voided' || !payment.paidTogether?.shares.some(share => share.planId === planId)) return;
        fail(404, 'One of the linked plans no longer exists.');
      }
      const history = readLedger(record);
      const at = history.findIndex(entry => entry.manualPaymentId === payment.manualPaymentId);
      const existing = history[at];
      const next = nextPart(existing, payment, planId, plan);
      if (!next) return;
      const action = next.status === 'voided' ? 'void' : existing ? 'edit' : 'record';
      await client.query(`INSERT INTO manual_payment_audit
        (id, session_id, payment_id, store_id, actor_id, action, previous_payment, next_payment)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`, [randomUUID(), planId, next.manualPaymentId, storeId, actorId, action,
        existing ? JSON.stringify(auditFields(existing)) : null, JSON.stringify(auditFields(next))]);
      await save(`Sessions/${planId}`, saved(existing ? history.with(at, next) : [...history, next]));
    });
  }

  /**
   * Bring linked plans in step with payments on this plan that were just recorded, changed or
   * voided. Safe to repeat. Throws when a linked plan could not be saved, after trying them all.
   */
  async function settle(planId, matches, context) {
    const waiting = readLedger(await load(`Sessions/${planId}`)).filter(entry => entry.dividing && matches(entry));
    for (const { manualPaymentId } of waiting) {
      // One change to this payment at a time, so an earlier one can't overwrite a later one.
      await lock(`divided:${manualPaymentId}`, async () => {
        const record = await load(`Sessions/${planId}`);
        const payment = readLedger(record).find(entry => entry.manualPaymentId === manualPaymentId);
        if (!payment?.dividing) return;
        let failure;
        for (const id of payment.dividing) {
          try {
            await saveOnLinkedPlan(id, payment, { id: planId, name: record.fields.Name || 'another plan' }, context);
          } catch (error) {
            console.error('[divided-payments] A linked plan’s part could not be saved.', { planId: id, status: error.status || null });
            failure = error;
          }
        }
        if (failure) throw failure;
        await lock(planId, async () => {
          const history = readLedger(await load(`Sessions/${planId}`));
          const at = history.findIndex(entry => entry.manualPaymentId === manualPaymentId);
          if (JSON.stringify(history[at]) !== JSON.stringify(payment)) return; // changed again: that change finishes it
          const { dividing, ...done } = payment;
          await save(`Sessions/${planId}`, saved(history.with(at, done)));
        });
      });
    }
  }

  return { settle };
}

module.exports = { applyShares, createDividedPayments, shareNames, sharesOf, toCents };

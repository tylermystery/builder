const { createHash, randomUUID } = require('node:crypto');
const { isManualPayment } = require('../../../utils/paymentHistory.mjs');

const methods = {
  'direct-cash': 'Cash',
  'direct-check': 'Check',
  'direct-etransfer': 'E-Transfer',
  'direct-zelle': 'Zelle',
  'direct-cashapp': 'Cash App',
  'direct-ach': 'ACH',
  'direct-other': 'Direct Payment',
};

class PaymentRequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => { throw new PaymentRequestError(status, message); };

function manualMethod(payment) {
  if (!isManualPayment(payment)) return null;
  if (payment.manualPaymentId) return Object.hasOwn(methods, payment.manualMethod) ? payment.manualMethod : null;
  return Object.keys(methods).find(method => methods[method] === payment.method) || null;
}

function version(payment) {
  const { amount, date, method, status, note, recordedAt, editedAt, voidedAt } = payment;
  return createHash('sha256').update(JSON.stringify([amount, date, method, status, note, recordedAt, editedAt, voidedAt])).digest('hex');
}

function identifier(payment, index) {
  return payment.manualPaymentId || `legacy-${index}-${version(payment)}`;
}

function manualPayments(history) {
  return history.flatMap((payment, index) => {
    const method = manualMethod(payment);
    return method ? [{
      id: identifier(payment, index), version: version(payment), method, amount: payment.amount, date: payment.date,
      paymentDate: payment.paymentDate, note: payment.note, status: payment.status,
      voidedAt: payment.voidedAt,
      // Divided with linked plans: what each got, or for one of their parts, the plan it was recorded on.
      ...(payment.paidTogether?.shares && { shares: payment.paidTogether.shares }),
      ...(payment.paidTogether?.planId && { partOf: { planId: payment.paidTogether.planId, name: payment.paidTogether.name } }),
      ...(payment.dividing && { unfinished: true }),
    }] : [];
  });
}

function changeManualPayment(history, action, input, actorId, store, now = new Date().toISOString()) {
  const index = action === 'record' ? -1 : history.findIndex((payment, index) =>
    manualMethod(payment) && identifier(payment, index) === input.paymentId);
  const previous = history[index];
  if (action !== 'record' && (!previous || previous.status === 'voided' || version(previous) !== input.version)) {
    fail(409, 'This payment changed or was already voided. Refresh the payment list and try again.');
  }

  if (previous?.paidTogether?.planId) {
    fail(409, `This is part of a payment recorded on “${previous.paidTogether.name}”. Change it there.`);
  }

  const payment = { ...previous, manualPaymentId: previous?.manualPaymentId || randomUUID() };
  if (action === 'void') {
    Object.assign(payment, { status: 'voided', manualMethod: manualMethod(previous), voidedAt: now, voidedBy: actorId });
  } else {
    const { amount, method, paymentDate } = input;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0.01 ||
      !Number.isSafeInteger(Math.round(amount * 100)) || Math.abs(amount - Math.round(amount * 100) / 100) > 1e-8) {
      fail(400, 'Enter a positive amount with no more than two decimal places.');
    }
    if (typeof method !== 'string' || !Object.hasOwn(methods, method)) fail(400, 'Choose a manual payment method.');
    if (paymentDate !== undefined) {
      const date = new Date(`${paymentDate}T00:00:00.000Z`);
      if (typeof paymentDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(paymentDate) ||
        !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== paymentDate || paymentDate.startsWith('0000')) {
        fail(400, 'Enter a valid payment date.');
      }
      payment.paymentDate = paymentDate;
      payment.date = date.toISOString();
    } else if (!previous) {
      payment.date = now;
    }
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    Object.assign(payment, {
      paymentIntentId: null, amount: Math.round(amount * 100) / 100,
      note: note || `${methods[method]} recorded by ${store.fields.Name || 'the store'}`,
      manualMethod: method, method: methods[method], status: 'succeeded',
    });
    if (previous) Object.assign(payment, { editedBy: actorId, editedAt: now });
    else Object.assign(payment, { recordedBy: actorId, recordedAt: now });
  }

  if (previous && !previous.manualPaymentId) delete payment.recordedBy;
  const updated = [...history];
  if (index < 0) updated.push(payment);
  else updated[index] = payment;
  return { updated, previous, payment };
}

function auditFields(payment) {
  if (!payment) return null;
  const { amount, planAmount, date, paymentDate, method, status } = payment;
  return { amount, planAmount, date, paymentDate, method, status };
}

module.exports = { auditFields, changeManualPayment, fail, manualPayments, PaymentRequestError };

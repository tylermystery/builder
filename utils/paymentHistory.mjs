const legacyManualMethods = ['Cash', 'Check', 'E-Transfer', 'Direct Payment'];

export const isManualPayment = payment => !payment.paymentIntentId && (Boolean(payment.manualPaymentId) || (
    payment.paymentIntentId === null && payment.recordedBy && payment.recordedAt && legacyManualMethods.includes(payment.method)
));

// Recorded by the server only, so a page that hasn't seen them must not save over them.
const isKept = payment => isManualPayment(payment) || Boolean(payment.ticketOrder);

export function preserveManualPayments(proposed, latest) {
    const otherPayments = proposed.filter(payment => !isKept(payment));
    let nextIndex = 0;
    const merged = latest.flatMap(payment => isKept(payment) ? [payment] :
        nextIndex < otherPayments.length ? [otherPayments[nextIndex++]] : []);
    return merged.concat(otherPayments.slice(nextIndex));
}

/**
 * What a payment takes off the plan's balance, in dollars. `amount` is everything that was charged;
 * `planAmount` is the part of it that wasn't a processing fee, tip or chip-in. Refunds come off it.
 * It is below zero when credit on this plan was used for plans it was paid together with.
 */
export function creditedAmount(payment) {
    if (['voided', 'failed'].includes(payment.status)) return 0;
    const amount = Number(payment.amount) || 0;
    const forPlan = Number.isFinite(payment.planAmount) ? payment.planAmount : amount;
    const refunded = Number(payment.refundedAmount) || 0;
    if (!refunded) return forPlan;
    // Part of a payment for several plans: the refund was already divided, and used credit comes back.
    if (payment.paidTogether) return Math.round((forPlan - refunded) * 100) / 100;
    return refunded >= amount ? 0 : Math.max(0, Math.round((forPlan - refunded) * 100) / 100);
}

export const paymentTotal = history => history.reduce((total, payment) => total + creditedAmount(payment), 0);

export const activePaymentEntries = history => history
    .map((payment, originalIndex) => ({ ...payment, originalIndex }))
    .filter(payment => payment.status !== 'voided');

export function formatPaymentDate(payment, options, locale = 'en-US') {
    if (payment.paymentDate) {
        const { hour, minute, ...calendarOptions } = options;
        return new Date(`${payment.paymentDate}T00:00:00Z`).toLocaleDateString(locale, {
            ...calendarOptions, timeZone: 'UTC',
        });
    }
    return new Date(payment.date).toLocaleDateString(locale, options);
}

const dollars = amount => `$${Math.abs(amount).toFixed(2)}`;

/** How a payment changes the balance: "-$50.00", or "+$50.00" when credit was moved to another plan. */
export const balanceChange = payment => `${creditedAmount(payment) < 0 ? '+' : '-'}${dollars(creditedAmount(payment))}`;

/** The same for a list of payments: "$50.00", or "-$50.00" for moved credit. */
export const paidText = payment => `${creditedAmount(payment) < 0 ? '-' : ''}${dollars(creditedAmount(payment))}`;

/** " · $103.20 charged with fees" when a payment came to more than it took off the plan, otherwise nothing. */
export function chargedNote(payment) {
    const refunded = Number(payment.refundedAmount) || 0;
    if (payment.status === 'failed') return ' · payment failed';
    if (payment.paidTogether) {
        const { charged, count } = payment.paidTogether;
        const part = payment.planAmount < 0 ? 'credit moved to plans it was paid with' : `part of ${dollars(charged)} ${isManualPayment(payment) ? 'paid' : 'charged'} for ${count} plans`;
        return ` · ${part}${refunded ? ', refunded' : ''}`;
    }
    if (refunded) return ` · $${refunded.toFixed(2)} refunded`;
    const extra = Math.round(((Number(payment.amount) || 0) - creditedAmount(payment)) * 100);
    return extra > 0 ? ` · $${Number(payment.amount).toFixed(2)} charged with ${payment.tip ? 'fees and tip' : 'fees'}` : '';
}

/** A plan's saved payments. Anything older that isn't a list is kept as one opening entry. */
export function readLedger(record) {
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

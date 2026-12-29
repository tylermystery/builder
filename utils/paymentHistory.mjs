const legacyManualMethods = ['Cash', 'Check', 'E-Transfer', 'Direct Payment'];

export const isManualPayment = payment => !payment.paymentIntentId && (Boolean(payment.manualPaymentId) || (
    payment.paymentIntentId === null && payment.recordedBy && payment.recordedAt && legacyManualMethods.includes(payment.method)
));

export function preserveManualPayments(proposed, latest) {
    const otherPayments = proposed.filter(payment => !isManualPayment(payment));
    let nextIndex = 0;
    const merged = latest.flatMap(payment => isManualPayment(payment) ? [payment] :
        nextIndex < otherPayments.length ? [otherPayments[nextIndex++]] : []);
    return merged.concat(otherPayments.slice(nextIndex));
}

/**
 * What a payment takes off the plan's balance, in dollars. `amount` is everything that was charged;
 * `planAmount` is the part of it that wasn't a processing fee, tip or chip-in. Refunds come off it.
 */
export function creditedAmount(payment) {
    if (['voided', 'failed'].includes(payment.status)) return 0;
    const amount = Number(payment.amount) || 0;
    const forPlan = Number.isFinite(payment.planAmount) ? payment.planAmount : amount;
    const refunded = Number(payment.refundedAmount) || 0;
    if (!refunded) return forPlan;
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

/** " · $103.20 charged with fees" when a payment came to more than it took off the plan, otherwise nothing. */
export function chargedNote(payment) {
    const refunded = Number(payment.refundedAmount) || 0;
    if (payment.status === 'failed') return ' · payment failed';
    if (refunded) return ` · $${refunded.toFixed(2)} refunded`;
    const extra = Math.round(((Number(payment.amount) || 0) - creditedAmount(payment)) * 100);
    return extra > 0 ? ` · $${Number(payment.amount).toFixed(2)} charged with ${payment.tip ? 'fees and tip' : 'fees'}` : '';
}

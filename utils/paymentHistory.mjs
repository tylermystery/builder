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

export const paymentTotal = history => history.reduce((total, payment) =>
    total + (payment.status === 'voided' ? 0 : Number(payment.amount) || 0), 0);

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

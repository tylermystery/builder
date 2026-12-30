// What a guest pays for tickets. The card or bank fee is added for the guest, and paying the store
// directly has none. The same rates as the plan checkout (calculateProcessingFee in
// create-payment-intent.js; a test compares them).
export const MOST_TICKETS = 20;

export function processingFee(cents, type) {
    const dollars = cents / 100;
    return Math.round((type === 'us_bank_account' ? Math.min(dollars * 0.008, 5) : dollars * 0.029 + 0.3) * 100);
}

/** @param {string|null} type the kind of online payment, or null when the store is paid directly */
export function ticketAmounts(price, quantity, type = null) {
    const unitCents = Math.round(price * 100);
    const ticketCents = unitCents * quantity;
    const feeCents = type ? processingFee(ticketCents, type) : 0;
    return { unitCents, ticketCents, feeCents, totalCents: ticketCents + feeCents };
}

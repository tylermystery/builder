// What a guest pays for tickets. The card or bank fee is added for the guest, and paying the store
// directly has none. The same rates as the plan checkout (calculateProcessingFee in
// create-payment-intent.js; a test compares them).
export const MOST_TICKETS = 20;

export function processingFee(cents, type) {
    const dollars = cents / 100;
    return Math.round((type === 'us_bank_account' ? Math.min(dollars * 0.008, 5) : dollars * 0.029 + 0.3) * 100);
}

/**
 * @param {Array<{ price: number, quantity: number }>} chosen
 * @param {string|null} type the kind of online payment, or null when the store is paid directly
 */
export function orderAmounts(chosen, type = null) {
    const ticketCents = chosen.reduce((sum, { price, quantity }) => sum + Math.round(price * 100) * quantity, 0);
    const feeCents = type && ticketCents ? processingFee(ticketCents, type) : 0;
    return { ticketCents, feeCents, totalCents: ticketCents + feeCents };
}
export const ticketAmounts = (price, quantity, type = null) => ({ unitCents: Math.round(price * 100), ...orderAmounts([{ price, quantity }], type) });

/** "2 tickets", or "1 VIP and 2 General" when they have names. An order without `lines` is of one kind. */
export function ticketWords({ quantity, lines = [] }) {
    const named = lines.filter(line => line.name);
    if (!named.length) return `${quantity} ${quantity === 1 ? 'ticket' : 'tickets'}`;
    return `${new Intl.ListFormat('en').format(named.map(line => `${line.quantity} ${line.name}`))} ${quantity === 1 ? 'ticket' : 'tickets'}`;
}

/** What identifies an order to people: on its emails, and in the note of a payment made straight to the store. */
export const orderCode = id => String(id).slice(0, 8).toUpperCase();
/** Whether a payment's note has an order's code, however it was typed. */
export function hasOrderCode(note, id) {
    const plain = text => String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
    return plain(note).includes(plain(orderCode(id)));
}

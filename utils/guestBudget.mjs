// What an event costs at a number of guests, and what its ticket price covers.
// Guests pay any card fee on top of their ticket, so fees are not part of this.
import { pricingUnit } from './priceBreakdown.mjs';

export const isPerGuest = pricingType => ['guest', 'person', 'head', 'attendee', 'participant'].includes(pricingUnit(pricingType));

const cents = amount => Math.round(amount * 100) / 100;
const MOST_GUESTS = 5000;

/**
 * @param {Array<{ name, total, quantity, perGuest, minimum? }>} lines - confirmed items as the plan prices them
 * @param {{ guests: number, price?: number|null, max?: number|null }} ticket
 */
export function guestBudget(lines, { guests, price = null, max = null }) {
    const known = lines.filter(line => Number.isFinite(line.total));
    const flat = known.filter(line => !line.perGuest).reduce((sum, line) => sum + line.total, 0);
    const perGuest = known.filter(line => line.perGuest).map(line => ({ ...line, unit: line.total / (line.quantity || 1) }));
    const costAt = count => flat + perGuest.reduce((sum, line) => sum + line.unit * Math.max(count, line.minimum || 1), 0);

    const total = cents(costAt(guests));
    const hasPrice = Number.isFinite(price) && price > 0;
    let breakEven = null;
    for (let count = 1; hasPrice && count <= MOST_GUESTS; count++) {
        if (price * count >= costAt(count) - 0.005) { breakEven = count; break; }
    }
    return {
        complete: known.length === lines.length,
        flat: cents(flat),
        perGuest: cents(perGuest.reduce((sum, line) => sum + line.unit, 0)),
        perGuestTotal: cents(total - flat),
        total,
        costPerGuest: guests > 0 ? cents(total / guests) : null,
        // Rounded up to a whole dollar: a cent less would not cover the costs.
        suggestedPrice: guests > 0 ? Math.ceil(cents(total / guests)) : null,
        income: hasPrice ? cents(price * guests) : null,
        leftOver: hasPrice ? cents(price * guests - total) : null,
        breakEven,
        belowMax: breakEven == null || !max || breakEven <= max,
        // Per-guest items are booked in the plan for a number of guests of their own.
        bookedFor: [...new Set(perGuest.map(line => line.quantity))].filter(count => count !== guests).sort((a, b) => a - b)
    };
}

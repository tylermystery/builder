// What a published event's full-screen page (components/fullView.js) says, worked out from the
// event's own record and its plan. No DOM and no network, so the rules can be tested.
import { priceSpan } from './itemDisplay.mjs';
import { completeDesign } from './eventPageDesign.mjs';
import { planDataForGuest, ticketPrice, ticketsOnSale } from './guestPageData.mjs';

/** Below this many people, the page doesn't say how many are going. */
export const GOING_FROM = 10;

const DAY = /^(\d{4})-(\d{2})-(\d{2})/;

/** The event's day in words, or null when it has none. */
export function eventDay(value) {
    const [, year, month, day] = DAY.exec(value || '') || [];
    if (!day) return null;
    const date = new Date(year, month - 1, day);
    const words = options => date.toLocaleDateString('en-US', options);
    return { month: words({ month: 'short' }), day: String(date.getDate()), full: words({ weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }), short: words({ month: 'short', day: 'numeric' }) };
}

/**
 * The plan as every visitor may see it, whoever is looking: hosts get the same page as the
 * public, without what they hid from guests.
 * @returns {{ style, sway, design, confirmed: string[], ideas: string[], saved: object, showPlace: boolean, ticket: { price, max, from }|null }}
 */
export function eventPlan(eventId, plan) {
    let data = {};
    try { data = JSON.parse(plan?.fields?.['Items with Variations'] || '{}') || {}; } catch { /* shown without its plan */ }
    data = planDataForGuest(data) || data;
    const page = data.guestPage || {};
    // An event is in its own plan once its host has answered it.
    const skipped = new Set([eventId, ...(Array.isArray(data.archivedItems) ? data.archivedItems : [])]);
    const order = Array.isArray(data.planItemOrder) ? data.planItemOrder : [];
    const rank = id => (order.includes(id) ? order.indexOf(id) : order.length);
    const list = items => Object.keys(items || {}).filter(id => !skipped.has(id)).sort((a, b) => rank(a) - rank(b));
    const confirmed = list(data.lockedInItems);
    return {
        style: typeof page.style === 'string' ? page.style : '',
        sway: typeof page.sway === 'string' ? page.sway : '',
        design: completeDesign(page.page),
        confirmed,
        ideas: list(data.ideasItems).filter(id => !confirmed.includes(id)),
        saved: data.aiRecords || {},
        // The address is worked out from the venue, which may be what the host is keeping quiet.
        showPlace: page.hasHidden !== true,
        ticket: ticketsOnSale(page) ? ticketPrice(page) : null
    };
}

/** "24 going", counting each answer's party, or '' while there are few. */
export function goingLabel(ids, quantities = {}) {
    const count = [...new Set(ids || [])].reduce((sum, id) => sum + (Number(quantities?.[id]) || 1), 0);
    return count >= GOING_FROM ? `${count} going` : '';
}

const dollars = amount => `$${amount.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** "$50 – $150", "From $50" when `mode` is 'from', or the one price. */
export const ticketLabel = ({ price, max }, mode) => priceSpan({ min: price, max }, mode, dollars);

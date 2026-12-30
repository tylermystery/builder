// What guests see of a plan, as saved in its data under `guestPage`:
//
//   join            'rsvp' (free, the default) or 'ticket'
//   tickets         { general: { price, expected, max, lastDay, onSale, terms, termsMode } }, keyed so more kinds
//                   can be added. `onSale` starts selling; `terms` is added to the store's own, or replaces them
//                   when termsMode is 'replace'
//   items           { itemId: 'location' | 'behind' }; anything not listed is 'included'
//   showItemPrices  whether guests of a ticketed event also see each item's price
//
// Used by the page and the server. The server gives guests a trimmed copy, marked
// `guestCopy`, so what they shouldn't see never reaches them, and refuses to save such a
// copy over the plan (see plan-write.mjs).
export const GUEST_ROLES = [
    { id: 'included', icon: '🎟️', label: 'Included', note: 'Listed under “Your ticket includes”' },
    { id: 'location', icon: '📍', label: 'Location', note: 'Shown as where it happens' },
    { id: 'behind', icon: '🔧', label: 'Behind the scenes', note: 'Only collaborators see it' }
];

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
export const isTicketed = page => page?.join === 'ticket';
export const guestRoleOf = (page, id) => (['location', 'behind'].includes(page?.items?.[id]) ? page.items[id] : 'included');
export const generalTicket = page => (isObject(page?.tickets?.general) ? page.tickets.general : {});
/** Guests can buy: the host started selling and there is a price. */
export const ticketsOnSale = page => isTicketed(page) && generalTicket(page).onSale === true && generalTicket(page).price > 0;
export const itemPricesHidden = page => isTicketed(page) && page.showItemPrices !== true;
/** Guests have their own price, or can't see everything, so the plan's total isn't theirs to see. */
export const totalHidden = page => isTicketed(page) || page?.hasHidden === true || Object.values(page?.items || {}).includes('behind');

const PRICE_KEY = /price|cost|cents|discount/i;
const OPTION_KEY = /^(?:options|generatedOptions)$/i;
// "[price: 40]", ", $40", "+$10" and "+10%".
const AMOUNT = /\s*\[price:[^\]]*\]|\s*,?\s*\(?[+\-−]?\s*\$\s?\d[\d,]*(?:\.\d+)?\)?|\s*,?\s*\(?[+\-−]\s?\d+(?:\.\d+)?%\)?/gi;

function trim(value, isHidden, hidePrices) {
    if (Array.isArray(value)) {
        return value.filter(entry => !isHidden(typeof entry === 'string' ? entry : entry?.id)).map(entry => trim(entry, isHidden, hidePrices));
    }
    if (!isObject(value)) return value;
    const kept = {};
    for (const [key, entry] of Object.entries(value)) {
        if (isHidden(key) || (hidePrices && PRICE_KEY.test(key))) continue;
        kept[key] = hidePrices && OPTION_KEY.test(key) && typeof entry === 'string' ? entry.replace(AMOUNT, '') : trim(entry, isHidden, hidePrices);
    }
    return kept;
}

/** The plan's data as its guests may have it, or null when it has no guest settings and stays as it is. */
export function planDataForGuest(data) {
    const page = data?.guestPage;
    if (!isObject(page)) return null;
    const behind = new Set(Object.keys(page.items || {}).filter(id => guestRoleOf(page, id) === 'behind'));
    // Reactions and statuses are kept under keys such as "id::photo::1" and "item:id".
    const isHidden = key => typeof key === 'string' && behind.size > 0 &&
        (behind.has(key) || behind.has(key.split('::')[0]) || behind.has(key.replace(/^item:/, '')));
    const { guestPage, ...rest } = data;
    const copy = trim(rest, isHidden, itemPricesHidden(page));
    if (behind.size && Array.isArray(copy.relatedGroups)) {
        copy.relatedGroups = copy.relatedGroups.filter(group => (Array.isArray(group) ? group : group?.items || []).length > 1);
    }
    const { price } = generalTicket(page);
    const ticket = { ...(price != null && { price }), ...(ticketsOnSale(page) && { onSale: true }) };
    copy.guestPage = {
        join: isTicketed(page) ? 'ticket' : 'rsvp',
        showItemPrices: page.showItemPrices === true,
        items: Object.fromEntries(Object.keys(page.items || {}).filter(id => guestRoleOf(page, id) === 'location').map(id => [id, 'location'])),
        ...(behind.size ? { hasHidden: true } : {}),
        ...(isTicketed(page) && Object.keys(ticket).length ? { tickets: { general: ticket } } : {})
    };
    copy.guestCopy = true;
    return copy;
}

const PAYMENT_FIELDS = ['PaymentHistory', 'Payment History', 'Amount Received'];

/** The same for a stored plan record. What was paid goes too once the plan's total is hidden. */
export function planRecordForGuest(record) {
    const text = record?.fields?.['Items with Variations'];
    if (typeof text !== 'string' || !text.includes('"guestPage"')) return record;
    let copy;
    try { copy = planDataForGuest(JSON.parse(text)); } catch { return record; }
    if (!copy) return record;
    const fields = { ...record.fields, 'Items with Variations': JSON.stringify(copy) };
    if (totalHidden(copy.guestPage)) PAYMENT_FIELDS.forEach(key => delete fields[key]);
    return { ...record, fields };
}

export const hasGuestSettings = record => {
    const text = record?.fields?.['Items with Variations'];
    return typeof text === 'string' && text.includes('"guestPage"');
};

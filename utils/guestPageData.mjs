// What guests see of a plan, as saved in its data under `guestPage`:
//
//   join            'rsvp' (free, the default) or 'ticket'
//   tickets         { general: {…}, <id>: {…} }: the kinds of ticket, in the order guests see them. Each has
//                   { name, note, price, limit, expect }: `limit` is how many of it can be sold, `expect` how many the host counts on.
//                   `general` is the first kind and also holds what applies to all of them:
//                   { expected, max, lastDay, onSale, terms, termsMode }, even once it was `removed`. `max` is for all kinds together. `onSale`
//                   starts selling; `terms` is added to the store's own, or replaces them when termsMode is 'replace'
//   style           a look for this event, as a code from storeStyle.mjs, in place of the store's
//   sway            how the background of that look swings for guests, as a code from backgroundSway.mjs; without one it follows the plan
//   page            how the event's full-screen page is laid out, as eventPageDesign.mjs has it
//   items           { itemId: 'location' | 'behind' }; anything not listed is 'included'
//   showTotal       whether guests of a free event see what the whole event costs
//   reminders       false when guests don't get reminders by email (netlify/functions/utils/event-reminders.mjs)
//   showItemPrices  whether guests of a ticketed event also see each item's price
//
// Used by the page and the server. The server gives guests a trimmed copy, marked
// `guestCopy`, so what they shouldn't see never reaches them, and refuses to save such a
// copy over the plan (see plan-write.mjs).
import { decodeSway } from './backgroundSway.mjs';
import { cleanDesign } from './eventPageDesign.mjs';

export const GUEST_ROLES = [
    { id: 'included', icon: '🎟️', label: 'Included', note: 'Marked “Included” on its tile' },
    { id: 'location', icon: '📍', label: 'Location', note: 'Marked “Location” on its tile' },
    { id: 'behind', icon: '🔧', label: 'Behind the scenes', note: 'Only collaborators see it' }
];

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
export const isTicketed = page => page?.join === 'ticket';
export const guestRoleOf = (page, id) => (['location', 'behind'].includes(page?.items?.[id]) ? page.items[id] : 'included');
export const generalTicket = page => (isObject(page?.tickets?.general) ? page.tickets.general : {});
/** Every kind of ticket, for whoever sets them up: some may have no price yet. */
export function ticketTypes(page) {
    let kinds = Object.entries(isObject(page?.tickets) ? page.tickets : {}).filter(([, kind]) => isObject(kind));
    if (kinds.some(([id]) => id !== 'general')) kinds = kinds.filter(([id, kind]) => id !== 'general' || !kind.removed);
    else if (!kinds.length) kinds = [['general', {}]];
    kinds.sort(([first], [second]) => (second === 'general') - (first === 'general'));
    const several = kinds.length > 1;
    return kinds.map(([id, { name, note, price, limit, expect }]) => ({
        id, name: String(name || '').trim() || (several ? (id === 'general' ? 'General' : 'Ticket') : ''), note: String(note || '').trim(),
        price: price > 0 ? price : null, limit: several && limit > 0 ? limit : null, expect: several && expect > 0 ? expect : null
    }));
}
/** The kinds guests can choose from. */
export const pricedTickets = page => ticketTypes(page).filter(type => type.price);
/** Guests can buy: the host started selling and there is a price. */
export const ticketsOnSale = page => isTicketed(page) && generalTicket(page).onSale === true && pricedTickets(page).length > 0;
/** What guests are told it costs: { price, max, from }, `from` when some kinds cost more than `price`. Null without a price. */
export function ticketPrice(page) {
    const prices = pricedTickets(page).map(type => type.price);
    return prices.length ? { price: Math.min(...prices), max: Math.max(...prices), from: new Set(prices).size > 1 } : null;
}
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
    const design = cleanDesign(page.page);
    const { price, name, note } = generalTicket(page);
    const general = { ...(price != null && { price }), ...(name && { name }), ...(note && { note }), ...(ticketsOnSale(page) && { onSale: true }) };
    const others = pricedTickets(page).filter(({ id }) => id !== 'general').map(type => [type.id, { price: type.price, name: type.name, ...(type.note && { note: type.note }) }]);
    copy.guestPage = {
        join: isTicketed(page) ? 'ticket' : 'rsvp',
        showItemPrices: page.showItemPrices === true,
        ...(page.showTotal === true && { showTotal: true }),
        items: Object.fromEntries(Object.keys(page.items || {}).filter(id => guestRoleOf(page, id) === 'location').map(id => [id, 'location'])),
        ...(behind.size ? { hasHidden: true } : {}),
        ...(typeof page.style === 'string' && page.style ? { style: page.style, ...(decodeSway(page.sway) && { sway: page.sway }) } : {}),
        ...(design && { page: design }),
        ...(isTicketed(page) && (Object.keys(general).length || others.length) ? { tickets: { general, ...Object.fromEntries(others) } } : {})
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

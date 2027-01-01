// How an item shows its price when it has several, and whether its similar offerings are open.
//
//   price    'range' ("$50 – $150") or 'from' ("From $50")
//   similar  'expanded', 'collapsed' or 'off'
//
// An item's own choice wins; without one it follows its store's default (Store settings, Catalog);
// without that it is a range, and expanded. Nothing here changes what is charged.
import { parseJsonColumn } from './storeSettingsFields.mjs';

export const PRICE_CHOICES = { range: 'Price range ($50 – $150)', from: 'Lowest price (From $50)' };
export const SIMILAR_CHOICES = { expanded: 'Expanded', collapsed: 'Collapsed', off: 'Off' };
const CHOICES = { price: PRICE_CHOICES, similar: SIMILAR_CHOICES };
const USUAL = { price: 'range', similar: 'expanded' };
const STORE_KEYS = { price: 'priceDisplay', similar: 'similarOfferings' };

const known = (part, value) => (typeof value === 'string' && Object.hasOwn(CHOICES[part], value) ? value : '');

/** Only what an item can choose, without the parts left to its store. */
export const cleanDisplay = value => Object.fromEntries(Object.keys(CHOICES).map(part => [part, known(part, value?.[part])]).filter(([, choice]) => choice));

/** A store's defaults, filled in. */
export function storeDisplay(store) {
    const catalog = parseJsonColumn(store?.fields?.['Store Details json']).catalog;
    return Object.fromEntries(Object.keys(CHOICES).map(part => [part, known(part, catalog?.[STORE_KEYS[part]]) || USUAL[part]]));
}

/** The store whose defaults an item follows: the one that is open when it offers the item, otherwise the item's first. */
export function displayStore(record, stores, activeId) {
    const ids = [record?.fields?.Stores || []].flat();
    const id = !ids.length || ids.includes(activeId) ? activeId : ids[0];
    return (stores || []).find(store => store.id === id) || null;
}

/** { price, similar } for an item. */
export const itemDisplay = (record, stores, activeId) => ({ ...storeDisplay(displayStore(record, stores, activeId)), ...displayChoice(record?.id) });

/** "$50 – $150" or "From $50"; one price is just that. `money` writes an amount. */
export function priceSpan({ min, max }, mode, money, free = 'Free') {
    const low = min === 0 ? free : money(min);
    if (!(max > min)) return low;
    return mode === 'from' ? `From ${low}` : `${low} – ${money(max)}`;
}

// Every item's own choice, as last loaded in this browser.
let choices = {};
let loading = null;

/** Loads them once. Never throws: without them, items follow their store. */
export function loadItemDisplay(fetcher = (...args) => fetch(...args)) {
    loading ||= (async () => {
        try {
            const response = await fetcher('/api/item-display', { signal: AbortSignal.timeout(4000) });
            const data = response.ok ? await response.json() : null;
            if (data?.items && typeof data.items === 'object') choices = { ...data.items, ...choices };
        } catch (error) {
            console.warn('[display] Items follow their store’s settings:', error.message);
        }
    })();
    return loading;
}

export const displayChoice = itemId => (Object.hasOwn(choices, itemId) ? cleanDisplay(choices[itemId]) : {});
export const setDisplayChoice = (itemId, choice) => { choices = { ...choices, [itemId]: cleanDisplay(choice) }; };

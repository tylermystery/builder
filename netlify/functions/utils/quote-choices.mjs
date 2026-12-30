// How publishers arranged an item's client quotes: { order: [quote id], hidden: [quote id] }.
// Kept in Netlify Blobs, one record per item, so it's the same in every shop and release. A quote
// approved later isn't in `order` and shows after the arranged ones.
import { getStore } from 'netlify-blobs-conditional';

const openStore = () => getStore({ name: 'item-quotes', consistency: 'strong' });

/** An item's choice, or null. Never throws: without it, quotes show in their usual order. */
export async function readQuoteChoice(itemId, store = openStore) {
    try {
        return await store().get(itemId, { type: 'json' });
    } catch (error) {
        console.warn('[item-quotes] The order could not be read.', { name: error?.name });
        return null;
    }
}

export const saveQuoteChoice = (itemId, choice, store = openStore) => store().setJSON(itemId, choice);

/** Every quote in its chosen place, each saying whether it's hidden. */
export function orderQuotes(quotes, choice) {
    const place = new Map((choice?.order || []).map((id, index) => [id, index]));
    const hidden = new Set(choice?.hidden || []);
    const rank = quote => place.get(quote.id) ?? place.size;
    return quotes.map(quote => ({ ...quote, hidden: hidden.has(quote.id) })).sort((a, b) => rank(a) - rank(b));
}

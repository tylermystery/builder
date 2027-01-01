// The copy of the catalog that visitors get while Airtable is down. It is kept in Netlify Blobs, and
// holds only what the public may see (airtable-public.js).
import { getStore } from 'netlify-blobs-conditional';
import shared from './airtable-public.js';
import { ITEMS_TABLE } from './airtable-query.mjs';

const { publicItem, publicStore } = shared;
const CATALOG = 'catalog', SUMMARY = 'summary';
const PAGE_MS = 8000, TRIES = 3;

// As in fetchAllRecords (api.js), without "Curated Images": Airtable's file links stop working after a
// few hours, and an item's photos from the media library take their place.
export const ITEM_FIELDS = [
    'Name', 'Price', 'Description', 'Options', 'Parent Item', 'Status', 'Pricing Type', 'Headcount min', 'Media Tags',
    'Categories', 'Subcategories', 'iCal URL', 'Lead Time (days)', 'Item Type', 'Stores', 'RSVPs', 'RSVPMaybe', 'RSVPNo', 'Date', 'Time',
    'Chat Enabled', 'Duration', 'Capacity', 'Location Details', 'Additional Information', 'Rankings', 'AI_Profile', 'LinkedSession'
];

const openStore = () => getStore({ name: 'airtable-backup', consistency: 'strong' });
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });

async function readPage(path) {
    const { AIRTABLE_PAT, BASE_ID } = process.env;
    if (!AIRTABLE_PAT || !BASE_ID) throw new Error('Airtable is not configured');
    for (let attempt = 1; ; attempt += 1) {
        const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${path}`, { headers: { Authorization: `Bearer ${AIRTABLE_PAT}` }, signal: AbortSignal.timeout(PAGE_MS) });
        if (response.ok) return response.json();
        if (attempt === TRIES || (response.status < 500 && response.status !== 429)) throw new Error(`Airtable answered ${response.status} for ${path.split('?')[0]}`);
        await wait(500 * 2 ** attempt);
    }
}

async function readTable(table, fields = []) {
    const records = [];
    let offset;
    do {
        const page = await readPage(`${table}?${new URLSearchParams([...fields.map(name => ['fields[]', name]), ...(offset ? [['offset', offset]] : [])])}`);
        records.push(...page.records);
        offset = page.offset;
    } while (offset);
    return records.filter(record => record.fields?.Name);
}

export function catalogBackup({ store = openStore, load = readTable, now = Date.now } = {}) {
    const summary = () => store().get(SUMMARY, { type: 'json' });
    return {
        summary,
        read: () => store().get(CATALOG, { type: 'json' }),
        /** `force` also saves a catalog that lost more than half of its items, which otherwise looks like a bad read. */
        async save({ force = false } = {}) {
            const [items, stores] = await Promise.all([load(ITEMS_TABLE, ITEM_FIELDS), load('Stores')]);
            if (!items.length || !stores.length) throw new Error('Airtable gave an empty catalog, so the last backup was kept');
            const last = force ? null : await summary();
            if (last && items.length < last.itemCount / 2) throw new Error(`Only ${items.length} of ${last.itemCount} items were read, so the last backup was kept`);
            const next = { timestamp: now(), itemCount: items.length, storeCount: stores.length };
            await store().setJSON(CATALOG, { timestamp: next.timestamp, items: items.map(publicItem), stores: stores.map(record => publicStore(record)) });
            await store().setJSON(SUMMARY, next);
            return next;
        }
    };
}

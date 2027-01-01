// /api/item-display: how an item shows its price and its similar offerings (utils/itemDisplay.mjs).
//
//   GET                              Everyone: { items: { [itemId]: { price, similar } } }, only what differs from the store.
//   POST { itemId, price, similar }  Publishers of the item's stores. '' follows the store again.
//
// All of them are one JSON record in Netlify Blobs, which every release and preview reads, so one
// can only be saved from the live site (or `netlify dev`).
import { cleanDisplay, storeDisplay } from '../../utils/itemDisplay.mjs';
import { canPublish } from './airtable-data.mjs';
import { airtable } from './store-settings.mjs';
import { ITEMS_TABLE } from './utils/airtable-query.mjs';
import { catalogAccess } from './utils/published-catalog.mjs';
import { sharedRecords } from './utils/shared-record.mjs';
import { isRecordId, requestUser } from './utils/wtf-directory.mjs';

const KEY = 'items';
const open = () => sharedRecords('item-display');
const json = (status, data, headers = { 'Cache-Control': 'no-store' }) => Response.json(data, { status, headers });

/** How an event's ticket prices read in emails about its plan. A range when that can't be looked up. */
export async function planPriceDisplay(plan, { records = open(), loadStore = id => airtable(`Stores/${id}`) } = {}) {
    try {
        const own = cleanDisplay((await records.read(KEY))?.[plan?.fields?.LinkedItem?.[0]]).price;
        const storeId = plan?.fields?.Stores?.[0];
        return own || storeDisplay(isRecordId(storeId) ? await loadStore(storeId) : null).price;
    } catch (error) {
        console.warn('[item-display] Showing a price range.', { name: error?.name });
        return 'range';
    }
}

export function createItemDisplayHandler({ records = open(), authenticate = requestUser, loadItem = id => airtable(`${ITEMS_TABLE}/${id}`), mayPublish = canPublish, access = url => catalogAccess(url, process.env.NETLIFY_DEV) } = {}) {
    return async function itemDisplay(request) {
        try {
            if (request.method === 'GET') {
                return json(200, { items: await records.read(KEY) || {} }, { 'Cache-Control': 'public, max-age=0, must-revalidate', 'Netlify-CDN-Cache-Control': 'public, max-age=20' });
            }
            if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
            if (access(new URL(request.url)) === 'read-only') return json(403, { error: 'These settings can only be changed on the live site.' });
            const user = authenticate(request);
            if (!user) return json(401, { error: 'Sign in to change these settings.' });
            const { itemId, ...wanted } = await request.json().catch(() => null) || {};
            if (!isRecordId(itemId)) return json(400, { error: 'Choose an item in the store catalog.' });
            const display = cleanDisplay(wanted);
            if (['price', 'similar'].some(part => wanted[part] && !display[part])) return json(400, { error: 'Choose one of the settings offered.' });
            const item = await loadItem(itemId);
            if (!await mayPublish(user.userId, item)) return json(403, { error: 'Only this item’s publishers can change these settings.' });
            await records.change(KEY, all => {
                const { [itemId]: _before, ...others } = all || {};
                return Object.keys(display).length ? { ...others, [itemId]: display } : others;
            });
            return json(200, { display });
        } catch (error) {
            if (error?.status === 404) return json(404, { error: 'This item is no longer available.' });
            console.error('[item-display]', { name: error?.name, message: error?.message });
            return json(503, { error: 'These settings are unavailable right now. Try again shortly.' });
        }
    };
}

export default createItemDisplayHandler();
export const config = { path: '/api/item-display' };

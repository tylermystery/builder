// /api/delivery-shop: a shop's delivery settings, items, orders, and what it owes the people who deliver.
// The store's publishers only.
//
//   GET ?storeId
//   POST { storeId, action: 'settings', … } | 'item' { id?, name, priceCents, … } | 'catalog-item' { itemId, stock } | 'remove-item' { id }
//        'accept' | 'ready' | 'ourselves' | 'sent' | 'arrived' | 'cancel' | 'refunded' { orderId } | 'paid' { orderId, how }
//        'paid-out' { providerId, orders }
import { createDeliveryDesk } from './utils/delivery-desk.mjs';
import { deliveryReply } from './utils/delivery-reply.mjs';
import { directoryAccess, isRecordId, requestUser } from './utils/wtf-directory.mjs';
import { findPhoto } from './merchant-feed.mjs';
import { airtable, loadStoreForPublisher } from './store-settings.mjs';

const ITEMS = 'tblUA4uuS8IYlhKpD';
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function createDeliveryShopHandler({ desk = live => createDeliveryDesk({ live }), authenticate = requestUser, loadStore = loadStoreForPublisher, loadItem = id => airtable(`${ITEMS}/${id}`), photoFor = findPhoto } = {}) {
    /** The catalog's own name, price and photo, as they are now. */
    async function fromCatalog(storeId, { itemId, stock }) {
        if (!isRecordId(itemId)) fail(400, 'Choose an item.');
        const { id, fields } = await loadItem(itemId);
        if (!fields?.Stores?.includes(storeId)) fail(404, 'That item isn’t in this store.');
        const priceCents = Math.round(Number(String(fields.Price ?? '').replace(/[$,]/g, '')) * 100);
        if (!(priceCents >= 50)) fail(400, 'That item has no set price. Add it by hand with a price for delivery.');
        const image = await photoFor(fields['Media Tags']).catch(() => null);
        return [{ name: fields.Name, description: String(fields.Description || '').replace(/[*_]{1,2}|\[|\]\([^)]*\)/g, ''), priceCents, stock }, { id, image }];
    }

    return request => deliveryReply('delivery-shop', async () => {
        const user = authenticate(request) || fail(401, 'Sign in as a store publisher to manage deliveries.');
        const url = new URL(request.url);
        const input = request.method === 'GET' ? Object.fromEntries(url.searchParams) : request.method === 'POST' ? await request.json().catch(() => null) : null;
        if (!isRecordId(input?.storeId)) fail(400, 'Choose a store.');
        const { storeId, action, orderId } = input;
        const store = await loadStore(storeId, user);
        const { shop } = desk(directoryAccess(url) === 'live');
        if (request.method === 'POST') {
            if (action === 'settings') await shop.saveSettings(store, user, input);
            else if (action === 'item') await shop.saveItem(storeId, input);
            else if (action === 'catalog-item') await shop.saveItem(storeId, ...await fromCatalog(storeId, input));
            else if (action === 'remove-item') await shop.removeItem(storeId, input.id);
            else if (['accept', 'ready', 'ourselves', 'sent', 'arrived', 'cancel', 'refunded'].includes(action)) await shop[action](storeId, orderId);
            else if (action === 'paid') await shop.paid(storeId, orderId, input.how);
            else if (action === 'paid-out') await shop.paidOut(storeId, user, input);
            else fail(400, 'Unknown request.');
        }
        return shop.view(storeId);
    });
}

export default createDeliveryShopHandler();
export const config = { path: '/api/delivery-shop' };

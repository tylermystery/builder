// /api/delivery: ordering a delivery from a local shop. No account is needed; an order is opened again with
// its id and key. The rules are in utils/delivery-desk.mjs.
//
//   GET                          shops that deliver        ?storeId   what one sells, and ways to pay
//   GET ?orderId&key             an order                    ?place     where a ZIP code or city is
//   POST { action: 'quote', storeId, address }   price and time, or why not
//        { action: 'order', orderId, key, storeId, quote, items, method, tipCents, totalCents, name, email, phone, note }
//        { action: 'finish' | 'release' | 'cancel', orderId, key }
//        { action: 'rate', orderId, key, stars, comment? }
import { createDeliveryDesk } from './utils/delivery-desk.mjs';
import { deliveryReply } from './utils/delivery-reply.mjs';
import { directoryAccess, isRecordId } from './utils/wtf-directory.mjs';

export function createDeliveryHandler({ desk = live => createDeliveryDesk({ live }) } = {}) {
    return request => deliveryReply('delivery', async () => {
        const url = new URL(request.url);
        const { customers } = desk(directoryAccess(url) === 'live');
        if (request.method === 'GET') {
            const input = Object.fromEntries(url.searchParams);
            if (input.orderId) return customers.track(input);
            if (input.place) return customers.place(input.place);
            if (!input.storeId) return { shops: await customers.shops() };
            if (!isRecordId(input.storeId)) throw Object.assign(new Error('Choose a shop.'), { status: 400 });
            return customers.menu(input.storeId);
        }
        const input = request.method === 'POST' ? await request.json().catch(() => null) : null;
        if (input?.action === 'quote' && isRecordId(input.storeId)) return customers.quote(input);
        if (input?.action === 'order' && isRecordId(input.storeId)) return customers.order(input);
        if (input?.action === 'finish' || input?.action === 'release') return customers.finish(input, input.action === 'release');
        if (input?.action === 'cancel') return customers.cancel(input);
        if (input?.action === 'rate') return customers.rate(input);
        throw Object.assign(new Error('Unknown request.'), { status: 400 });
    });
}

export default createDeliveryHandler();
export const config = { path: '/api/delivery', rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain'] } };

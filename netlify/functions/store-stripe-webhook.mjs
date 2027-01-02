// /api/store-stripe-webhook/:storeId: what happened to ticket payments in a store's own Stripe account.
// Each store's address has its own signing secret. Payments in the site's account come in through
// stripe-webhook.cts instead. Payments for local deliveries come in here too.
import { createDeliveryDesk } from './utils/delivery-desk.mjs';
import { createTicketOffice } from './utils/event-ticket-orders.mjs';
import { readPlan } from './utils/plan-guests.mjs';
import { createStoreStripe, WEBHOOK_EVENTS } from './utils/store-stripe.mjs';
import { airtable } from './store-settings.mjs';

export function createStoreWebhookHandler({ accounts = createStoreStripe(), office = createTicketOffice({ loadPlan: readPlan, loadStore: id => airtable(`Stores/${id}`), accounts }), deliveries = createDeliveryDesk({ live: true, accounts }) } = {}) {
    return async function storeStripeWebhook(request, context) {
        if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
        const storeId = context?.params?.storeId || '';
        if (!/^rec[A-Za-z0-9]{10,20}$/.test(storeId)) return new Response('Not found', { status: 404 });
        let received;
        try {
            received = await accounts.readEvent(storeId, Buffer.from(await request.arrayBuffer()), request.headers.get('stripe-signature'));
        } catch (error) {
            if (error?.status === 404) return new Response('Not found', { status: 404 });
            console.error('[store-stripe-webhook] An event could not be verified.', { storeId, type: error?.type });
            return new Response('Could not verify', { status: error?.type === 'StripeSignatureVerificationError' ? 400 : 503 });
        }
        const { account, event } = received;
        try {
            const { object } = event.data;
            const intentId = event.type === 'charge.refunded' ? object.payment_intent : object.id;
            // Stripe copies a payment's metadata to its charge.
            if (WEBHOOK_EVENTS.includes(event.type) && typeof intentId === 'string') await (object.metadata?.deliveryOrderId ? deliveries : office).fromStripe(account, intentId);
            return Response.json({ received: true });
        } catch (error) {
            console.error('[store-stripe-webhook] An event could not be handled.', { storeId, name: error?.name, code: typeof error?.code === 'string' ? error.code : null });
            return new Response('Try again', { status: 500 }); // Stripe sends it again
        }
    };
}

export default createStoreWebhookHandler();
export const config = { path: '/api/store-stripe-webhook/:storeId' };

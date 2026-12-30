// /api/store-stripe: the Stripe account a store's ticket sales go to. The store's publishers only.
// Saved keys are never sent back (utils/store-stripe.mjs).
//
//   GET  ?storeId                                               what is connected
//   POST { storeId, action: 'connect', publishableKey, secretKey }
//        { storeId, action: 'webhook', webhookSecret } | { action: 'add-webhook' } | { action: 'disconnect' }
import { loadStoreForPublisher } from './store-settings.mjs';
import { createStoreStripe } from './utils/store-stripe.mjs';
import { isRecordId, requestUser } from './utils/wtf-directory.mjs';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

export function createStoreStripeHandler({ accounts = createStoreStripe(), authenticate = requestUser, loadStore = loadStoreForPublisher } = {}) {
    return async function storeStripe(request) {
        try {
            if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
            const user = authenticate(request);
            if (!user) return json(401, { error: 'Sign in as a store publisher to connect Stripe.' });
            const input = request.method === 'GET' ? Object.fromEntries(new URL(request.url).searchParams) : await request.json().catch(() => null);
            if (!isRecordId(input?.storeId)) return json(400, { error: 'Choose a store.' });
            const { storeId, action } = input;
            await loadStore(storeId, user);
            if (request.method === 'POST') {
                if (action === 'connect') await accounts.connect(storeId, input, user.userId);
                else if (action === 'webhook') await accounts.setWebhook(storeId, input.webhookSecret);
                else if (action === 'add-webhook') await accounts.addWebhook(storeId);
                else if (action === 'disconnect') await accounts.disconnect(storeId);
                else return json(400, { error: 'Unknown request.' });
            }
            return json(200, await accounts.view(storeId));
        } catch (error) {
            if (error?.status) return json(error.status, { error: error.message });
            console.error('[store-stripe]', { name: error?.name, type: error?.type });
            return json(503, { error: 'Stripe settings are temporarily unavailable. Try again shortly.' });
        }
    };
}

export default createStoreStripeHandler();
export const config = { path: '/api/store-stripe' };

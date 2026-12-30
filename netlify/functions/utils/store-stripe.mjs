// Which Stripe account a store's ticket sales go to. A store connects its own on its dashboard; the
// secret key and webhook secret are encrypted, never leave the server, and are shared by every release.
// Money is never collected for another business: only the stores below, which are the same business as
// the site's own account, may use that one. Any other store has no card payments until it connects one.
import Stripe from 'stripe';
import { decryptSecret, encryptSecret } from './secret-box.mjs';
import { sharedRecords } from './shared-record.mjs';

export const SITE_ACCOUNT_STORES = new Set([
    'reclj1bpe0wjlZsFz', // Tyler's Mystery Tours
    'recx8Hr74G465mJCd', // Union Machine Works
    'rec6IzKIQItf4RXAP', // whatthefun.wtf
]);
export const WEBHOOK_EVENTS = ['payment_intent.succeeded', 'payment_intent.processing', 'payment_intent.payment_failed', 'charge.refunded'];
export const webhookAddress = (storeId, base = process.env.URL || 'https://whatthefun.wtf') => new URL(`/api/store-stripe-webhook/${storeId}`, base).href;

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const makeStripe = key => new Stripe(key, { maxNetworkRetries: 1, timeout: 15000 });
const isTest = key => /^(?:pk|sk|rk)_test_/.test(key || '');
// Newer keys start with their account's id, so both keys can be checked to be for the same account.
const accountPart = key => /^(?:pk|sk|rk)_(?:test|live)_(51[A-Za-z0-9]{14})/.exec(key || '')?.[1] || null;
const sameAccount = (a, b) => a === b || (isTest(a) === isTest(b) && accountPart(a) !== null && accountPart(a) === accountPart(b));

function checkKeys(publishableKey, secretKey) {
    if (/^(?:sk|rk)_/.test(publishableKey)) fail(400, 'That first key is a secret key. Put the one that starts with pk_ there.');
    if (!/^pk_(?:live|test)_[A-Za-z0-9]{10,200}$/.test(publishableKey)) fail(400, 'The publishable key starts with pk_live_.');
    if (!/^(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,200}$/.test(secretKey)) fail(400, 'The secret key starts with sk_live_ or rk_live_.');
    if (isTest(publishableKey) !== isTest(secretKey)) fail(400, 'One of these is a test key and the other is live. Use two of the same kind.');
    if (accountPart(publishableKey) && accountPart(secretKey) && !sameAccount(publishableKey, secretKey)) fail(400, 'These two keys are from different Stripe accounts.');
}

const refused = error => (error?.type === 'StripeAuthenticationError' ? 'Stripe didn’t accept that secret key. Copy it again from Stripe.'
    : error?.type === 'StripePermissionError' ? 'That key isn’t allowed to take payments. In Stripe, give it write access to PaymentIntents, and read access to Charges.'
        : 'Stripe couldn’t be reached. Try again shortly.');

export function createStoreStripe({ records = sharedRecords('store-stripe'), encrypt = encryptSecret, decrypt = decryptSecret, connect = makeStripe, siteKey = () => process.env.STRIPE_SECRET_KEY } = {}) {
    const open = (saved, storeId) => {
        let secret;
        try { secret = decrypt(saved.secret); } catch { return null; }
        return { source: 'store', storeId, stripe: connect(secret), publishableKey: saved.publishableKey, test: isTest(saved.publishableKey) };
    };
    const site = storeId => (SITE_ACCOUNT_STORES.has(storeId) && siteKey() ? { source: 'site', storeId, stripe: connect(siteKey()), publishableKey: null, test: isTest(siteKey()) } : null);

    return {
        /** What the dashboard may see: never a secret. */
        async view(storeId) {
            const saved = await records.read(storeId);
            return {
                uses: saved ? 'store' : site(storeId) ? 'site' : 'none',
                sharesSite: SITE_ACCOUNT_STORES.has(storeId),
                account: saved && { publishableKey: saved.publishableKey, test: isTest(saved.publishableKey), connectedAt: saved.connectedAt, webhook: Boolean(saved.webhookSecret), readable: Boolean(open(saved, storeId)) },
                webhookUrl: webhookAddress(storeId), webhookEvents: WEBHOOK_EVENTS,
            };
        },
        async connect(storeId, { publishableKey = '', secretKey = '' }, userId) {
            const [publishable, secret] = [String(publishableKey).trim(), String(secretKey).trim()];
            checkKeys(publishable, secret);
            // Reading payments shows the key works, without creating anything.
            await connect(secret).paymentIntents.list({ limit: 1 }).catch(error => fail(400, refused(error)));
            await records.change(storeId, saved => ({
                publishableKey: publishable, secret: encrypt(secret), connectedAt: new Date().toISOString(), connectedBy: userId,
                // New keys for the same account keep its webhook.
                ...(saved?.webhookSecret && sameAccount(saved.publishableKey, publishable) && { webhookSecret: saved.webhookSecret }),
            }));
        },
        async setWebhook(storeId, value) {
            const secret = String(value || '').trim();
            if (!/^whsec_[A-Za-z0-9+/=]{10,200}$/.test(secret)) fail(400, 'The signing secret starts with whsec_.');
            await records.change(storeId, saved => (saved ? { ...saved, webhookSecret: encrypt(secret) } : fail(409, 'Connect the Stripe account first.')));
        },
        /** Adds the webhook in the store's own Stripe account, so nobody has to copy an address or a secret. */
        async addWebhook(storeId) {
            const saved = await records.read(storeId);
            const account = saved && open(saved, storeId);
            if (!account) fail(409, 'Connect the Stripe account first.');
            const url = webhookAddress(storeId);
            const endpoint = await account.stripe.webhookEndpoints.create({ url, enabled_events: WEBHOOK_EVENTS, description: 'Event tickets on WhatTheFun' })
                .catch(error => fail(409, error?.type === 'StripePermissionError' ? 'That key isn’t allowed to add webhooks. Add it in Stripe yourself with the address below.' : refused(error)));
            await records.change(storeId, latest => (latest ? { ...latest, webhookSecret: encrypt(endpoint.secret) } : undefined));
        },
        disconnect: storeId => records.remove(storeId),
        /** The account a store's guests pay into, or null when it can't take cards. */
        async forStore(storeId) {
            const saved = await records.read(storeId);
            return saved ? open(saved, storeId) : site(storeId);
        },
        /** The account an order was paid into, or null when the store has since moved to another one. */
        async forOrder(order) {
            if (order.account?.source === 'site') return site(order.storeId);
            const saved = await records.read(order.storeId);
            return saved && sameAccount(saved.publishableKey, order.account?.publishableKey) ? open(saved, order.storeId) : null;
        },
        /** Checks that an event is from the store's own Stripe account. Throws when it isn't. */
        async readEvent(storeId, payload, signature) {
            const saved = await records.read(storeId);
            const account = saved && open(saved, storeId);
            if (!account || !saved.webhookSecret) fail(404, 'Webhook not set up');
            return { account, event: account.stripe.webhooks.constructEvent(payload, signature, decrypt(saved.webhookSecret)) };
        },
    };
}

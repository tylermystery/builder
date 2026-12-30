import assert from 'node:assert/strict';
import { test } from 'node:test';
import Stripe from 'stripe';
import { createStoreStripeHandler } from '../netlify/functions/store-stripe.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { createStoreStripe } from '../netlify/functions/utils/store-stripe.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

process.env.CRM_TOKEN_ENCRYPTION_KEY = 'test-encryption-key';
const tours = 'reclj1bpe0wjlZsFz', other = 'recehnZUeRPJuwov1';
const key = (kind, account = 'AAAAAAAAAAAAAA', mode = 'live') => `${kind}_${mode}_51${account}restOfTheKey`;
const WEBHOOK = `whsec_${'a'.repeat(24)}`;

function shop(client = {}) {
    const blobs = memoryBlobs();
    const used = [];
    const real = new Stripe('sk_test_x');
    const connect = secret => { used.push(secret); return { webhooks: real.webhooks, paymentIntents: { list: async () => ({ data: [] }) }, webhookEndpoints: { create: async input => ({ ...input, secret: WEBHOOK }) }, ...client }; };
    return { accounts: createStoreStripe({ records: sharedRecords('stripe', blobs), connect, siteKey: () => 'sk_live_site' }), blobs, used };
}

test('only the related shops use the site’s account; any other has none until it connects its own', async () => {
    const { accounts } = shop();
    for (const id of [tours, 'recx8Hr74G465mJCd', 'rec6IzKIQItf4RXAP']) assert.equal((await accounts.forStore(id)).source, 'site');
    assert.equal(await accounts.forStore(other), null);
    assert.equal((await accounts.view(other)).uses, 'none');
    await accounts.connect(other, { publishableKey: key('pk'), secretKey: key('sk') }, 'recMe');
    assert.equal((await accounts.forStore(other)).source, 'store');
    // A shop on the shared account moves to its own the same way, and back.
    await accounts.connect(tours, { publishableKey: key('pk'), secretKey: key('rk') }, 'recMe');
    assert.equal((await accounts.forStore(tours)).source, 'store');
    assert.equal((await accounts.forOrder({ storeId: tours, account: { source: 'site' } })).source, 'site', 'earlier orders still find their payment');
    await accounts.disconnect(tours);
    assert.equal((await accounts.forStore(tours)).source, 'site');
});

test('secrets are encrypted and never sent to the page', async () => {
    const { accounts, blobs, used } = shop();
    const handler = createStoreStripeHandler({ accounts, authenticate: () => ({ userId: 'recMe' }), loadStore: async () => ({}) });
    const post = async body => { const response = await handler(new Request('https://example.test/api/store-stripe', { method: 'POST', body: JSON.stringify({ storeId: other, ...body }) })); return [response.status, await response.text()]; };
    const [status, text] = await post({ action: 'connect', publishableKey: ` ${key('pk')} `, secretKey: key('sk') });
    assert.equal(status, 200);
    const [, after] = await post({ action: 'webhook', webhookSecret: WEBHOOK });
    for (const secret of [key('sk'), WEBHOOK]) assert.ok(!(text + after + blobs.entries.get(other).text).includes(secret));
    assert.equal(JSON.parse(after).account.webhook, true);
    assert.ok(used.includes(key('sk')));
});

test('keys that can’t work are refused with the reason', async () => {
    const { accounts } = shop();
    const refuses = (publishableKey, secretKey, reason) => assert.rejects(accounts.connect(other, { publishableKey, secretKey }, 'recMe'), error => error.status === 400 && reason.test(error.message));
    await refuses(key('sk'), key('sk'), /secret key/);
    await refuses(key('pk'), key('pk'), /starts with sk_live_/);
    await refuses(key('pk'), key('sk', undefined, 'test'), /test key/);
    await refuses(key('pk'), key('sk', 'BBBBBBBBBBBBBB'), /different Stripe accounts/);
    const denied = shop({ paymentIntents: { list: async () => { throw Object.assign(new Error('no'), { type: 'StripeAuthenticationError' }); } } });
    await assert.rejects(denied.accounts.connect(other, { publishableKey: key('pk'), secretKey: key('sk') }, 'recMe'), /didn’t accept that secret key/);
    assert.equal(await denied.accounts.forStore(other), null);
});

test('events are only believed with the store’s own signing secret', async () => {
    const { accounts } = shop();
    const stripe = new Stripe('sk_test_x');
    await accounts.connect(other, { publishableKey: key('pk'), secretKey: key('sk') }, 'recMe');
    const payload = JSON.stringify({ id: 'evt_1', object: 'event', type: 'payment_intent.succeeded', data: { object: {} } });
    const sign = secret => stripe.webhooks.generateTestHeaderString({ payload, secret });
    await assert.rejects(accounts.readEvent(other, payload, sign(WEBHOOK)), error => error.status === 404, 'not set up yet');
    await accounts.addWebhook(other);
    assert.equal((await accounts.readEvent(other, payload, sign(WEBHOOK))).event.id, 'evt_1');
    await assert.rejects(accounts.readEvent(other, payload, sign('whsec_another')), error => error.type === 'StripeSignatureVerificationError');
    // New keys for the same account keep the webhook; another account needs its own.
    await accounts.connect(other, { publishableKey: `${key('pk')}2`, secretKey: `${key('sk')}2` }, 'recMe');
    assert.equal((await accounts.view(other)).account.webhook, true);
    await accounts.connect(other, { publishableKey: key('pk', 'BBBBBBBBBBBBBB'), secretKey: key('sk', 'BBBBBBBBBBBBBB') }, 'recMe');
    assert.equal((await accounts.view(other)).account.webhook, false);
    assert.equal(await accounts.forOrder({ storeId: other, account: { source: 'store', publishableKey: key('pk') } }), null);
});

test('only the store’s publishers', async () => {
    const { accounts } = shop();
    const refused = createStoreStripeHandler({ accounts, authenticate: () => ({ userId: 'recMe' }), loadStore: async () => { throw Object.assign(new Error('Only publishers'), { status: 403 }); } });
    assert.equal((await refused(new Request(`https://example.test/api/store-stripe?storeId=${other}`))).status, 403);
    assert.equal((await createStoreStripeHandler({ accounts, authenticate: () => null })(new Request(`https://example.test/api/store-stripe?storeId=${other}`))).status, 401);
});

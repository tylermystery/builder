const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const Stripe = require('stripe');
const loadPaymentEntry = require('./helpers/load-payment-entry.cjs');

test('the native Stripe webhook verifies the original request bytes', async context => {
    const originalEnv = Object.fromEntries(['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'].map(key => [key, process.env[key]]));
    const signingSecret = randomUUID();
    process.env.STRIPE_SECRET_KEY = 'test-only';
    process.env.STRIPE_WEBHOOK_SECRET = signingSecret;
    context.after(() => {
        for (const [key, value] of Object.entries(originalEnv)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    context.mock.method(console, 'log', () => {});
    context.mock.method(console, 'error', () => {});

    const entry = loadPaymentEntry('stripe-webhook');
    assert.equal(entry.handler, undefined);
    const payload = '{ "type": "test.event", "data": {"object": {"name": "Café"}} }\n';
    const signature = Stripe('test-only').webhooks.generateTestHeaderString({ payload, secret: signingSecret });
    const url = 'https://example.test/api/stripe-webhook';
    const signed = await entry.default(new Request(url, { method: 'POST', headers: { 'Stripe-Signature': signature }, body: payload }));
    assert.equal(signed.status, 200);
    assert.deepEqual(await signed.json(), { received: true });

    const altered = await entry.default(new Request(url, { method: 'POST', headers: { 'Stripe-Signature': signature }, body: payload.trim() }));
    assert.equal(altered.status, 400);
});

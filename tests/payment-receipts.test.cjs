const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const { SENDER_EMAIL } = require('../netlify/functions/utils/email-config');

const utils = '../netlify/functions/utils/';
const intentId = 'pi_test12345678';
const sessionId = 'recPlan';

function fixture(context, { contactEmail, status = 'succeeded', metadata = {}, failFor } = {}) {
    context.mock.method(console, 'log', () => {});
    context.mock.method(console, 'warn', () => {});
    context.mock.method(console, 'error', () => {});
    const emails = [];
    const f = { failFor };
    const intent = {
        id: intentId, status, amount: 10330, created: 1766000000, payment_method_types: ['card'],
        payment_method: { type: 'card' },
        metadata: { sessionId, customerEmail: 'customer@example.test', customerName: 'Pat', baseAmountInCents: '10000', processingFeeInCents: '330', ...metadata },
    };
    const session = { id: sessionId, fields: { Name: 'Team day', Stores: ['recStore'], PaymentHistory: JSON.stringify([{ amount: 103.3, note: 'Stripe Payment', paymentIntentId: intentId }]) } };
    const stripe = {
        paymentIntents: {
            retrieve: async () => structuredClone(intent),
            update: async (_, changes) => { Object.assign(intent.metadata, changes.metadata); },
        },
        webhooks: { constructEvent: () => ({ id: 'evt', type: `payment_intent.${status}`, data: { object: structuredClone(intent) } }) },
    };
    const fetch = async (url, options = {}) => {
        const table = new URL(url).pathname.split('/').at(-2);
        if (options.method === 'PATCH') Object.assign(session.fields, JSON.parse(options.body).fields);
        const record = table === 'Sessions' ? session : { id: 'recStore', fields: { Name: 'Store', ContactEmail: contactEmail } };
        return { ok: true, status: 200, json: async () => structuredClone(record) };
    };
    // Runs waiting operations one at a time, like the database lock.
    let queue = Promise.resolve();
    const withPaymentLedgerLock = (_, operation) => (queue = queue.catch(() => {}).then(() => operation({})));

    const originalSecret = process.env.STRIPE_WEBHOOK_SECRET;
    process.env.STRIPE_WEBHOOK_SECRET = 'test-only';
    const original = Module._load;
    for (const name of ['payment-receipts', 'send-payment-receipt', 'stripe-webhook', 'checkout-emails']) delete require.cache[require.resolve(utils + name)];
    Module._load = function(request, parent, isMain) {
        if (request === 'stripe') return () => stripe;
        if (request === 'node-fetch') return fetch;
        if (request === '@sendgrid/mail') return { setApiKey() {}, send: async mail => { if (mail.to === f.failFor) throw new Error('Rejected'); emails.push(mail); } };
        if (request === './payment-ledger-lock') return { withPaymentLedgerLock };
        if (request === './promotions-redeem') return { recordPromotionRedemption: async () => ({}) };
        if (request === './crowdfund-contributions') return { recordCrowdfundContribution: async () => ({}) };
        return original.call(this, request, parent, isMain);
    };
    let page, webhook;
    try {
        page = require(utils + 'send-payment-receipt').handleSendPaymentReceipt;
        webhook = require(utils + 'stripe-webhook').handleStripeWebhook;
    } finally {
        Module._load = original;
        if (originalSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = originalSecret;
    }
    const post = body => new Request('https://example.test/', { method: 'POST', body: JSON.stringify(body) });
    const fromPage = async (body = { paymentIntentId: intentId }) => {
        const response = await page(post(body));
        return { status: response.status, data: await response.json() };
    };
    return Object.assign(f, { emails, session, fromPage, fromWebhook: () => webhook(post({})) });
}

test('a card payment emails the purchaser and the store’s order notification email', async context => {
    const f = fixture(context, { contactEmail: 'orders@example.test' });
    // Browser-supplied recipients and amounts are ignored.
    const result = await f.fromPage({ paymentIntentId: intentId, customerEmail: 'other@example.test', amount: 1 });
    assert.deepEqual(result, { status: 200, data: { customerEmailed: true, storeEmailed: true } });
    assert.deepEqual(f.emails.map(m => m.to), ['customer@example.test', 'orders@example.test']);
    assert.deepEqual(f.emails.map(m => m.from.email), [SENDER_EMAIL, SENDER_EMAIL]);
    assert.deepEqual(f.emails.map(m => m.replyTo), ['orders@example.test', 'customer@example.test']);
    for (const mail of f.emails) assert.ok(mail.html.includes('$103.30'));
});

test('a store without a notification email falls back to the platform’s', async context => {
    const f = fixture(context);
    await f.fromPage();
    assert.deepEqual(f.emails.map(m => m.to), ['customer@example.test', SENDER_EMAIL]);
});

test('the page and the Stripe webhook together send each email once and count the payment once', async context => {
    const f = fixture(context, { contactEmail: 'orders@example.test' });
    const [page, webhook] = await Promise.all([f.fromPage(), f.fromWebhook()]);
    assert.equal(page.status, 200);
    assert.equal(webhook.status, 200);
    await f.fromPage();
    assert.equal(f.emails.length, 2);
    assert.equal(f.session.fields['Amount Received'], 103.3);
});

test('after a failure only the missing email is retried', async context => {
    const f = fixture(context, { contactEmail: 'orders@example.test', failFor: 'orders@example.test' });
    assert.deepEqual((await f.fromPage()).data, { customerEmailed: true, storeEmailed: false });
    assert.equal((await f.fromWebhook()).status, 500);
    f.failFor = null;
    assert.deepEqual((await f.fromPage()).data, { customerEmailed: true, storeEmailed: true });
    assert.deepEqual(f.emails.map(m => m.to), ['customer@example.test', 'orders@example.test']);
});

test('incomplete or invalid payments send nothing', async context => {
    const f = fixture(context, { status: 'requires_payment_method' });
    assert.equal((await f.fromPage()).status, 409);
    assert.equal((await f.fromPage({ paymentIntentId: '../customers' })).status, 400);
    assert.equal((await f.fromPage(null)).status, 400);
    assert.equal(f.emails.length, 0);
});

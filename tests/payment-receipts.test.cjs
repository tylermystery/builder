const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const { SENDER_EMAIL } = require('../netlify/functions/utils/email-config');

const utils = '../netlify/functions/utils/';
const intentId = 'pi_test12345678';
const sessionId = 'recPlan';

function fixture(context, { contactEmail, status = 'succeeded', metadata = {}, failing } = {}) {
    context.mock.method(console, 'log', () => {});
    context.mock.method(console, 'warn', () => {});
    context.mock.method(console, 'error', () => {});
    const emails = [];
    const f = { failing };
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
    for (const name of ['payment-receipts', 'card-payment-ledger', 'send-payment-receipt', 'stripe-webhook', 'checkout-emails']) delete require.cache[require.resolve(utils + name)];
    Module._load = function(request, parent, isMain) {
        if (request === 'stripe') return () => stripe;
        if (request === 'node-fetch') return fetch;
        if (request === '@sendgrid/mail') return { setApiKey() {}, send: async mail => { if (f.failing) throw new Error('Rejected'); emails.push(mail); } };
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

const customer = 'customer@example.test';
const orders = 'orders@example.test';

test('a card payment sends one group email to the purchaser and the store’s order notification email', async context => {
    const f = fixture(context, { contactEmail: orders });
    // Browser-supplied recipients and amounts are ignored.
    const result = await f.fromPage({ paymentIntentId: intentId, customerEmail: 'other@example.test', amount: 1 });
    assert.deepEqual(result, { status: 200, data: { recorded: true, customerEmailed: true, storeEmailed: true } });
    assert.equal(f.emails.length, 1);
    const [mail] = f.emails;
    assert.deepEqual(mail.to, [customer, orders]);
    assert.equal(mail.from.email, SENDER_EMAIL);
    assert.ok(mail.html.includes('$103.30'));
    assert.ok(mail.html.includes('Pat (customer@example.test)'));
    // What the real mail library would put on the wire: one message, both addressees.
    const { classes } = require('@sendgrid/helpers');
    const wire = JSON.parse(JSON.stringify(classes.Mail.create(mail)));
    assert.deepEqual(wire.personalizations.map(p => p.to), [[{ email: customer }, { email: orders }]]);
    assert.deepEqual(wire.reply_to_list, [{ email: customer }, { email: orders }]);
    assert.equal(wire.reply_to, undefined);
});

test('a store without a notification email falls back to the platform’s', async context => {
    const f = fixture(context);
    await f.fromPage();
    assert.deepEqual(f.emails.map(m => m.to), [[customer, SENDER_EMAIL]]);
});

test('without a usable purchaser address the store is still notified', async context => {
    const f = fixture(context, { contactEmail: orders, metadata: { customerEmail: '' } });
    assert.deepEqual((await f.fromPage()).data, { recorded: true, customerEmailed: false, storeEmailed: true });
    assert.deepEqual(f.emails.map(m => m.to), [orders]);
});

test('the page and the Stripe webhook together send one email and count the payment once', async context => {
    const f = fixture(context, { contactEmail: orders });
    const [page, webhook] = await Promise.all([f.fromPage(), f.fromWebhook()]);
    assert.equal(page.status, 200);
    assert.equal(webhook.status, 200);
    await f.fromPage();
    assert.equal(f.emails.length, 1);
    assert.equal(f.session.fields['Amount Received'], 100, 'the fee does not count towards the plan');
    assert.equal(JSON.parse(f.session.fields.PaymentHistory).length, 1);
});

test('a failed receipt is reported and can be retried', async context => {
    const f = fixture(context, { contactEmail: orders, failing: true });
    assert.deepEqual((await f.fromPage()).data, { recorded: true, customerEmailed: false, storeEmailed: false });
    assert.equal((await f.fromWebhook()).status, 500);
    f.failing = false;
    assert.deepEqual((await f.fromPage()).data, { recorded: true, customerEmailed: true, storeEmailed: true });
    assert.equal(f.emails.length, 1);
});

test('incomplete or invalid payments send nothing', async context => {
    const f = fixture(context, { status: 'requires_payment_method' });
    assert.equal((await f.fromPage()).status, 409);
    assert.equal((await f.fromPage({ paymentIntentId: '../customers' })).status, 400);
    assert.equal((await f.fromPage(null)).status, 400);
    assert.equal(f.emails.length, 0);
});

test('the page records the payment without the webhook, leaving out the fee, tip and chip-in', async context => {
    const f = fixture(context, { contactEmail: orders, metadata: { tipInCents: '1000', planAmountInCents: '8500' } });
    f.session.fields.PaymentHistory = '';
    assert.equal((await f.fromPage()).data.recorded, true);
    const [entry] = JSON.parse(f.session.fields.PaymentHistory);
    assert.deepEqual([entry.amount, entry.planAmount, entry.processingFee, entry.tip, entry.status, entry.paymentIntentId], [103.3, 85, 3.3, 10, 'succeeded', intentId]);
    assert.equal(f.session.fields['Amount Received'], 85);
    assert.match(f.emails[0].html, /Tip<\/span><span>\$10\.00/);
});

test('older records that are not a list are kept when a payment is added', async context => {
    const f = fixture(context, { contactEmail: orders });
    Object.assign(f.session.fields, { PaymentHistory: 'Payment of $466.20 made on 9/21/2025.', 'Amount Received': 466.2 });
    await f.fromPage();
    const history = JSON.parse(f.session.fields.PaymentHistory);
    assert.deepEqual([history.length, history[0].amount, f.session.fields['Amount Received']], [2, 466.2, 566.2]);
    assert.match(history[0].note, /9\/21\/2025/);
});

test('the receipt for linked plans lists what went to each', async context => {
    const f = fixture(context, { contactEmail: orders, metadata: { planAmountInCents: '10000', planShares0: 'recPlanAAAAAAAAAA:12000,recPlanBBBBBBBBBB:-2000' } });
    f.session.fields.PaymentHistory = '[]';
    assert.equal((await f.fromPage()).data.recorded, true);
    assert.match(f.emails[0].html, /Paid towards[\s\S]*\$120\.00[\s\S]*\$20\.00 credit used/);
});

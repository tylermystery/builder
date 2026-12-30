import assert from 'node:assert/strict';
import { test } from 'node:test';
import jwt from 'jsonwebtoken';
import { createEventTicketsHandler } from '../netlify/functions/event-tickets.mjs';
import { createStoreWebhookHandler } from '../netlify/functions/store-stripe-webhook.mjs';
import paymentIntents from '../netlify/functions/create-payment-intent.js';
import { createTicketOffice, salesClosed } from '../netlify/functions/utils/event-ticket-orders.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { buildTicketEmail } from '../netlify/functions/utils/ticket-email.mjs';
import { hostEmails } from '../netlify/functions/utils/plan-hosts.mjs';
import { recordTicketPayment } from '../netlify/functions/utils/ticket-ledger.mjs';
import { creditedAmount, isManualPayment, preserveManualPayments } from '../utils/paymentHistory.mjs';
import { processingFee, ticketAmounts } from '../utils/ticketFees.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

process.env.JWT_SECRET = 'test-secret';
const planId = 'recPlan1111111111', storeId = 'recStore111111111', host = { id: 'recHost1111111111' };

/** Just enough of Stripe: payments that a test moves along by hand. */
function fakeStripe() {
    const intents = new Map();
    return {
        intents,
        paymentIntents: {
            async create(data) { const id = `pi_${intents.size + 1}`; intents.set(id, { id, created: 1800000000, status: 'requires_payment_method', client_secret: `${id}_secret`, ...data }); return intents.get(id); },
            async update(id, data) { return Object.assign(intents.get(id), data); },
            async retrieve(id) { return structuredClone(intents.get(id)); },
            async cancel(id) { const intent = intents.get(id); if (['succeeded', 'processing'].includes(intent.status)) throw new Error('cannot cancel'); intent.status = 'canceled'; return intent; },
        },
    };
}

function event({ ticket = {}, others = {}, join = 'ticket', account = {}, store = {} } = {}) {
    const stripe = fakeStripe();
    const ledger = [];
    const emails = [];
    const plan = { id: planId, fields: { Name: 'Garden party', Stores: [storeId], Date: '2099-06-05', 'Items with Variations': JSON.stringify({ guestPage: { join, items: {}, tickets: { general: { price: 50, max: 4, onSale: true, ...ticket }, ...others } } }) } };
    const stores = { id: storeId, fields: { Name: 'Shop', App_Pay_JSON: '{"venmo":"@shop","zelle":"","check":"Pay to Shop"}', TermsAndConditions: 'No refunds after June.', ContactEmail: 'shop@example.test', ...store } };
    const paid = account && { source: 'store', storeId, stripe, publishableKey: 'pk_live_1', test: false, ...account };
    const accounts = { forStore: async () => paid, forOrder: async () => paid };
    const blobs = memoryBlobs();
    const office = createTicketOffice({
        waiting: sharedRecords('waiting', memoryBlobs()), records: sharedRecords('tickets', blobs), loadPlan: async id => (id === planId ? plan : null), loadStore: async () => stores, accounts,
        record: async (id, order) => { ledger.push([order.status, order.totalCents, order.refundedCents || 0]); }, loadHosts: async () => ['host@example.test'],
        sendEmail: async (kind, { order, hosts }) => { emails.push(`${kind}:${order.quantity}${hosts ? ` to ${hosts.length} host` : ''}`); },
    });
    const orders = () => JSON.parse(blobs.entries.get(planId).text).orders;
    const edit = change => { const saved = { orders: orders() }; change(saved.orders); blobs.entries.set(planId, { text: JSON.stringify(saved), etag: '"edited"' }); };
    return { office, stripe, ledger, emails, orders, edit, plan, account: paid, stores };
}
const guest = (quantity = 1, extra = {}) => ({ quantity, name: 'Ann Lee', email: `ann${Math.random()}@example.test`, type: 'card', totalCents: ticketAmounts(50, quantity, 'card').totalCents, ...extra });
const direct = (quantity = 1, extra = {}) => guest(quantity, { method: 'venmo', totalCents: 5000 * quantity, ...extra });
const says = pattern => error => { assert.match(error.message, pattern); assert.ok(error.status >= 400 && error.status < 500); return true; };

test('the fee is the same as in the plan checkout, and paying directly has none', () => {
    for (const cents of [50, 1999, 5000, 123456]) for (const type of ['card', 'us_bank_account', 'cashapp', 'link']) assert.equal(processingFee(cents, type), paymentIntents.calculateProcessingFee(cents, type), `${cents} ${type}`);
    assert.deepEqual(ticketAmounts(50, 2, 'card'), { unitCents: 5000, ticketCents: 10000, feeCents: 320, totalCents: 10320 });
    assert.equal(ticketAmounts(50, 2).totalCents, 10000);
});

test('a card purchase: held, paid, recorded once and emailed once, however often it is reported', async () => {
    const { office, stripe, ledger, emails, orders, account } = event();
    const { order, clientSecret } = await office.start(planId, guest(2));
    assert.equal(clientSecret, 'pi_1_secret');
    const intent = stripe.intents.get('pi_1');
    assert.equal(intent.amount, 10320);
    assert.equal(intent.metadata.sessionId, undefined, 'never taken for a payment on the plan’s own checkout');
    assert.equal((await office.info(planId)).left, 2);
    assert.equal((await office.finish(planId, { orderId: order.id, key: order.key })).order.status, 'held');
    intent.status = 'succeeded';
    await Promise.all([office.finish(planId, { orderId: order.id, key: order.key }), office.fromStripe(account, 'pi_1')]);
    await office.fromStripe(account, 'pi_1');
    assert.equal(orders()[0].status, 'paid');
    assert.deepEqual(emails, ['confirmed:2 to 1 host']);
    assert.ok(ledger.length >= 1 && ledger.every(entry => entry[0] === 'paid' && entry[1] === 10320));
    const seen = await office.info(planId, { keys: [{ id: order.id, key: order.key }] });
    assert.equal(seen.mine[0].status, 'paid');
    assert.equal(seen.host, undefined);
    assert.deepEqual((await office.info(planId, { keys: [{ id: order.id, key: 'guess' }] })).mine, []);
});

test('the server decides the price, and refuses what can’t be sold', async () => {
    await assert.rejects(event().office.start(planId, guest(2, { totalCents: 100 })), says(/price just changed/));
    await assert.rejects(event().office.start(planId, guest(1.5)), says(/1 to 20/));
    await assert.rejects(event().office.start(planId, guest(1, { email: 'nope' })), says(/valid email/));
    await assert.rejects(event({ ticket: { onSale: false } }).office.start(planId, guest()), says(/aren’t on sale/));
    await assert.rejects(event({ join: 'rsvp' }).office.start(planId, guest()), says(/aren’t on sale/));
    await assert.rejects(event({ ticket: { lastDay: '2020-01-01' } }).office.start(planId, guest()), says(/have ended/));
    await assert.rejects(event({ account: null }).office.start(planId, guest()), says(/can’t take cards/));
    await assert.rejects(event().office.payDirect(planId, direct(1, { method: 'zelle' })), says(/Choose a way to pay/));
});

test('sales end after the last day, in the event’s own time zone', () => {
    const plan = { id: planId, fields: { Date: '2027-06-05T00:00:00.000Z' } };
    assert.equal(salesClosed(plan, {}, new Date('2027-06-06T06:00:00Z')), false, 'still June 5 in California');
    assert.equal(salesClosed(plan, {}, new Date('2027-06-06T08:00:00Z')), true);
    assert.equal(salesClosed(plan, { lastDay: '2027-06-01' }, new Date('2027-06-02T18:00:00Z')), true);
    assert.equal(salesClosed({ id: planId, fields: {} }, {}), false, 'no date yet');
});

test('the limit holds when many people buy at once', async () => {
    const { office, orders } = event({ ticket: { max: 5 } });
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => office.start(planId, guest(2))));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 2);
    assert.equal(orders().reduce((sum, order) => sum + order.quantity, 0), 4);
    await assert.rejects(office.start(planId, guest(2)), says(/Only 1 ticket is left/));
    await office.payDirect(planId, direct(1));
    await assert.rejects(office.start(planId, guest(1)), says(/Sold out/));
});

test('spots nobody paid for are freed, but only after the payment was cancelled in Stripe', async () => {
    const { office, stripe, orders, edit } = event();
    await office.start(planId, guest(3));
    await office.start(planId, guest(1));
    assert.equal((await office.info(planId)).left, 0);
    edit(all => all.forEach(order => { order.heldUntil = new Date(0).toISOString(); }));
    stripe.intents.get('pi_2').status = 'succeeded'; // paid at the last moment, and no webhook came
    assert.equal((await office.info(planId)).left, 3);
    assert.equal(stripe.intents.get('pi_1').status, 'canceled');
    assert.deepEqual(orders().map(order => order.status), ['expired', 'paid']);
});

test('trying again after a declined card changes the same order; closing the window gives the spots back', async () => {
    const { office, stripe, orders } = event();
    const buyer = guest(1);
    const first = (await office.start(planId, buyer)).order;
    const again = await office.start(planId, { ...buyer, quantity: 3, type: 'us_bank_account', totalCents: ticketAmounts(50, 3, 'us_bank_account').totalCents, orderId: first.id, key: first.key });
    assert.equal(again.order.id, first.id);
    assert.equal(stripe.intents.size, 1);
    assert.equal(stripe.intents.get('pi_1').amount, 15120);
    assert.equal(orders().length, 1);
    await assert.rejects(office.finish(planId, { orderId: first.id, key: 'guess' }, true), says(/could not be found/));
    await office.finish(planId, { orderId: first.id, key: first.key }, true);
    assert.equal((await office.info(planId)).left, 4);
});

test('bank payments hold the spots while they are on their way, and give them back when they fail', async () => {
    const { office, stripe, ledger, emails, account } = event();
    const { order } = await office.start(planId, guest(1, { type: 'us_bank_account', totalCents: ticketAmounts(50, 1, 'us_bank_account').totalCents }));
    const intent = stripe.intents.get('pi_1');
    intent.status = 'processing';
    assert.equal((await office.finish(planId, order && { orderId: order.id, key: order.key })).order.status, 'processing');
    assert.equal((await office.info(planId)).left, 3);
    intent.status = 'requires_payment_method';
    await office.fromStripe(account, 'pi_1');
    assert.equal((await office.info(planId)).left, 4);
    assert.deepEqual(ledger.map(([status]) => status), ['processing', 'failed']);
    assert.deepEqual(emails, ['processing:1 to 1 host', 'failed:1']);
});

test('direct payments wait for the host; a repeated request is one order', async () => {
    const { office, ledger, emails } = event();
    const ids = { orderId: crypto.randomUUID(), key: crypto.randomUUID() };
    const buyer = direct(2, ids);
    await office.payDirect(planId, buyer);
    await office.payDirect(planId, buyer);
    let { host: view, left } = await office.info(planId, { manages: true });
    assert.deepEqual([view.sold, view.waiting, view.collectedCents, view.orders.length, left], [0, 2, 0, 1, 2]);
    assert.deepEqual(ledger, []);
    await office.byHand(planId, { orderId: ids.orderId, action: 'paid' }, host);
    await assert.rejects(office.byHand(planId, { orderId: ids.orderId, action: 'paid' }, host), says(/just changed/));
    ({ host: view } = await office.info(planId, { manages: true }));
    assert.deepEqual([view.sold, view.collectedCents], [2, 10000]);
    await office.byHand(planId, { orderId: ids.orderId, action: 'refunded' }, host);
    assert.equal((await office.info(planId)).left, 4);
    assert.deepEqual(ledger.map(([status]) => status), ['paid', 'refunded']);
    assert.deepEqual(emails, ['reserved:2 to 1 host', 'confirmed:2']);
});

test('a cancelled reservation frees its spots and tells the guest; three unpaid orders is the most for one address', async () => {
    const { office, emails } = event();
    const email = 'same@example.test';
    const { order } = await office.payDirect(planId, direct(1, { email }));
    await office.payDirect(planId, direct(1, { email }));
    await office.payDirect(planId, direct(1, { email }));
    await assert.rejects(office.payDirect(planId, direct(1, { email })), says(/already unpaid orders/));
    await office.byHand(planId, { orderId: order.id, action: 'cancelled' }, host);
    assert.equal((await office.info(planId)).left, 2);
    assert.equal(emails.at(-1), 'cancelled:1');
});

test('a card refund counts once Stripe shows it', async () => {
    const { office, stripe, ledger, account } = event();
    const { order } = await office.start(planId, guest(2));
    const intent = Object.assign(stripe.intents.get('pi_1'), { status: 'succeeded', latest_charge: { amount_refunded: 0, payment_method_details: { type: 'card' } } });
    await office.fromStripe(account, 'pi_1');
    await assert.rejects(office.byHand(planId, { orderId: order.id, action: 'refunded' }, host), says(/doesn’t show this refund yet/));
    intent.latest_charge.amount_refunded = 2500;
    await assert.rejects(office.byHand(planId, { orderId: order.id, action: 'refunded' }, host), says(/\$25\.00 refunded.*still count/));
    assert.equal((await office.info(planId, { manages: true })).host.collectedCents, 7500);
    intent.latest_charge.amount_refunded = 10000; // everything but the fee
    await office.byHand(planId, { orderId: order.id, action: 'refunded' }, host);
    assert.equal((await office.info(planId)).left, 4);
    assert.deepEqual(ledger, [['paid', 10320, 0], ['paid', 10320, 2500], ['refunded', 10320, 10000]]);
});

test('test-mode orders never count as money', async () => {
    const { office, stripe, ledger, account } = event({ account: { test: true } });
    await office.start(planId, guest(1));
    stripe.intents.get('pi_1').status = 'succeeded';
    await office.fromStripe(account, 'pi_1');
    const { host: view } = await office.info(planId, { manages: true });
    assert.deepEqual([view.sold, view.collectedCents, view.orders[0].test, ledger.length], [1, 0, true, 0]);
});

test('another store’s Stripe account can’t settle an order', async () => {
    const { office, stripe, orders, account } = event();
    await office.start(planId, guest(1));
    stripe.intents.get('pi_1').status = 'succeeded';
    assert.equal(await office.fromStripe({ ...account, storeId: 'recOther111111111' }, 'pi_1'), false);
    assert.equal(await office.fromStripe({ ...account, source: 'site' }, 'pi_1'), false);
    assert.equal(orders()[0].status, 'held');
});

test('a payment that couldn’t be recorded on the plan is recorded later', async () => {
    const { stripe, account, plan, stores } = event();
    const blobs = memoryBlobs();
    let down = true;
    let recorded = 0;
    const office = createTicketOffice({ records: sharedRecords('t', blobs), loadPlan: async () => plan, loadStore: async () => stores, accounts: { forStore: async () => account, forOrder: async () => account },
        record: async () => { if (down) throw new Error('Airtable is down'); recorded += 1; }, sendEmail: async () => {} });
    await office.start(planId, guest(1));
    stripe.intents.get('pi_1').status = 'succeeded';
    await assert.rejects(office.fromStripe(account, 'pi_1'), /Airtable/, 'so Stripe sends it again');
    down = false;
    await office.fromStripe(account, 'pi_1');
    assert.equal(recorded, 1);
});

test('store terms, with an addition or a replacement', async () => {
    const terms = async ticket => (await event({ ticket }).office.info(planId)).terms;
    assert.equal(await terms({}), 'No refunds after June.');
    assert.equal(await terms({ terms: 'Bring a coat.' }), 'No refunds after June.\n\nBring a coat.');
    assert.equal(await terms({ terms: 'Bring a coat.', termsMode: 'replace' }), 'Bring a coat.');
    assert.equal(await terms({ termsMode: 'replace' }), 'No refunds after June.', 'an empty replacement replaces nothing');
});

test('the plan’s payments: tickets come off the balance without the fee, once, and refunds go back on', async () => {
    let fields = { PaymentHistory: JSON.stringify([{ amount: 20, date: '2026-01-01', paymentIntentId: 'pi_old', status: 'succeeded' }]) };
    const tools = { withLock: (_, work) => work(), request: async (_, options) => { if (options) fields = JSON.parse(options.body).fields; return { fields }; } };
    const order = { id: 'o1', name: 'Ann', quantity: 2, unitCents: 5000, feeCents: 320, totalCents: 10320, methodName: 'Card', method: 'card', status: 'paid', paymentIntentId: 'pi_1', createdAt: '2026-12-01T10:00:00Z' };
    await recordTicketPayment(planId, order, tools);
    await recordTicketPayment(planId, order, tools);
    assert.equal(fields['Amount Received'], 120);
    let history = JSON.parse(fields.PaymentHistory);
    assert.equal(history.length, 2);
    assert.equal(history[1].amount, 103.2);
    // A page that loaded before the sale saves its own list of payments.
    const stale = [{ amount: 20, paymentIntentId: 'pi_old' }, { amount: 5, paymentIntentId: 'pi_new' }];
    assert.deepEqual(preserveManualPayments(stale, history).map(entry => entry.paymentIntentId), ['pi_old', 'pi_1', 'pi_new']);
    await recordTicketPayment(planId, { ...order, status: 'refunded', refundedCents: 10000 }, tools);
    assert.equal(fields['Amount Received'], 20);
    await recordTicketPayment(planId, { ...order, id: 'o2', paymentIntentId: undefined, feeCents: 0, totalCents: 10000, method: 'venmo', methodName: 'Venmo' }, tools);
    history = JSON.parse(fields.PaymentHistory);
    assert.ok(isManualPayment(history[2]));
    assert.equal(creditedAmount(history[2]), 100);
});

test('emails: escaped, with what was paid and how to pay', () => {
    const { plan, stores } = event();
    const order = { id: 'abcdef12-0', name: '<b>Ann</b>', email: 'ann@example.test', quantity: 2, unitCents: 5000, feeCents: 320, totalCents: 10320, method: 'card', methodName: 'Card', status: 'paid' };
    const paid = buildTicketEmail('confirmed', { plan, order, store: stores, baseUrl: 'https://example.test' });
    assert.deepEqual(paid.to, ['ann@example.test']);
    assert.equal(paid.bcc, undefined);
    assert.equal(paid.replyTo, 'shop@example.test');
    assert.ok(!paid.html.includes('<b>Ann'));
    assert.match(paid.text, /\$103\.20 \(\$100\.00 \+ \$3\.20 fee\)/);
    assert.equal(paid.attachments.length, 1);
    const reserved = buildTicketEmail('reserved', { plan, store: stores, baseUrl: 'https://example.test', order: { ...order, status: 'pending', method: 'venmo', methodName: 'Venmo', feeCents: 0, totalCents: 10000 } });
    assert.match(reserved.text, /venmo\.com\/shop\?txn=pay&amount=100\.00/);
    assert.doesNotMatch(reserved.text, /For the hosts/);
    // The first email goes to everyone. The guest sees the store's address, never the hosts' own.
    const group = (kind, hosts, extra) => buildTicketEmail(kind, { plan, store: stores, baseUrl: 'https://example.test', hosts, order: { ...order, name: 'Ann Lee', ...extra } });
    const shared = group('reserved', ['Host@example.test', 'host@example.test', 'SHOP@example.test', 'ann@example.test', 'not an address'], { status: 'pending', method: 'venmo', methodName: 'Venmo' });
    assert.deepEqual([shared.to, shared.bcc], [['ann@example.test', 'shop@example.test'], ['Host@example.test']], 'nobody twice');
    assert.deepEqual(shared.replyToList, [{ email: 'ann@example.test' }, { email: 'shop@example.test' }]);
    assert.equal(shared.subject, 'Tickets reserved: Garden party (Ann Lee)');
    assert.match(shared.text, /Guest: Ann Lee, ann@example\.test[\s\S]*Order code: ABCDEF12[\s\S]*For the hosts: when the money arrives/);
    assert.doesNotMatch(shared.text + shared.html, /host@example/i);
    assert.deepEqual(group('confirmed', []).to, ['ann@example.test', 'shop@example.test'], 'the store hears of it without any hosts');
    assert.match(reserved.text, /put your order code, ABCDEF12, in the note/);
    assert.match(reserved.text, /note=ABCDEF12/);
});

test('an email that failed goes to everyone again; hosts who can’t be looked up don’t hold it back', async () => {
    const { plan, stores } = event();
    const sent = [];
    let fails = true;
    const office = createTicketOffice({
        waiting: sharedRecords('waiting', memoryBlobs()), records: sharedRecords('tickets', memoryBlobs()), loadPlan: async () => plan, loadStore: async () => stores,
        accounts: { forStore: async () => null, forOrder: async () => null }, record: async () => {}, loadHosts: async () => { throw new Error('no answer'); },
        sendEmail: async (kind, { hosts }) => { if (fails) throw new Error('no email'); sent.push([kind, hosts]); },
    });
    const ids = { orderId: crypto.randomUUID(), key: crypto.randomUUID() };
    await office.payDirect(planId, direct(1, ids));
    fails = false;
    await office.byHand(planId, { orderId: ids.orderId, action: 'paid' }, host);
    assert.deepEqual(sent, [['confirmed', []]]);
});

test('the hosts of a plan: its collaborators, not its guests, people who left or who want no email', async () => {
    const id = name => `rec${name.padEnd(14, '1')}`;
    const plan = { id: planId, fields: { Collaborators: ['Ed', 'Guest', 'Left', 'Quiet'].map(id), 'Items with Variations': JSON.stringify({ leftCollaborators: [id('Left')], planActivity: { createdBy: id('Owner'), owners: [id('Owner')] } }) } };
    const asked = [];
    const users = async ids => { asked.push(...ids); return ids.map(each => ({ id: each, fields: { Email: `${each}@example.test`, NotificationFrequency: each === id('Quiet') ? 'None' : 'Digest' } })); };
    assert.deepEqual(await hostEmails(plan, { guestIds: async () => [id('Guest')], users }), [`${id('Ed')}@example.test`, `${id('Owner')}@example.test`]);
    assert.deepEqual(asked, ['Ed', 'Quiet', 'Owner'].map(id));
    await assert.rejects(hostEmails(plan, { guestIds: async () => { throw new Error('down'); }, users }), /down/, 'guests are never mistaken for hosts');
    assert.deepEqual(await hostEmails({ id: planId, fields: {} }, { users }), []);
});

test('the endpoint: buyers’ details are for hosts, and only hosts change orders', async () => {
    const { office, plan } = event();
    let role = 'guest';
    const handler = createEventTicketsHandler({ office, load: async () => plan, readRole: async () => role, getPool: async () => null });
    const token = `Bearer ${jwt.sign({ userId: 'recMe11111111111', email: 'me@example.test', name: 'Me' }, 'test-secret')}`;
    const call = async (method, body, headers = {}) => { const response = await handler(new Request(`https://example.test/api/event-tickets?planId=${planId}`, { method, headers, ...(body && { body: JSON.stringify({ planId, ...body }) }) })); return [response.status, await response.json()]; };
    const [, { order }] = await call('POST', { action: 'direct', ...direct(1, { name: 'Private Name' }) });
    assert.doesNotMatch(JSON.stringify((await call('GET', null, { authorization: token }))[1]), /Private Name|example\.test/);
    assert.equal((await call('GET', null, { 'x-ticket-orders': `${order.id}:${order.key}` }))[1].mine.length, 1);
    assert.equal((await call('POST', { action: 'paid', orderId: order.id }))[0], 403);
    assert.equal((await call('POST', { action: 'paid', orderId: order.id }, { authorization: token }))[0], 403);
    role = 'editor';
    const [status, after] = await call('POST', { action: 'paid', orderId: order.id }, { authorization: token });
    assert.deepEqual([status, after.host.orders[0].name, after.host.orders[0].status, after.host.orders[0].key], [200, 'Private Name', 'paid', undefined]);
    assert.equal((await call('POST', { action: 'start', ...guest(9) }))[0], 409);
});

test('a store’s webhook checks the signature and only handles its own store', async context => {
    context.mock.method(console, 'error', () => {});
    const seen = [];
    const accounts = { readEvent: async (id, payload, signature) => { if (signature !== 'good') throw Object.assign(new Error('bad'), { type: 'StripeSignatureVerificationError' }); return { account: { source: 'store', storeId: id }, event: JSON.parse(payload) }; } };
    const handler = createStoreWebhookHandler({ accounts, office: { fromStripe: async (account, id) => { seen.push([account.storeId, id]); } } });
    const send = async (signature, body, id = storeId) => (await handler(new Request('https://example.test/', { method: 'POST', headers: { 'stripe-signature': signature }, body: JSON.stringify(body) }), { params: { storeId: id } })).status;
    const body = { type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: 'pi_1' } } };
    assert.equal(await send('bad', body), 400);
    assert.equal(await send('good', body, 'nope'), 404);
    assert.equal(await send('good', body), 200);
    assert.equal(await send('good', { type: 'customer.created', data: { object: { id: 'cus_1' } } }), 200);
    assert.deepEqual(seen, [[storeId, 'pi_1']]);
});

// Kinds of ticket, and matching payments made straight to the store to the order they are for.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTicketOffice } from '../netlify/functions/utils/event-ticket-orders.mjs';
import { certainOrder, createTicketPayments, suggestOrders } from '../netlify/functions/utils/event-ticket-payments.mjs';
import { createEmailPaymentsHandler } from '../netlify/functions/utils/email-payments-handler.mjs';
import { readPaymentEmail } from '../netlify/functions/utils/payment-email-parser.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { buildTicketEmail } from '../netlify/functions/utils/ticket-email.mjs';
import { recordTicketPayment } from '../netlify/functions/utils/ticket-ledger.mjs';
import { planDataForGuest, ticketPrice, ticketsOnSale, ticketTypes } from '../utils/guestPageData.mjs';
import { hasOrderCode, orderAmounts, orderCode, ticketWords } from '../utils/ticketFees.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

const planId = 'recPlan1111111111', storeId = 'recStore111111111', publisher = 'recPublisher11111';
const kinds = { general: { price: 50, max: 10, onSale: true, expected: 40 }, tvip: { name: 'VIP', note: 'Front row', price: 120, limit: 2, expect: 5 }, tkid: { name: 'Child', price: 20 }, tsoon: { name: 'No price yet' } };
const says = pattern => error => { assert.match(error.message, pattern); return true; };

function sale(tickets = kinds) {
    const fields = { Name: 'Garden party', Stores: [storeId], Date: '2099-06-05', PaymentHistory: '[]', 'Items with Variations': JSON.stringify({ guestPage: { join: 'ticket', items: {}, style: 'coastline', tickets } }) };
    const plan = { id: planId, fields };
    const store = { id: storeId, fields: { Name: 'Shop', App_Pay_JSON: '{"cashapp":"$shop","venmo":"@shop"}', ContactEmail: 'shop@example.test', PublishPermission: [publisher] } };
    const emails = [];
    const ledger = { withLock: (_, work) => work(), request: async (_, options) => { if (options) Object.assign(fields, JSON.parse(options.body).fields); return plan; } };
    const office = createTicketOffice({
        records: sharedRecords('t', memoryBlobs()), waiting: sharedRecords('w', memoryBlobs()), loadPlan: async () => plan, loadStore: async () => store,
        accounts: { forStore: async () => null, forOrder: async () => null }, record: (id, order) => recordTicketPayment(id, order, ledger), loadHosts: async () => [], sendEmail: async (kind, { order }) => { emails.push([kind, order.name]); },
    });
    const buy = async (tickets_, extra = {}) => (await office.payDirect(planId, { tickets: tickets_, name: 'Ann Lee', email: `a${Math.random()}@example.test`, method: 'cashapp',
        totalCents: orderAmounts(Object.entries(tickets_).map(([id, quantity]) => ({ price: tickets[id]?.price || 0, quantity }))).totalCents, ...extra })).order;
    return { office, plan, store, emails, buy, history: () => JSON.parse(fields.PaymentHistory), received: () => fields['Amount Received'] };
}

test('one kind reads as before; several have names, and only those with a price are for sale', () => {
    const page = tickets => ({ join: 'ticket', tickets });
    assert.deepEqual(ticketTypes(page({ general: { price: 50 } })), [{ id: 'general', name: '', note: '', price: 50, limit: null, expect: null }]);
    assert.deepEqual(ticketTypes(page(kinds)).map(({ name, price, limit }) => [name, price, limit]), [['General', 50, null], ['VIP', 120, 2], ['Child', 20, null], ['No price yet', null, null]]);
    assert.deepEqual(ticketPrice(page(kinds)), { price: 20, max: 120, from: true });
    assert.deepEqual(ticketPrice(page({ general: { price: 50 } })), { price: 50, max: 50, from: false });
    assert.equal(ticketsOnSale(page({ general: { onSale: true }, tvip: { price: 5 } })), true);
    assert.equal(ticketsOnSale(page({ general: { onSale: true } })), false);
    const copy = planDataForGuest({ guestPage: { ...page(kinds), style: 'coastline', items: {} } });
    assert.deepEqual(copy.guestPage.tickets, { general: { price: 50, onSale: true }, tvip: { price: 120, name: 'VIP', note: 'Front row' }, tkid: { price: 20, name: 'Child' } });
    assert.equal(copy.guestPage.style, 'coastline');
    assert.deepEqual(planDataForGuest(copy).guestPage, copy.guestPage, 'the same when it is trimmed again');
});

test('an order of several kinds: the server prices each, and says what was bought', async () => {
    const { office, buy, plan, store } = sale();
    const order = await buy({ general: 2, tvip: 1 });
    assert.equal(order.totalCents, 22000);
    assert.equal(Math.round(order.unitCents * order.quantity), 22000, 'what an earlier release works it out from');
    assert.equal(ticketWords(order), '2 General and 1 VIP tickets');
    assert.equal(ticketWords({ quantity: 2 }), '2 tickets');
    const info = await office.info(planId, { manages: true });
    assert.deepEqual(info.types.map(({ name, price, left }) => [name, price, left]), [['General', 50, 7], ['VIP', 120, 1], ['Child', 20, 7]]);
    assert.equal(info.left, 7);
    const mail = buildTicketEmail('reserved', { plan, store, order: { ...order, name: 'Ann', email: 'ann@example.test' }, baseUrl: 'https://example.test' });
    assert.match(mail.text, /Tickets: 2 General at \$50\.00, 1 VIP at \$120\.00/);
    assert.ok(!mail.html.includes('#5b3fa6'), 'in the event’s own colour');
});

test('each kind has its own limit, within the event’s', async () => {
    const { office, buy } = sale();
    await buy({ tvip: 1 });
    await assert.rejects(buy({ tvip: 2 }), says(/Only 1 VIP ticket is left/));
    await buy({ tvip: 1 });
    await assert.rejects(buy({ tvip: 1 }), says(/VIP is sold out/));
    await assert.rejects(buy({ general: 9 }), says(/Only 8 tickets are left/));
    await buy({ general: 8 });
    assert.equal((await office.info(planId)).left, 0);
    const limited = sale({ general: { price: 50, limit: 3, onSale: true }, tvip: { name: 'VIP', price: 120, limit: 2 } });
    assert.equal((await limited.office.info(planId)).left, 5, 'without a limit for the event, the kinds add up');
});

test('kinds that aren’t for sale, odd numbers and wrong totals are refused', async () => {
    const { buy } = sale();
    await assert.rejects(buy({ tsoon: 1 }), says(/tickets just changed/));
    await assert.rejects(buy({ nope: 1 }), says(/tickets just changed/));
    await assert.rejects(buy({ general: 1, __proto__x: 1 }), says(/tickets just changed/));
    await assert.rejects(buy({ general: -1, tvip: 2 }), says(/1 to 20/));
    await assert.rejects(buy({}), says(/1 to 20/));
    await assert.rejects(buy({ tvip: 1 }, { totalCents: 5000 }), says(/price just changed/));
    assert.equal((await buy({}, { tickets: undefined, quantity: 2, totalCents: 10000 })).totalCents, 10000, 'a page from before there were kinds');
});

const arrived = (memo, amount, extra = {}) => ({ id: crypto.randomUUID(), source: 'cashapp', method: 'direct-cashapp', verified: true, problem: null, payer: 'Sam Lee', amount_cents: amount, memo, received_on: '2027-01-02', received_at: new Date(Date.now() + 1000), status: 'pending', allocations: [], ...extra });

/** Payments from email over the fixture sale. The database is a list of rows. */
function inbox(event, rows) {
    const query = async (sql, args = []) => {
        if (sql.includes('pg_try_advisory')) return { rows: [{ locked: true }] };
        const row = rows.find(({ id }) => id === args[0]);
        if (sql.includes("SET status = 'recording'")) Object.assign(row, { status: 'recording', allocations: JSON.parse(args[1]), amount_cents: args[2] });
        else if (sql.includes("SET status = 'matched', allocations")) Object.assign(row, { status: 'matched', allocations: JSON.parse(args[1]) });
        else if (sql.includes("SET status = 'matched'")) row.status = 'matched';
        else if (sql.includes("SET status = 'pending'")) Object.assign(row, { status: 'pending', allocations: [], resolved_by: args[1] });
        else if (sql.includes("interval '60 days'")) return { rows: structuredClone(rows.filter(item => (item.status === 'pending' && !item.resolved_by) || (item.status === 'recording' && item.allocations[0]?.ticketOrderId))) };
        else if (sql.includes('WHERE id = $1')) return { rows: structuredClone([row]) };
        else if (sql.includes('FROM email_payments')) return { rows: structuredClone(rows) };
        return { rows: [] };
    };
    const pool = { query, connect: async () => ({ query, release() {} }) };
    const shared = { sync: async () => {}, change: async (_, __, work, expected) => { if (expected && rows.find(({ id }) => id === expected.id).status !== expected.status) return { conflict: true }; await work(pool); return {}; } };
    const tickets = createTicketPayments({ office: event.office, shared });
    const handler = createEmailPaymentsHandler({
        authenticate: () => ({ id: publisher }), pool: () => pool, shared, tickets, save: async () => { throw new Error('nothing is added to the plan here'); }, lockLedger: (_, work) => work(pool),
        load: async (path, params) => (params ? { records: [event.plan] } : path.startsWith('Stores') ? event.store : event.plan), readDue: async () => new Map(), google: { isConfigured: () => true }, sync: async () => ({ done: true, found: 0 }),
    });
    const call = async body => {
        const response = await handler(new Request(`https://example.test/api/email-payments?storeId=${storeId}`, { method: body ? 'POST' : 'GET', ...(body && { body: JSON.stringify({ storeId, ...body }) }) }));
        return { status: response.status, data: await response.json() };
    };
    return { call, match: () => tickets.matchStore(pool, storeId) };
}

test('an order code is found however it was typed', () => {
    const id = '3f0a1c07-aaaa';
    assert.equal(orderCode(id), '3F0A1C07');
    for (const note of ['3F0A1C07', '3f0a1c07, 2 tickets', 'for order 3F0A-1C07!', '3FOAIC07']) assert.ok(hasOrderCode(note, id), note);
    for (const note of ['', null, '3F0A1C08', 'Garden party']) assert.ok(!hasOrderCode(note, id), String(note));
});

test('the code and the exact amount confirm the order by themselves, once', async () => {
    const event = sale();
    const [first, second] = [await event.buy({ general: 1 }), await event.buy({ general: 1 }, { name: 'Bo Ray' })];
    const rows = [arrived(`order ${second.code.toLowerCase()}`, 5000)];
    const { match, call } = inbox(event, rows);
    assert.equal(await match(), 1);
    assert.equal(await match(), 0);
    const { host } = await event.office.info(planId, { manages: true });
    assert.deepEqual(host.orders.map(({ name, status, fromEmail }) => [name, status, fromEmail]), [['Bo Ray', 'paid', true], ['Ann Lee', 'pending', false]]);
    assert.deepEqual([event.received(), event.history().length, event.history()[0].emailPaymentId], [50, 1, rows[0].id]);
    assert.deepEqual(event.emails.filter(([kind]) => kind === 'confirmed'), [['confirmed', 'Bo Ray']]);
    const [shown] = (await call()).data.payments;
    assert.deepEqual([shown.status, shown.allocations[0].ticket, shown.allocations[0].voided], ['matched', '1 General ticket for Bo Ray', undefined]);
    // Undone: the order waits again and the money comes off, until a person says so. Done again, it counts once.
    assert.equal((await call({ action: 'reopen', paymentId: rows[0].id })).status, 200);
    assert.deepEqual([event.received(), rows[0].status, (await event.office.info(planId, { manages: true })).host.sold], [0, 'pending', 0]);
    assert.equal(await match(), 0);
    await call({ action: 'confirm', paymentId: rows[0].id, ticket: { planId, orderId: second.id } });
    assert.deepEqual([event.received(), event.history().length], [50, 1]);
    assert.equal(event.emails.filter(([kind]) => kind === 'confirmed').length, 1, 'the guest is told once');
    assert.equal(first.status, 'pending');
});

test('anything less certain waits for a person', async () => {
    const event = sale();
    const order = await event.buy({ general: 1 });
    const orders = await event.office.directOrders(storeId);
    assert.ok(certainOrder(arrived(order.code, 5000), orders));
    for (const payment of [arrived(order.code, 4000), arrived(order.code, 5000, { verified: false }), arrived(order.code, 5000, { problem: 'Pending' }), arrived('thanks', 5000), arrived(null, 5000, { payer: 'Ann Lee' })]) assert.equal(certainOrder(payment, orders), null);
    assert.equal(suggestOrders(arrived('', 5000, { payer: 'ann m. lee' }), orders).options[0].by, 'name');
    assert.equal(suggestOrders(arrived('', 5000), orders).best, null, 'only the amount: offered, not chosen');
    assert.match(suggestOrders(arrived(order.code, 4000), orders).note, /comes to \$50\.00, not this amount/);
    assert.equal(suggestOrders(arrived('', 700), orders), null);
    await event.buy({ general: 1 });
    assert.equal(suggestOrders(arrived('', 5000, { payer: 'Ann Lee' }), await event.office.directOrders(storeId)).best, null, 'two people with the name: a person decides');
});

test('a publisher confirms a suggested order; a second payment for it isn’t added', async () => {
    const event = sale();
    const order = await event.buy({ tvip: 1 });
    const rows = [arrived('see you there', 12000, { payer: 'Ann Lee' }), arrived(order.code, 12000)];
    const { call, match } = inbox(event, rows);
    const [first] = (await call()).data.payments;
    assert.deepEqual([first.suggestion.ticket.best, first.suggestion.ticket.options[0].tickets, first.suggestion.likely], [order.id, '1 VIP ticket', false]);
    assert.equal((await call({ action: 'confirm', paymentId: rows[0].id, ticket: { planId, orderId: 'nope' } })).status, 409);
    assert.equal((await call({ action: 'confirm', paymentId: rows[0].id, ticket: { planId, orderId: order.id } })).status, 200);
    assert.deepEqual([rows[0].status, event.received()], ['matched', 120]);
    assert.equal(await match(), 0);
    assert.match((await call()).data.payments[1].suggestion.ticket.note, /already paid, so this may be a second payment/);
});

test('an order a host confirmed first is only linked to its email', async () => {
    const event = sale();
    const order = await event.buy({ general: 1 });
    await event.office.byHand(planId, { orderId: order.id, action: 'paid' }, { id: publisher });
    const rows = [arrived(order.code, 5000)];
    const { call, match } = inbox(event, rows);
    assert.equal(await match(), 1);
    assert.deepEqual([rows[0].status, rows[0].allocations[0].entryId, event.received(), event.history().length], ['matched', `ticket-${order.id}`, 50, 1]);
    await call({ action: 'reopen', paymentId: rows[0].id });
    assert.deepEqual([rows[0].status, event.received()], ['pending', 50], 'what the host confirmed stays');
});

test('an interruption is finished later, and a cancelled order never takes a payment', async () => {
    const event = sale();
    const [order, gone] = [await event.buy({ general: 1 }), await event.buy({ general: 1 })];
    await event.office.byHand(planId, { orderId: gone.id, action: 'cancelled' }, { id: publisher });
    const rows = [arrived(order.code, 5000, { status: 'recording', allocations: [{ planId, amountCents: 5000, ticketOrderId: order.id }] }), arrived(gone.code, 5000)];
    const { match, call } = inbox(event, rows);
    assert.equal(await match(), 1);
    assert.deepEqual(rows.map(({ status }) => status), ['matched', 'pending']);
    assert.match((await call()).data.payments[1].suggestion.ticket.note, /was cancelled/);
});

test('Venmo and PayPal: only money that came in, with the note', () => {
    const mail = (from, subject, text) => readPaymentEmail({ headers: [{ name: 'Authentication-Results', value: `mx.google.com; dmarc=pass header.from=${from.split('@')[1]}` }, { name: 'From', value: from }, { name: 'Subject', value: subject }], texts: [text], receivedAt: Date.parse('2027-01-02T20:00:00Z'), timeZone: 'America/Los_Angeles' });
    const venmo = mail('venmo@venmo.com', 'Ann Lee paid you $50.00', 'Ann Lee paid you $50.00 3F9A1C07, 1 ticket See transaction Money credited to your Venmo account.');
    assert.deepEqual([venmo.payer, venmo.amountCents, venmo.memo, venmo.verified, venmo.problem], ['Ann Lee', 5000, '3F9A1C07, 1 ticket', true, null]);
    const newer = mail('venmo@venmo.com', 'Ann Lee paid $1,050.00 to your Venmo account', 'Some other layout with 3F9A1C07 in it');
    assert.deepEqual([newer.payer, newer.amountCents, newer.memo], ['Ann Lee', 105000, '3F9A1C07']);
    for (const subject of ['You paid Ann Lee $50.00', 'Ann Lee requests $50.00', 'Ann Lee paid you $50.00 requests $1', 'Your weekly summary']) assert.equal(mail('venmo@venmo.com', subject, 'You received a payment of $50.00'), null, subject);
    const paypal = mail('service@paypal.com', 'You’ve got money', 'You’ve got money! Hello, Shop Ann Lee sent you $50.00 USD Note from Ann Lee: quote 3F9A1C07 quote Transaction Details Transaction ID 1AB23456CD789012E Transaction date January 2, 2027 Money received $50.00 USD Fee -$1.94 USD Total $48.06 USD');
    assert.deepEqual([paypal.payer, paypal.amountCents, paypal.feeCents, paypal.memo, paypal.reference], ['Ann Lee', 5000, 194, '3F9A1C07', '1AB23456CD789012E']);
    assert.equal(mail('service@paypal.com', 'Invoice from Someone', 'Someone sent you $500.00 USD'), null);
});

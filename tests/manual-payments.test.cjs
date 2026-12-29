const { SENDER_EMAIL } = require('../netlify/functions/utils/email-config');
const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const loadPaymentEntry = require('./helpers/load-payment-entry.cjs');
const { divideReceived } = require('../utils/linkedPlanBilling.mjs');
const { activePaymentEntries, chargedNote, formatPaymentDate, paymentTotal, preserveManualPayments } = require('../utils/paymentHistory.mjs');

const sessionId = 'recPlan00000000001';
const storeId = 'recStore0000000001';
const otherStoreId = 'recStore0000000002';
const publisher = 'recPublisher000001';
const owner = 'recPlanOwner000001';
const unlinkedPublisher = 'recPublisher000002';
const stripe = { paymentIntentId: 'pi_fixture', amount: 70, date: '2026-11-12T15:00:00Z', method: 'Card', status: 'succeeded' };
const legacy = { paymentIntentId: null, amount: 25, date: '2026-11-20T19:18:00Z', method: 'Cash', status: 'succeeded', recordedBy: 'dashboard-fixture', recordedAt: '2026-11-20T19:18:00Z' };

function fixture(context, initialHistory = [stripe, legacy], { auditUnavailable = false, linked = [], rows = null } = {}) {
    const signingKey = randomUUID();
    const previousKey = process.env.JWT_SECRET;
    process.env.JWT_SECRET = signingKey;
    context.after(() => {
        if (previousKey === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousKey;
    });
    const session = { id: sessionId, fields: { Name: 'Plan', Stores: [storeId], Collaborators: [owner], PaymentHistory: JSON.stringify(initialHistory), 'Amount Received': paymentTotal(initialHistory) } };
    const stores = {
        [storeId]: { id: storeId, fields: { Name: 'Store', PublishPermission: [publisher] } },
        [otherStoreId]: { id: otherStoreId, fields: { PublishPermission: [unlinkedPublisher] } },
    };
    const emails = [];
    const audit = [];
    const queries = [];
    const fetch = async (url, options = {}) => {
        const target = new URL(url);
        const [table, id] = target.pathname.split('/').slice(-2);
        const other = linked.find(plan => plan.id === id);
        if (other) {
            if (options.method === 'PATCH') {
                if (other.offline) return { ok: false, status: 503 };
                Object.assign(other.fields, JSON.parse(options.body).fields);
            }
            return { ok: true, json: async () => structuredClone(other) };
        }
        if (id === 'Sessions') return { ok: true, json: async () => ({ records: [structuredClone(session)] }) };
        if (table === 'Sessions' && id === sessionId) {
            if (options.method === 'PATCH') Object.assign(session.fields, JSON.parse(options.body).fields);
            return { ok: true, json: async () => structuredClone(session) };
        }
        if (table === 'Stores' && stores[id]) return { ok: true, json: async () => stores[id] };
        return { ok: false, status: 404 };
    };
    const originals = Module._load;
    delete require.cache[require.resolve('../netlify/functions/utils/record-direct-payment')];
    for (const name of ['payment-ledger-lock', 'card-payment-ledger', 'divided-payments']) delete require.cache[require.resolve(`../netlify/functions/utils/${name}`)];
    Module._load = function(request, parent, isMain) {
        if (request === 'node-fetch') return fetch;
        if (request === '@sendgrid/mail') return { send: async mail => emails.push(mail), setApiKey() {} };
        if (request === '@netlify/database') return { getDatabase: () => ({ pool: { connect: async () => ({
            async query(statement, parameters) {
                queries.push(statement);
                if (statement.startsWith('INSERT')) {
                    if (auditUnavailable) throw Object.assign(new Error('private database diagnostic'), { code: '42501' });
                    audit.push(parameters);
                }
            },
            release() {},
        }) } }) };
        if (request === './linked-plan-bill.mjs') return { readSyncedPlanBill: async () => (rows ? { rows: rows() } : null) };
        if (request === './checkout-emails') {
            const templates = originals.call(this, request, parent, isMain);
            return { ...templates, loadCheckoutEmailDetails: async () => ({}) };
        }
        return originals.call(this, request, parent, isMain);
    };
    let handler;
    try { ({ handleDirectPayment: handler } = require('../netlify/functions/utils/record-direct-payment')); }
    finally { Module._load = originals; }
    const call = async (method = 'GET', fields = {}, actor = publisher) => {
        const payload = { sessionId, ...fields };
        const headers = actor ? { Authorization: `Bearer ${jwt.sign({ userId: actor }, signingKey)}` } : {};
        const url = new URL('https://example.test/api/record-direct-payment');
        if (method === 'GET') {
            for (const [key, value] of Object.entries(payload)) {
                if (value !== undefined) url.searchParams.set(key, value);
            }
        }
        const result = await handler(new Request(url, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(payload) }));
        return { status: result.status, data: await result.json() };
    };
    return { call, session, audit, queries, emails };
}

test('native manual payment entry point accepts web requests and rejects unsigned access', async context => {
    context.mock.method(console, 'info', () => {});
    context.mock.method(console, 'warn', () => {});
    const entry = loadPaymentEntry('record-direct-payment');
    assert.equal(entry.handler, undefined);
    const response = await entry.default(new Request('https://example.test/api/record-direct-payment'));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('x-payment-request-id'), /^[a-f\d-]{36}$/i);
});

test('a module startup error returns a correlated response without exposing the error', async context => {
    const log = context.mock.method(console, 'error', () => {});
    context.mock.method(console, 'info', () => {});
    const entry = loadPaymentEntry('record-direct-payment', {
        './utils/record-direct-payment.js': () => { throw Object.assign(new Error('private module details'), { code: 'MODULE_NOT_FOUND' }); },
    });
    const requestId = randomUUID();
    const response = await entry.default(new Request('https://example.test/api/record-direct-payment', {
        headers: { 'X-Payment-Request-Id': requestId },
    }));
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('x-payment-request-id'), requestId);
    assert.doesNotMatch(await response.text(), /private module details/);
    assert.deepEqual(log.mock.calls[0].arguments[1], { requestId, method: 'GET', code: 'MODULE_NOT_FOUND' });
});

test('records the first manual payment on a new plan and edits it through web requests', async context => {
    const { call, session, audit } = fixture(context, []);
    const created = await call('POST', { amount: 13, method: 'direct-cash', paymentDate: '2026-12-02' });
    assert.equal(created.status, 200);
    assert.equal(created.data.newTotal, 13);
    const [recorded] = created.data.payments;
    const edited = await call('PATCH', { paymentId: recorded.id, version: recorded.version, amount: 19, method: 'direct-cash' });
    assert.equal(edited.status, 200);
    assert.equal(session.fields['Amount Received'], 19);
    assert.equal(audit.length, 2);
});

test('an audit write failure rolls back without changing the plan or leaking the database error', async context => {
    const { call, session, queries, emails } = fixture(context, [], { auditUnavailable: true });
    const errors = context.mock.method(console, 'error', () => {});
    const result = await call('POST', { amount: 13, method: 'direct-cash' });
    assert.equal(result.status, 503);
    assert.match(result.data.error, /No changes were made/);
    assert.equal(session.fields['Amount Received'], 0);
    assert.equal(session.fields.PaymentHistory, '[]');
    assert.ok(queries.includes('ROLLBACK'));
    assert.equal(emails.length, 0);
    assert.deepEqual(errors.mock.calls[0].arguments[1], { requestId: undefined, action: 'record', stage: 'insert-audit', code: '42501' });
    assert.equal(JSON.stringify(errors.mock.calls[0].arguments).includes('private database diagnostic'), false);
});

test('only a publisher of a linked store can access manual payments', async context => {
    const { call, audit } = fixture(context);
    assert.equal((await call('GET', {}, null)).status, 401);
    assert.equal((await call('GET', {}, owner)).status, 403);
    assert.equal((await call('POST', { storeId: otherStoreId }, unlinkedPublisher)).status, 403);
    assert.equal((await call('DELETE', {}, owner)).status, 403);
    assert.equal(audit.length, 0);
    const { status, data } = await call('GET');
    assert.equal(status, 200);
    assert.equal(data.newTotal, 95);
    assert.deepEqual(data.payments.map(payment => payment.amount), [25]);
    assert.equal(JSON.stringify(data).includes(legacy.recordedBy), false);
    const recent = await call('GET', { sessionId: undefined, storeId });
    assert.deepEqual(recent.data.sessions, [{ id: sessionId, name: 'Plan', amountReceived: 95 }]);
});

test('record a backdated payment, then edit and void it without resending receipts', async context => {
    const { call, session, audit, queries, emails } = fixture(context);
    const created = await call('POST', { amount: 15.50, method: 'direct-check', paymentDate: '2026-11-08', sendReceipt: true, customerEmail: 'customer@example.test' });
    assert.equal(created.status, 200);
    assert.equal(created.data.newTotal, 110.5);
    const recorded = created.data.payments.at(-1);
    assert.equal(recorded.date, '2026-11-08T00:00:00.000Z');
    assert.deepEqual(emails.map(mail => mail.to), [['customer@example.test', SENDER_EMAIL]]);
    assert.ok(emails[0].html.includes('November 8, 2026'));
    const emailCount = emails.length;

    const edited = await call('PATCH', { paymentId: recorded.id, version: recorded.version, amount: 18, method: 'direct-etransfer', paymentDate: '2026-11-09', note: 'Correction' });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.newTotal, 113);
    assert.equal(edited.data.payments.at(-1).note, 'Correction');
    assert.equal((await call('DELETE', { paymentId: recorded.id, version: recorded.version })).status, 409);

    const voided = await call('DELETE', { paymentId: recorded.id, version: edited.data.payments.at(-1).version });
    assert.equal(voided.status, 200);
    assert.equal(voided.data.newTotal, 95);
    assert.equal(voided.data.payments.at(-1).status, 'voided');
    const stored = JSON.parse(session.fields.PaymentHistory);
    assert.equal(stored.at(-1).amount, 18);
    assert.equal(stored.at(-1).voidedBy, publisher);
    assert.equal(session.fields['Amount Received'], 95);
    assert.deepEqual(stored[0], stripe);
    assert.deepEqual(audit.map(entry => entry[5]), ['record', 'edit', 'void']);
    assert.ok(queries.some(statement => statement.includes('pg_advisory_xact_lock')));
    assert.equal(emails.length, emailCount);
});

test('recognizes legacy entries, rejects invalid dates, and never edits Stripe rows', async context => {
    const { call, session, audit } = fixture(context);
    const { data } = await call();
    assert.equal((await call('POST', { amount: 30, method: 'direct-cash', paymentDate: '2026-02-30' })).status, 400);
    assert.equal((await call('POST', { amount: 1.001, method: 'direct-cash' })).status, 400);
    assert.equal((await call('DELETE', { paymentId: stripe.paymentIntentId })).status, 409);
    assert.equal(audit.length, 0);
    const legacyPayment = data.payments[0];
    const result = await call('DELETE', { paymentId: legacyPayment.id, version: legacyPayment.version });
    assert.equal(result.data.newTotal, 70);
    assert.deepEqual(activePaymentEntries(JSON.parse(session.fields.PaymentHistory)), [{ ...stripe, originalIndex: 0 }]);
});

test('checkout preserves current manual payments even when its snapshot predates a void', () => {
    const voided = { ...legacy, manualPaymentId: 'manual-fixture', manualMethod: 'direct-cash', status: 'voided' };
    const other = { ...stripe, paymentIntentId: 'pi_second', amount: 15 };
    const updated = preserveManualPayments([stripe, legacy, other], [stripe, voided]);
    assert.deepEqual(updated, [stripe, voided, other]);
    assert.equal(paymentTotal(updated), 85);
    assert.equal(formatPaymentDate({ paymentDate: '2026-11-08' }, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/Los_Angeles' }), 'November 8, 2026');
});

const june = 'recPlanJune0000001';
const july = 'recPlanJuly0000001';
/** A plan owing $100 with two linked plans: June owes $50 and July has $15 of credit. */
function family(context, options = {}) {
    const plan = (id, name) => ({ id, fields: { Name: name, Stores: [storeId], PaymentHistory: '', 'Amount Received': 0 } });
    const linked = [plan(june, 'June'), plan(july, 'July')];
    const costs = { [sessionId]: 100, [june]: 50, [july]: -15 };
    const result = fixture(context, [], { linked, ...options, rows: () => [result.session, ...linked].map(record => ({
        id: record.id, name: record.fields.Name, dueCents: record.unpriced ? null : Math.round((costs[record.id] - record.fields['Amount Received']) * 100),
    })) });
    const history = record => JSON.parse(record.fields.PaymentHistory || '[]');
    const received = () => [result.session, ...linked].map(record => record.fields['Amount Received']);
    return { ...result, linked, history, received };
}

test('a payment is divided between a plan and its linked plans, and follows edits and voids', async context => {
    const { call, session, linked, history, received, audit, emails } = family(context);
    const { data: screen } = await call();
    assert.deepEqual(screen.linked.map(row => row.dueCents), [10000, 5000, -1500]);
    const created = await call('POST', { amount: 120, method: 'direct-zelle', divide: true, sendReceipt: true, customerEmail: 'customer@example.test',
        shares: [{ planId: sessionId, cents: 10000 }, { planId: june, cents: 3500 }, { planId: july, cents: -1500 }] });
    assert.equal(created.status, 200);
    assert.deepEqual(received(), [100, 35, -15]);
    const [recorded] = created.data.payments;
    assert.deepEqual([recorded.amount, recorded.unfinished, created.data.newTotal], [120, undefined, 100]);
    assert.deepEqual(recorded.shares.map(share => [share.name, share.amount]), [['Plan', 100], ['June', 35], ['July', -15]]);
    const [part] = history(linked[0]);
    assert.deepEqual([part.manualPaymentId, part.note, part.paidTogether.name], [recorded.id, 'Zelle, paid with “Plan”', 'Plan']);
    assert.equal(chargedNote(part), ' · part of $120.00 paid for 3 plans');
    assert.match(emails[0].html, /Paid towards[\s\S]*June/);

    // A note or date can change without moving money.
    const noted = await call('PATCH', { paymentId: recorded.id, version: recorded.version, amount: 120, method: 'direct-check', note: 'Check 12' });
    assert.deepEqual([received(), history(linked[0])[0].method], [[100, 35, -15], 'Check']);
    const less = await call('PATCH', { paymentId: recorded.id, version: noted.data.payments[0].version, amount: 90, method: 'direct-check' });
    assert.deepEqual(received(), [100, 5, -15]);
    const kept = await call('PATCH', { paymentId: recorded.id, version: less.data.payments[0].version, amount: 90, method: 'direct-check', divide: false });
    assert.deepEqual([received(), history(linked[0])[0].status], [[90, 0, 0], 'voided']);
    const again = await call('PATCH', { paymentId: recorded.id, version: kept.data.payments[0].version, amount: 90, method: 'direct-check', divide: true });
    assert.deepEqual([received(), history(linked[0]).length], [[100, 5, -15], 1]);
    await call('DELETE', { paymentId: recorded.id, version: again.data.payments[0].version });
    assert.deepEqual(received(), [0, 0, 0]);
    assert.deepEqual([session, ...linked].map(record => history(record)[0].status), ['voided', 'voided', 'voided']);
    assert.equal(history(session)[0].dividing, undefined);
    assert.ok(audit.filter(entry => entry[1] === june).length >= 5);
});

test('an interrupted division is marked, and finishes without adding anything twice', async context => {
    context.mock.method(console, 'error', () => {});
    const { call, linked, history, received } = family(context);
    linked[0].offline = true;
    const created = await call('POST', { amount: 135, method: 'direct-cash', divide: true });
    assert.equal(created.status, 200);
    const [recorded] = created.data.payments;
    assert.equal(recorded.unfinished, true);
    assert.deepEqual(received(), [100, 0, -15]);
    assert.equal((await call('PATCH', { paymentId: recorded.id, finish: true })).status, 503);
    linked[0].offline = false;
    const finished = await call('PATCH', { paymentId: recorded.id, finish: true });
    assert.equal(finished.data.payments[0].unfinished, undefined);
    assert.deepEqual([received(), history(linked[1]).length], [[100, 50, -15], 1]);
});

test('nothing is divided when it isn’t asked for, balances changed, or a price is missing', async context => {
    context.mock.method(console, 'warn', () => {});
    const { call, linked, received } = family(context);
    const stale = await call('POST', { amount: 120, method: 'direct-cash', divide: true, shares: [{ planId: sessionId, cents: 12000 }] });
    assert.equal(stale.status, 409);
    linked[0].unpriced = true;
    assert.equal((await call('POST', { amount: 120, method: 'direct-cash', divide: true })).status, 409);
    assert.deepEqual(received(), [0, 0, 0]);
    assert.equal((await call('POST', { amount: 120, method: 'direct-cash' })).status, 200);
    assert.deepEqual(received(), [120, 0, 0]);
});

test('a linked plan’s part can only be changed on the plan it was recorded on', async context => {
    context.mock.method(console, 'warn', () => {});
    const part = { ...legacy, manualPaymentId: randomUUID(), manualMethod: 'direct-cash', planAmount: 25, paidTogether: { charged: 90, count: 2, planId: june, name: 'June' } };
    const { call, audit } = fixture(context, [part]);
    const [listed] = (await call()).data.payments;
    assert.deepEqual(listed.partOf, { planId: june, name: 'June' });
    const refused = await call('DELETE', { paymentId: listed.id, version: listed.version });
    assert.deepEqual([refused.status, audit.length], [409, 0]);
    assert.match(refused.data.error, /June/);
});

test('corrected amounts are divided again from what was owed before', () => {
    const rows = [{ id: 'a', dueCents: 0 }, { id: 'b', dueCents: 1000 }, { id: 'c', dueCents: 500 }];
    const before = [{ planId: 'a', cents: 2000 }, { planId: 'gone', cents: 300 }, { planId: 'b', cents: 100 }];
    assert.deepEqual(divideReceived(rows, 3500, before), [{ planId: 'a', cents: 2000 }, { planId: 'gone', cents: 300 }, { planId: 'b', cents: 1100 }, { planId: 'c', cents: 100 }]);
    assert.deepEqual(divideReceived([{ id: 'a', dueCents: 100 }, { id: 'b', dueCents: -500 }], 50), [{ planId: 'a', cents: 50 }]);
    assert.equal(divideReceived([{ id: 'a', dueCents: 100 }, { id: 'b', dueCents: null }], 50), null);
});

const { SENDER_EMAIL } = require('../netlify/functions/utils/email-config');
const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const loadPaymentEntry = require('./helpers/load-payment-entry.cjs');
const { activePaymentEntries, formatPaymentDate, paymentTotal, preserveManualPayments } = require('../utils/paymentHistory.mjs');

const sessionId = 'recPlan00000000001';
const storeId = 'recStore0000000001';
const otherStoreId = 'recStore0000000002';
const publisher = 'recPublisher000001';
const owner = 'recPlanOwner000001';
const unlinkedPublisher = 'recPublisher000002';
const stripe = { paymentIntentId: 'pi_fixture', amount: 70, date: '2026-11-12T15:00:00Z', method: 'Card', status: 'succeeded' };
const legacy = { paymentIntentId: null, amount: 25, date: '2026-11-20T19:18:00Z', method: 'Cash', status: 'succeeded', recordedBy: 'dashboard-fixture', recordedAt: '2026-11-20T19:18:00Z' };

function fixture(context, initialHistory = [stripe, legacy], { auditUnavailable = false } = {}) {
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
    delete require.cache[require.resolve('../netlify/functions/utils/payment-ledger-lock')];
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

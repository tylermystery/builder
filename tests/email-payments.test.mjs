import { test } from 'node:test';
import assert from 'node:assert/strict';
import { htmlToText, isVerifiedSender, readPaymentEmail } from '../netlify/functions/utils/payment-email-parser.mjs';
import { describePlan, monthIn, suggestPlans } from '../netlify/functions/utils/payment-email-matching.mjs';
import { syncMailbox } from '../netlify/functions/utils/payment-email-sync.mjs';
import { createEmailPaymentsHandler } from '../netlify/functions/utils/email-payments-handler.mjs';
import { defaultStart, summarize, toCents } from '../components/emailPayments.js';

const cashApp = `D Dan Richardson Today For Rent +$500.00 Transaction details Complete Payment received Payment between Recipient: Example Collaborative Sender: Dan Richardson Deposited to Cash balance Transaction number #D-9E3O462NM Fees $13.15 in added fees Open this receipt in Cash App Don't forward this email`;
const mercury = `Hi Tyler, $1,186.69 was received from MRE RET LLC via ACH in to Example Collaborative’s Mercury checking account ••0301. If you have any questions, you can reply to this email.`;
const usBank = `Log in A new payment of $1,800.00 from Gordon Kirkwood was deposited in your account. Credited to account ending in: 6115 Received date: 10/19/2026 Message from Gordon Kirkwood: OCTOBER The money is ready for use right now. Pay it forward! Now that you have a little more money, why not settle up with someone you owe? Just log in to your account and go to "Send Money with Zelle ®"`;
const pass = domain => `mx.google.com; dkim=pass header.i=@${domain} header.s=s1; spf=pass; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${domain}`;

function email(from, text, { subject = '', auth = pass(from.match(/@([\w.-]+)/)[1]), at = '2026-10-19T17:42:00Z' } = {}) {
    return { headers: [{ name: 'Authentication-Results', value: auth }, { name: 'From', value: from }, { name: 'Subject', value: subject }], texts: [text], receivedAt: Date.parse(at), timeZone: 'America/Los_Angeles' };
}
const usBankFrom = 'U.S. Bank Alerts <usbank@notifications.usbank.com>';

test('reads the payment details from each service', () => {
    const cash = readPaymentEmail(email('Cash App <cash@square.com>', cashApp, { at: '2026-09-22T05:30:00Z' }));
    assert.deepEqual([cash.payer, cash.amountCents, cash.feeCents, cash.memo, cash.reference, cash.method, cash.verified, cash.problem],
        ['Dan Richardson', 50000, 1315, 'Rent', 'D-9E3O462NM', 'direct-cashapp', true, null]);
    assert.equal(cash.receivedOn, '2026-09-21', 'uses the store’s own calendar day');
    const ach = readPaymentEmail(email('Mercury <hello@mercury.com>', mercury));
    assert.deepEqual([ach.payer, ach.amountCents, ach.method, ach.destination], ['MRE RET LLC', 118669, 'direct-ach', 'Example Collaborative’s Mercury checking ••0301']);
    const zelle = readPaymentEmail(email(usBankFrom, usBank, { at: '2026-10-21T17:42:00Z' }));
    assert.deepEqual([zelle.payer, zelle.amountCents, zelle.memo, zelle.receivedOn, zelle.method], ['Gordon Kirkwood', 180000, 'OCTOBER', '2026-10-19', 'direct-zelle']);
});

test('reads HTML emails, new sender addresses and older subject lines', () => {
    const html = `<head><style>p{}</style></head><table><tr><td>A new payment of <b>$1,800.00</b> from<br>Gordon&nbsp;Kirkwood was deposited in your account.</td></tr><tr><td>Received date: 10/19/2026</td></tr></table>`;
    assert.equal(readPaymentEmail(email(usBankFrom, htmlToText(html))).payer, 'Gordon Kirkwood');
    const cash = readPaymentEmail(email('Cash App <noreply@notifications.cash.app>', 'View receipt', { subject: 'Dan Richardson sent you $500 for October rent' }));
    assert.deepEqual([cash.payer, cash.amountCents, cash.memo], ['Dan Richardson', 50000, 'October rent']);
});

test('leaves out money going out and other senders, and sets payouts aside', () => {
    assert.equal(readPaymentEmail(email('Mercury <hello@mercury.com>', 'Your payment of $900.00 to Acme was sent.')), null);
    assert.equal(readPaymentEmail(email(usBankFrom, 'You sent $40.00 to Pat. The payment was deposited.')), null);
    assert.equal(readPaymentEmail(email('Someone <pat@example.com>', usBank)), null);
    const payout = readPaymentEmail(email('Mercury <hello@mercury.com>', mercury.replace('MRE RET LLC', 'STRIPE')));
    assert.match(payout.ignoredReason, /Payout from STRIPE/);
});

test('keeps incoming money it cannot fully read, marked for a person to check', () => {
    const unknown = readPaymentEmail(email(usBankFrom, 'A deposit of $75.00 was posted to your account.'));
    assert.equal(unknown.amountCents, 7500);
    assert.match(unknown.problem, /payer could not be read/);
    const waiting = readPaymentEmail(email('Cash App <cash@square.com>', cashApp.replace('Complete', 'Pending')));
    assert.match(waiting.problem, /Pending/);
    assert.equal(waiting.reference, null);
});

test('trusts only Gmail’s own check of the sender', () => {
    const check = (...values) => isVerifiedSender(values.map(value => ({ name: 'Authentication-Results', value })), 'usbank@notifications.usbank.com');
    assert.equal(check(pass('notifications.usbank.com')), true);
    assert.equal(check('mx.google.com; dmarc=fail (p=NONE) header.from=notifications.usbank.com', pass('notifications.usbank.com')), false);
    assert.equal(check(pass('evil.example')), false);
    assert.equal(check('evil.example; dmarc=pass header.from=usbank.com'), false);
    assert.equal(check('mx.google.com; dkim=pass header.i=@usbank.com header.s=a'), true);
    assert.equal(check(), false);
});

const store = 'recStore0000000001';
const publisher = 'recPublisher000001';
const record = (id, name, { history = [], data = {}, stores = [store] } = {}) => ({ id, fields: {
    Name: name, Stores: stores, PaymentHistory: history.length ? JSON.stringify(history) : undefined,
    'Amount Received': history.reduce((sum, entry) => sum + entry.amount, 0) || undefined,
    'Items with Variations': JSON.stringify({ eventDetails: { eventName: name }, ...data }),
} });
let count = 0;
const paid = (payer, dollars, receivedOn, extra = {}) => ({
    id: `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`, status: 'pending', verified: true, problem: null, memo: null, reference: null, source: 'usbank', method: 'direct-zelle',
    payer, amount_cents: dollars * 100, received_on: receivedOn, received_at: new Date(`${receivedOn}T18:00:00Z`), allocations: [], ...extra,
});
const gordonPlans = [record('recGordonSep00001', 'Gordon September'), record('recGordonOct00001', 'Gordon October'), record('recGordonNov00001', 'Gordon November'), record('recOther000000001', 'Quentin monthly')];
const suggest = (payments, records, due = 1800) => suggestPlans(payments, records.map(item => describePlan(item, [publisher])), async ids => new Map(ids.map(id => [id, typeof due === 'number' ? due * 100 : due[id]])));

test('matches a payer’s first name and the month in the memo', async () => {
    const october = paid('Gordon Kirkwood', 1800, '2026-10-19', { memo: 'OCTOBER' });
    const { likely, options } = (await suggest([october], gordonPlans)).get(october.id);
    assert.equal(options[0].planId, 'recGordonOct00001');
    assert.equal(likely, true);
    assert.equal(options.some(option => option.planId === 'recOther000000001'), false);
});

test('offers the oldest month first without a memo, but does not call it likely', async () => {
    const unclear = paid('Gordon Kirkwood', 1800, '2026-11-02');
    const { likely, options } = (await suggest([unclear], gordonPlans)).get(unclear.id);
    assert.equal(likely, false);
    assert.equal(options[0].planId, 'recGordonSep00001');
});

test('does not offer the same balance to two payments, or trust unverified ones', async () => {
    const [first, second] = [paid('Gordon Kirkwood', 1800, '2026-10-19', { memo: 'OCTOBER' }), paid('Gordon Kirkwood', 1800, '2026-10-20', { memo: 'October' })];
    const both = await suggest([second, first], gordonPlans);
    assert.deepEqual([both.get(first.id).likely, both.get(second.id).likely], [true, false]);
    const forged = paid('Gordon Kirkwood', 1800, '2026-10-19', { memo: 'OCTOBER', verified: false });
    assert.equal((await suggest([forged], gordonPlans)).get(forged.id).likely, false);
});

test('a plan in credit is no better a match than one that is paid off', async () => {
    const payment = paid('Gordon Kirkwood', 100, '2026-10-19');
    const { likely, options } = (await suggest([payment], gordonPlans.slice(0, 2), { recGordonSep00001: -5000, recGordonOct00001: 180000 })).get(payment.id);
    assert.deepEqual([likely, options.map(option => option.planId)], [false, ['recGordonOct00001', 'recGordonSep00001']]);
});

test('remembers whose plans a payer’s earlier payments went to', async () => {
    const before = paid('MRE RET LLC', 1186.69, '2026-10-21', { status: 'matched', allocations: [{ planId: 'recGordonOct00001', amountCents: 118669 }] });
    const next = paid('MRE RET LLC', 1186.69, '2026-11-21', { memo: 'Nov' });
    assert.equal((await suggest([next], gordonPlans)).get(next.id).options.length, 0);
    const { likely, options } = (await suggest([before, next], gordonPlans)).get(next.id);
    assert.deepEqual([options[0].planId, likely], ['recGordonNov00001', true]);
});

test('spots a payment that was already typed in by hand, once', async () => {
    const manual = { paymentIntentId: null, manualPaymentId: 'm1', manualMethod: 'direct-etransfer', method: 'E-Transfer', amount: 1800, date: '2026-12-02T00:00:00Z', status: 'succeeded' };
    const plans = [record('recGordonOct00001', 'Gordon October', { history: [manual] })];
    const [first, second] = [paid('Gordon Kirkwood', 1800, '2026-10-19', { memo: 'OCTOBER' }), paid('Gordon Kirkwood', 1800, '2026-10-20', { memo: 'OCTOBER' })];
    const found = await suggest([first, second], plans, 0);
    assert.deepEqual(found.get(first.id).recorded, { planId: 'recGordonOct00001', entryId: 'm1' });
    assert.equal(found.get(first.id).likely, false);
    assert.equal(found.get(second.id).recorded, null);
});

test('reads months from names without mistaking other words', () => {
    assert.deepEqual(monthIn('Rent Sept 2026'), { month: 9, year: 2026 });
    assert.equal(monthIn('Marching band'), null);
});

function mailboxPool(mailbox, saved) {
    const query = async (sql, args = []) => {
        if (sql.includes('pg_try_advisory')) return { rows: [{ locked: true }] };
        if (sql.startsWith('SELECT * FROM payment_mailboxes')) return { rows: [{ ...mailbox }] };
        if (sql.startsWith('SELECT message_id')) return { rows: args[1].filter(id => saved.has(id)).map(message_id => ({ message_id })) };
        if (sql.startsWith('INSERT INTO email_payments')) { saved.set(args[2], args); return { rowCount: 1 }; }
        if (sql.includes('SET page_token = $2')) Object.assign(mailbox, { page_token: args[1], scan_started_at: args[2] });
        else if (sql.includes('SET page_token = NULL')) Object.assign(mailbox, { page_token: null, scan_started_at: null, scanned_through: args[1], scan_from: args[2] });
        else if (sql.includes('SET status = $2')) Object.assign(mailbox, { status: args[1], last_error: args[2] });
        return { rows: [] };
    };
    return { query, connect: async () => ({ query, release() {} }) };
}

test('reads a long mailbox over several runs and keeps its place', async () => {
    const mailbox = { id: 'm', store_id: store, status: 'active', scan_from: '2026-01-01T00:00:00Z', time_zone: 'America/Los_Angeles' };
    const saved = new Map();
    const pages = [['a'], ['b', 'gone']];
    const gmail = {
        accessToken: async () => 'token',
        list: async (token, params) => { const page = Number(params.get('pageToken') || 0); return { messages: pages[page].map(id => ({ id })), nextPageToken: page === 0 ? '1' : undefined }; },
        get: async (token, id) => {
            if (id === 'gone') throw Object.assign(new Error(), { status: 404 });
            const { headers, texts, receivedAt } = email(usBankFrom, usBank);
            return { internalDate: String(receivedAt), payload: { headers, mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: Buffer.from(texts[0]).toString('base64url') } }] } };
        },
    };
    const run = () => syncMailbox('m', { pool: mailboxPool(mailbox, saved), gmail, htmlToText, deadline: 0, now: () => Date.parse('2026-12-27T00:00:00Z') });
    assert.deepEqual(await run(), { done: false, found: 1 });
    assert.deepEqual(await run(), { done: true, found: 1 });
    assert.deepEqual([...saved.keys()], ['a', 'b']);
    assert.equal(mailbox.scan_from, '2026-12-24T00:00:00.000Z');
    gmail.accessToken = async () => { throw Object.assign(new Error(), { status: 400, reconnect: true }); };
    assert.match((await run()).error, /connect this mailbox again/);
    assert.equal(mailbox.status, 'reconnect');
});

function api({ payment, plans = gordonPlans, failSave = 0, readBill }) {
    const records = new Map(structuredClone(plans).map(item => [item.id, item]));
    const row = { ...payment };
    const audit = [];
    let failures = failSave;
    const query = async (sql, args = []) => {
        if (sql.includes('pg_try_advisory')) return { rows: [{ locked: true }] };
        if (sql.startsWith('INSERT INTO manual_payment_audit')) audit.push(args);
        else if (sql.includes("SET status = 'recording'")) Object.assign(row, { status: 'recording', allocations: JSON.parse(args[1]), amount_cents: args[2] });
        else if (sql.includes("SET status = 'matched', allocations")) Object.assign(row, { status: 'matched', allocations: JSON.parse(args[1]) });
        else if (sql.includes("SET status = 'matched'")) row.status = 'matched';
        else if (sql.includes("SET status = 'pending'")) Object.assign(row, { status: 'pending', allocations: [] });
        else if (sql.includes("SET status = 'ignored'")) row.status = 'ignored';
        else if (sql.includes('SELECT 1')) return { rows: [] };
        else if (sql.includes('FROM email_payments')) return { rows: [structuredClone(row)] };
        return { rows: [] };
    };
    const pool = { query, connect: async () => ({ query, release() {} }) };
    const handler = createEmailPaymentsHandler({
        authenticate: request => (request.headers.get('authorization') ? { id: request.headers.get('authorization') } : null),
        pool: () => pool,
        load: async (path, params) => {
            if (params) return { records: [...records.values()].map(item => structuredClone(item)) };
            if (path === `Stores/${store}`) return { id: store, fields: { Name: 'Shop', PublishPermission: [publisher] } };
            return structuredClone(records.get(path.split('/')[1]) || null);
        },
        save: async (path, fields) => {
            if (failures > 0 && (failures -= 1) === 0) throw new Error('offline');
            Object.assign(records.get(path.split('/')[1]).fields, fields);
        },
        lockLedger: (id, work) => work({ query }),
        readDue: async ids => new Map(ids.map(id => [id, 180000])),
        google: { isConfigured: () => true },
        ...(readBill && { readBill: id => readBill(id, records), readParents: async () => [gordonPlans[0].id] }),
    });
    const call = async (body, actor = publisher) => {
        const response = await handler(new Request(`https://example.test/api/email-payments?storeId=${store}`, {
            method: body ? 'POST' : 'GET', headers: actor ? { authorization: actor } : {}, body: body && JSON.stringify({ storeId: store, paymentId: payment.id, ...body }),
        }));
        return { status: response.status, data: await response.json() };
    };
    const history = id => JSON.parse(records.get(id).fields.PaymentHistory || '[]');
    return { call, row, audit, history, records };
}
const october = [{ planId: 'recGordonOct00001', amountCents: 180000 }];

test('only the store’s publishers can see or change payments', async () => {
    const { call, row } = api({ payment: paid('Gordon Kirkwood', 1800, '2026-10-19') });
    assert.equal((await call(null, '')).status, 401);
    assert.equal((await call(null, 'recSomeoneElse0001')).status, 403);
    assert.equal((await call({ action: 'confirm', allocations: october }, 'recSomeoneElse0001')).status, 403);
    assert.equal(row.status, 'pending');
});

test('confirming adds one manual payment, and undoing voids it', async () => {
    const { call, row, audit, history, records } = api({ payment: paid('Gordon Kirkwood', 1800, '2026-10-19', { memo: 'OCTOBER' }) });
    assert.equal((await call({ action: 'confirm', allocations: october })).status, 200);
    const [entry] = history('recGordonOct00001');
    assert.deepEqual([entry.amount, entry.method, entry.paymentDate, entry.status, entry.emailPaymentId], [1800, 'Zelle', '2026-10-19', 'succeeded', row.id]);
    assert.equal(records.get('recGordonOct00001').fields['Amount Received'], 1800);
    assert.equal((await call({ action: 'confirm', allocations: october })).status, 409);
    assert.equal(history('recGordonOct00001').length, 1);
    assert.equal((await call({ action: 'reopen' })).status, 200);
    assert.equal(history('recGordonOct00001')[0].status, 'voided');
    assert.equal(records.get('recGordonOct00001').fields['Amount Received'], 0);
    assert.deepEqual([row.status, audit.map(args => args[5])], ['pending', ['record', 'void']]);
});

test('a split that is interrupted finishes without adding anything twice', async () => {
    const { call, row, history } = api({ payment: paid('Gordon Kirkwood', 1800, '2026-10-19'), failSave: 2 });
    const split = [{ planId: 'recGordonSep00001', amountCents: 80000 }, { planId: 'recGordonOct00001', amountCents: 100000 }];
    assert.equal((await call({ action: 'confirm', allocations: split })).status, 503);
    assert.equal(row.status, 'recording');
    assert.equal((await call({ action: 'confirm' })).status, 200);
    assert.deepEqual([history('recGordonSep00001').map(entry => entry.amount), history('recGordonOct00001').map(entry => entry.amount)], [[800], [1000]]);
});

test('refuses amounts over the payment and plans of other stores', async () => {
    const plans = [...gordonPlans, record('recElsewhere00001', 'Elsewhere', { stores: ['recStore0000000002'] })];
    const { call, row } = api({ payment: paid('Gordon Kirkwood', 1800, '2026-10-19'), plans });
    assert.equal((await call({ action: 'confirm', allocations: [{ planId: 'recGordonOct00001', amountCents: 180001 }] })).status, 400);
    assert.equal((await call({ action: 'confirm', allocations: [{ planId: 'recElsewhere00001', amountCents: 100 }] })).status, 403);
    assert.equal((await call({ action: 'confirm', allocations: [] })).status, 400);
    assert.equal(row.status, 'pending');
});

test('ties an email to a payment typed in before without adding or voiding it', async () => {
    const manual = { paymentIntentId: null, manualPaymentId: 'm1', manualMethod: 'direct-cash', method: 'Cash', amount: 1800, date: '2026-10-19T00:00:00Z', paymentDate: '2026-10-19', status: 'succeeded' };
    const { call, row, history } = api({ payment: paid('Gordon Kirkwood', 1800, '2026-10-19'), plans: [record('recGordonOct00001', 'Gordon October', { history: [manual] })] });
    const { recorded } = (await call()).data.payments[0].suggestion;
    assert.equal(recorded.name, 'Gordon October');
    assert.equal((await call({ action: 'link', ...recorded })).status, 200);
    assert.equal(row.status, 'matched');
    await call({ action: 'reopen' });
    assert.deepEqual(history('recGordonOct00001'), [manual]);
});

test('a payment for a plan with linked plans is divided between them, and undone on all of them', async () => {
    const [september, october_, november] = gordonPlans.map(plan => plan.id);
    const owed = { [september]: 100000, [october_]: 50000, [november]: 50000 };
    const readBill = async (id, records) => (id === september ? { rows: Object.entries(owed).map(([planId, cents]) => ({
        id: planId, name: records.get(planId).fields.Name, dueCents: cents - Math.round((records.get(planId).fields['Amount Received'] || 0) * 100) })) } : null);
    const allocations = [{ planId: september, amountCents: 180000, divide: true }];
    const { call, row, history, records } = api({ payment: paid('Gordon Kirkwood', 1800, '2026-10-19'), readBill, failSave: 3 });
    const received = () => [september, october_, november].map(id => records.get(id).fields['Amount Received'] || 0);
    const shown = await call({ action: 'preview', allocations });
    assert.deepEqual(shown.data.allocations[0].shares.map(share => [share.name, share.cents]), [['Gordon September', 100000], ['Gordon October', 50000], ['Gordon November', 30000]]);
    assert.deepEqual([row.status, received()], ['pending', [0, 0, 0]]);

    // The third save fails: finishing fills in the rest with the same division.
    assert.equal((await call({ action: 'confirm', allocations })).status, 503);
    assert.equal((await call({ action: 'confirm' })).status, 200);
    assert.deepEqual([received(), row.status, history(october_).length], [[1000, 500, 300], 'matched', 1]);
    const listed = (await call()).data;
    assert.deepEqual([listed.parents, listed.payments[0].allocations[0].shares.length], [[september], 3]);
    assert.equal((await call({ action: 'reopen' })).status, 200);
    assert.deepEqual([received(), history(november)[0].status, history(september)[0].dividing], [[0, 0, 0], 'voided', undefined]);

    // Amounts typed for each plan are kept, and only the rest of the linked plans share the parent's part.
    const both = [{ planId: september, amountCents: 120000, divide: true }, { planId: october_, amountCents: 60000 }];
    assert.equal((await call({ action: 'confirm', allocations: both })).status, 200);
    assert.deepEqual(received(), [1000, 600, 200]);
    await call({ action: 'reopen' });
    assert.equal((await call({ action: 'confirm', allocations: [{ planId: september, amountCents: 180000, divide: false }] })).status, 200);
    assert.deepEqual(received(), [1800, 0, 0]);
});

test('the list says when a recorded payment was voided on its plan', async () => {
    const { call, records } = api({ payment: paid('Gordon Kirkwood', 1800, '2026-10-19') });
    await call({ action: 'confirm', allocations: october });
    assert.equal((await call()).data.payments[0].allocations[0].voided, undefined);
    records.get('recGordonOct00001').fields.PaymentHistory = '[]';
    assert.equal((await call()).data.payments[0].allocations[0].voided, true);
});

test('dashboard helpers', () => {
    assert.deepEqual([defaultStart(new Date(2026, 11, 27)), defaultStart(new Date(2027, 0, 5))], ['2026-01-01', '2026-01-01']);
    assert.deepEqual([toCents('$1,186.69'), toCents('0'), toCents('1.234'), toCents('')], [118669, null, null, null]);
    const totals = summarize([{ status: 'matched', amount_cents: 5 }, { status: 'pending', amount_cents: null }, { status: 'ignored', amount_cents: 9 }]);
    assert.deepEqual([totals.found, totals.recorded, totals.reviewCount], [5, 5, 1]);
});

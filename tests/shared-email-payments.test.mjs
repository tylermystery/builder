import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSharedEmailPayments, reconcile, withChanges } from '../netlify/functions/utils/shared-email-payments.mjs';

const payment = (id, extra = {}) => ({ id, message_id: `m-${id}`, source: 'usbank', reference: null, status: 'pending', allocations: [], mailbox: 'shop@example.com', ...extra });
const mailbox = (extra = {}) => ({ email: 'shop@example.com', status: 'active', page_token: null, ...extra });
const empty = { mailboxes: [], payments: [] };

test('a new release gets every payment and mailbox, and an old one shares what only it has', () => {
    const record = { mailboxes: [mailbox()], payments: [payment('a', { status: 'matched' })] };
    const fresh = reconcile(record, empty);
    assert.deepEqual([fresh.payments, fresh.mailboxes, fresh.next], [record.payments, record.mailboxes, record]);
    const first = reconcile(empty, record);
    assert.deepEqual([first.next, first.payments, first.mailboxes, first.replaced], [record, [], [], []]);
});

test('the shared decision replaces an older copy, even when it was found separately', () => {
    const shared = payment('a', { status: 'matched', reference: 'R1' });
    for (const copy of [payment('a'), payment('b', { message_id: 'm-a' }), payment('c', { reference: 'R1' })]) {
        const { next, payments, replaced } = reconcile({ mailboxes: [mailbox()], payments: [shared] }, { mailboxes: [mailbox()], payments: [copy] });
        assert.deepEqual([next.payments, payments, replaced], [[shared], [shared], [copy.id]]);
    }
});

test('a change updates its own row and keeps the rest', () => {
    const record = { mailboxes: [mailbox()], payments: [payment('a'), payment('b')] };
    const next = withChanges(record, { mailboxes: [mailbox({ status: 'disconnected' })], payments: [payment('b', { status: 'ignored' }), payment('c')] });
    assert.deepEqual([next.mailboxes[0].status, next.payments.map(row => [row.id, row.status])], ['disconnected', [['a', 'pending'], ['b', 'ignored'], ['c', 'pending']]]);
});

test('a change is undone here when the shared record cannot be saved, and conflicts change nothing', async () => {
    const statements = [];
    const query = async sql => { statements.push(sql); return { rows: [] }; };
    const pool = { query, connect: async () => ({ query, release() {} }) };
    const record = { mailboxes: [mailbox()], payments: [payment('a', { status: 'matched' })] };
    const store = { getWithMetadata: async () => ({ data: record, etag: 'e' }), setJSON: async () => { throw new Error('offline'); } };
    const shared = createSharedEmailPayments(() => store);
    const { conflict } = await shared.change(pool, 's', async () => assert.fail('must not run'), { id: 'a', status: 'pending' });
    assert.equal(conflict, true);
    const failing = createSharedEmailPayments(() => ({ ...store, getWithMetadata: async () => null }));
    pool.connect = async () => ({ release() {}, query: async sql => {
        statements.push(sql);
        return { rows: sql.startsWith('SELECT * FROM payment_mailboxes') ? [{ id: 'x', email: 'shop@example.com' }] : [] };
    } });
    await assert.rejects(failing.change(pool, 's', async () => {}), /offline/);
    assert.equal(statements.at(-1), 'ROLLBACK');
});

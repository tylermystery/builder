import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSharedEmailInsights, reconcile, recoveredInsights, withChanges } from '../netlify/functions/utils/shared-email-insights.mjs';

const quote = (fingerprint, extra = {}) => ({ id: `id-${fingerprint}`, kind: 'quote', fingerprint, status: 'suggested', text: fingerprint, mailbox: 'shop@example.com', sources: [], ...extra });
const scan = (id, extra = {}) => ({ id, status: 'done', mailbox: 'shop@example.com', created_at: '2026-01-01', updated_at: '2026-01-01', ...extra });
const local = (extra = {}) => ({ emails: new Set(['shop@example.com']), insights: [], scans: [], ...extra });
const record = (extra = {}) => ({ insights: [], scans: [], removed: [], ...extra });

test('a new release gets every quote and decision, and shares what only it has', () => {
    const shared = record({ insights: [quote('a', { status: 'approved' })] });
    assert.deepEqual(reconcile(shared, local()).insights, shared.insights);
    const both = reconcile(shared, local({ insights: [quote('a'), quote('b')] }));
    assert.deepEqual(both.next.insights.map(row => [row.fingerprint, row.status]), [['a', 'approved'], ['b', 'suggested']]);
    assert.deepEqual(both.insights, shared.insights, 'the shared decision replaces the older copy');
    const settled = reconcile(shared, local({ insights: shared.insights }));
    assert.deepEqual([settled.next, settled.insights, settled.gone], [shared, [], []]);
});

test('a release without the mailbox shows its quotes and doesn’t lose where they came from', () => {
    const shared = record({ insights: [quote('a', { sources: [{ threadId: 't', mailbox: 'shop@example.com' }] })], scans: [scan('s')] });
    const here = [{ ...shared.insights[0], mailbox: null, sources: [{ threadId: 't', mailbox: null }] }];
    const { insights, scans, next } = reconcile(shared, local({ emails: new Set(), insights: here }));
    assert.deepEqual([insights, scans, next], [[], [], shared]);
    assert.deepEqual(withChanges(shared, local({ emails: new Set(), insights: here })), shared);
    const decided = withChanges(shared, local({ emails: new Set(), insights: [{ ...here[0], status: 'approved' }] }));
    assert.deepEqual([decided.insights[0].status, decided.insights[0].mailbox], ['approved', 'shop@example.com']);
});

test('what was removed stays removed, even where an old copy still has it', () => {
    const next = withChanges(record({ insights: [quote('a'), quote('b')] }), local({ insights: [quote('b')] }));
    assert.deepEqual(next.removed, ['quote:a']);
    const later = reconcile(next, local({ insights: [quote('a'), quote('b')] }));
    assert.deepEqual([later.gone, later.next.insights.length], [['id-a'], 1]);
    assert.deepEqual(withChanges(next, local({ insights: [quote('a'), quote('b')] })).removed, [], 'found again on purpose');
});

test('the copy of a search worked on last wins, and only one search runs', () => {
    const older = scan('s', { status: 'running', conversations_read: 5 });
    const newer = scan('s', { conversations_read: 90, updated_at: '2026-02-01' });
    assert.deepEqual(reconcile(record({ scans: [older] }), local({ scans: [newer] })).next.scans, [newer]);
    assert.deepEqual(reconcile(record({ scans: [newer] }), local({ scans: [older] })).scans, [newer]);
    const two = reconcile(record({ scans: [older] }), local({ scans: [scan('t', { status: 'running', created_at: '2026-03-01' })] })).next.scans;
    assert.deepEqual(two.map(row => [row.id, row.status]), [['s', 'paused'], ['t', 'running']]);
});

test('quotes from an earlier release come across once, never replacing a later decision', async () => {
    const listed = { mailboxes: [{ id: 'm', email: 'shop@example.com' }], insights: [
        { id: 'q', kind: 'quote', original_text: 'Loved it', text: 'Loved it', client_email: 'client@example.com', mailbox_id: 'm', status: 'approved', sources: null },
        { id: 'f', kind: 'faq', original_text: 'Rain?', text: 'Rain?', answer: 'Yes', status: 'suggested', sources: [{ threadId: 't', mailboxId: 'm' }] },
        { id: 'x', kind: 'quote', original_text: 'No address', text: 'No address' },
    ] };
    const rows = recoveredInsights(listed);
    assert.deepEqual(rows.map(row => [row.id, row.status, row.mailbox]), [['q', 'approved', 'shop@example.com'], ['f', 'suggested', null]]);
    assert.ok(rows.every(row => row.fingerprint));

    let saved = { etag: '1', data: record({ insights: [{ ...rows[0], status: 'rejected' }] }) }, loads = 0;
    const shared = createSharedEmailInsights(() => ({
        getWithMetadata: async () => saved,
        setJSON: async (_, data) => { saved = { etag: '2', data }; return { modified: true }; },
    }));
    const pool = { connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) };
    await assert.rejects(shared.recover(pool, 's', async () => { throw new Error('offline'); }));
    assert.equal(saved.data.recovered, undefined, 'tried again next time');
    const load = async () => { loads += 1; return listed; };
    assert.equal(await shared.recover(pool, 's', load), true);
    assert.equal(await shared.recover(pool, 's', load), false);
    assert.deepEqual([loads, saved.data.insights.map(row => row.status)], [1, ['rejected', 'suggested']]);
});

test('a decision is undone here when it can’t be saved for every release', async () => {
    const statements = [];
    const pool = { connect: async () => ({ release() {}, query: async sql => { statements.push(sql); return { rows: sql.includes('email_insights') ? [{ id: 'a', kind: 'quote', fingerprint: 'a' }] : [] }; } }) };
    const shared = createSharedEmailInsights(() => ({ getWithMetadata: async () => null, setJSON: async () => { throw new Error('offline'); } }));
    await assert.rejects(shared.change(pool, 's', async () => {}), /offline/);
    assert.equal(statements.at(-1), 'ROLLBACK');
});

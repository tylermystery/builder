// Keeps quotes and questions found in email, and what a publisher decided about them, in every release.
//
// Works like shared-email-payments.mjs, for the same reason: releases and previews can each run on
// their own copy of the database. One private record per store in Netlify Blobs holds the quotes,
// questions and searches, and a second one the conversations already read, so a search is never
// started over. The record wins over a database copy, except that the copy of a search which was
// worked on last wins. Rows name their mailbox by address, because its id differs between databases.
//
// Call `sync` before reading email_insights or email_insight_scans in a new place, and change
// email_insights only inside `change`: a direct update is undone by the next sync.
import { getStore } from 'netlify-blobs-conditional';
import { fingerprint } from './email-insights-text.mjs';

const ATTEMPTS = 6;
const MAX_REMOVED = 5000;
const insightFields = {
    id: 'uuid', kind: 'text', fingerprint: 'text', thread_id: 'text', item_id: 'text', original_text: 'text', text: 'text', answer: 'text', needs_check: 'text',
    client_name: 'text', client_company: 'text', client_email: 'text', said_at: 'timestamptz', times_asked: 'integer', sources: 'jsonb', status: 'text',
    permission: 'text', credit: 'text', public_label: 'text', resolved_by: 'text', resolved_at: 'timestamptz', created_at: 'timestamptz',
};
const scanFields = {
    id: 'uuid', search_from: 'timestamptz', search_to: 'timestamptz', status: 'text', page_token: 'text', lease_until: 'timestamptz', conversations_read: 'integer',
    reached_at: 'timestamptz', last_error: 'text', failures: 'integer', started_by: 'text', created_at: 'timestamptz', updated_at: 'timestamptz',
};
const names = (fields, prefix = '') => Object.keys(fields).map(name => prefix + name).join(', ');
const types = fields => Object.entries(fields).map(([name, type]) => `${name} ${type}`).join(', ');
const updates = fields => Object.keys(fields).map(name => `${name} = EXCLUDED.${name}`).join(', ');

const openStore = () => getStore({ name: 'email-insights', consistency: 'strong' });
const recordKey = storeId => `stores/${storeId}`;
const threadsKey = storeId => `read/${storeId}`;
const emptyRecord = () => ({ insights: [], scans: [], removed: [] });

const plain = (row, fields) => Object.fromEntries(Object.keys(fields).map(name => [name, row[name] instanceof Date ? row[name].toISOString() : row[name] ?? null]));
/** Text to compare rows by: jsonb doesn't keep the order of keys. */
const stable = value => JSON.stringify(value, (_, inner) => (inner && typeof inner === 'object' && !Array.isArray(inner)
    ? Object.fromEntries(Object.entries(inner).sort(([first], [second]) => (first < second ? -1 : 1))) : inner));
const same = (first, second) => stable(first) === stable(second);
const keyOf = row => `${row.kind}:${row.fingerprint}`;

export async function readLocal(client, storeId) {
    const { rows: mailboxes } = await client.query('SELECT id, email FROM payment_mailboxes WHERE store_id = $1', [storeId]);
    const email = new Map(mailboxes.map(row => [row.id, row.email]));
    const { rows: insights } = await client.query('SELECT * FROM email_insights WHERE store_id = $1 ORDER BY created_at, id', [storeId]);
    const { rows: scans } = await client.query('SELECT * FROM email_insight_scans WHERE store_id = $1 ORDER BY created_at, id', [storeId]);
    return {
        emails: new Set(email.values()),
        insights: insights.map(row => ({
            ...plain(row, insightFields), mailbox: email.get(row.mailbox_id) || null,
            sources: (row.sources || []).map(({ threadId, mailboxId }) => ({ threadId, mailbox: email.get(mailboxId) || null })),
        })),
        scans: scans.map(row => ({ ...plain(row, scanFields), mailbox: email.get(row.mailbox_id) || null })),
    };
}

/** A shared row as this database can hold it: a mailbox that isn't connected here is left out. */
const asHere = (row, emails) => {
    const known = mailbox => (emails.has(mailbox) ? mailbox : null);
    return { ...row, mailbox: known(row.mailbox), ...(row.sources && { sources: row.sources.map(source => ({ ...source, mailbox: known(source.mailbox) })) }) };
};

/** Adds what only this database has to the record, then lists what has to change here to match it. */
export function reconcile(record, local) {
    const removed = new Set(record.removed);
    const shared = new Set(record.insights.map(keyOf));
    const mine = new Map(local.insights.map(row => [keyOf(row), row]));
    const insights = [...record.insights, ...local.insights.filter(row => !shared.has(keyOf(row)) && !removed.has(keyOf(row)))];

    const scans = new Map(record.scans.map(row => [row.id, row]));
    for (const row of local.scans) {
        const other = scans.get(row.id);
        if (!other || row.updated_at >= other.updated_at) scans.set(row.id, { ...row, mailbox: row.mailbox || other?.mailbox || null });
    }
    // Only one search may run for a store at a time; the one started last goes on.
    const running = [...scans.values()].filter(row => row.status === 'running').sort((first, second) => (first.created_at < second.created_at ? 1 : -1));
    for (const row of running.slice(1)) scans.set(row.id, { ...row, status: 'paused', lease_until: null });

    const mineScans = new Map(local.scans.map(row => [row.id, row]));
    return {
        next: { ...record, insights, scans: [...scans.values()] },
        insights: insights.filter(row => !same(asHere(row, local.emails), mine.get(keyOf(row)))),
        // A search can't be kept without its mailbox; it is added here once that is connected.
        scans: [...scans.values()].filter(row => local.emails.has(row.mailbox) && !same(row, mineScans.get(row.id))),
        gone: local.insights.filter(row => removed.has(keyOf(row)) && !shared.has(keyOf(row))).map(row => row.id),
    };
}

/** The record after work was done in this database. */
export function withChanges(record, local) {
    const before = new Map(record.insights.map(row => [keyOf(row), row]));
    const now = new Set(local.insights.map(keyOf));
    const insights = local.insights.map(row => {
        const old = before.get(keyOf(row));
        // Keep the address of a mailbox this database doesn't have.
        return old && same(asHere(old, local.emails), row) ? old : { ...row, mailbox: row.mailbox || old?.mailbox || null };
    });
    const removed = [...record.removed, ...[...before.keys()].filter(key => !now.has(key))].filter(key => !now.has(key));
    const scans = new Map(record.scans.map(row => [row.id, row]));
    for (const row of local.scans) scans.set(row.id, row);
    return { ...record, insights, scans: [...scans.values()], removed: [...new Set(removed)].slice(-MAX_REMOVED) };
}

async function apply(client, storeId, { insights, scans, gone }) {
    if (gone.length) await client.query('DELETE FROM email_insights WHERE store_id = $1 AND id = ANY($2::uuid[])', [storeId, gone]);
    if (insights.length) {
        const { rows } = await client.query('SELECT id, email FROM payment_mailboxes WHERE store_id = $1', [storeId]);
        const id = new Map(rows.map(row => [row.email, row.id]));
        const values = insights.map(row => ({ ...row, mailbox_id: id.get(row.mailbox) || null, sources: row.sources.map(({ threadId, mailbox }) => ({ threadId, mailboxId: id.get(mailbox) || null })) }));
        await client.query(`INSERT INTO email_insights (store_id, mailbox_id, ${names(insightFields)})
            SELECT $1, mailbox_id, ${names(insightFields)} FROM jsonb_to_recordset($2::jsonb) AS shared (mailbox_id uuid, ${types(insightFields)})
            ON CONFLICT (store_id, kind, fingerprint) DO UPDATE SET mailbox_id = EXCLUDED.mailbox_id, ${updates(insightFields)}`, [storeId, JSON.stringify(values)]);
    }
    // Finished and paused searches first, so a running one never meets another that is about to stop.
    for (const row of [...scans].sort((first, second) => (first.status === 'running') - (second.status === 'running'))) {
        await client.query(`INSERT INTO email_insight_scans (store_id, mailbox_id, ${names(scanFields)})
            SELECT $1, mailbox.id, ${names(scanFields, 'shared.')} FROM jsonb_to_recordset($2::jsonb) AS shared (mailbox text, ${types(scanFields)})
            JOIN payment_mailboxes mailbox ON mailbox.store_id = $1 AND mailbox.email = shared.mailbox
            ON CONFLICT (id) DO UPDATE SET ${updates(scanFields)}`, [storeId, JSON.stringify([row])]);
    }
}

/** What an earlier release's page listed, as rows of the record. Rows that can't be identified are left out. */
export function recoveredInsights({ insights = [], mailboxes = [] }) {
    const email = new Map(mailboxes.map(row => [row.id, row.email]));
    return insights.filter(row => row.id && row.original_text && ['quote', 'faq'].includes(row.kind) && (row.kind === 'faq' || row.client_email)).map(row => ({
        ...plain(row, insightFields),
        fingerprint: row.kind === 'quote' ? fingerprint(row.client_email, row.original_text) : fingerprint(row.original_text),
        times_asked: row.times_asked || 1, resolved_by: null, created_at: row.said_at || new Date(0).toISOString(),
        // Rejected quotes are erased a week after the decision, which that page doesn't date.
        resolved_at: row.status === 'suggested' ? null : new Date().toISOString(),
        mailbox: email.get(row.mailbox_id) || null,
        sources: (row.sources || []).map(({ threadId, mailboxId }) => ({ threadId, mailbox: email.get(mailboxId) || null })),
    }));
}

export function createSharedEmailInsights(getRecordStore = openStore) {
    async function inStep(pool, storeId, name, work) {
        for (let turn = 0; turn < ATTEMPTS; turn += 1) {
            const client = await pool.connect();
            let retry;
            try {
                await client.query('BEGIN');
                await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`shared-email-insights:${name}:${storeId}`]);
                const { value, saved } = await work(client);
                retry = !saved;
                await client.query(saved ? 'COMMIT' : 'ROLLBACK');
                if (saved) return value;
            } catch (error) {
                await client.query('ROLLBACK').catch(() => {});
                throw error;
            } finally {
                client.release();
            }
            if (retry) await new Promise(resolve => { setTimeout(resolve, 50 + Math.random() * 100 * (turn + 1)); });
        }
        throw new Error('The shared quotes record is busy');
    }

    const save = async (key, found, before, next) => same(next, before)
        || Boolean((await getRecordStore().setJSON(key, next, found ? { onlyIfMatch: found.etag } : { onlyIfNew: true })).modified);

    /**
     * Run `work(client)`, which changes this store's quotes and questions here, and save the outcome for every
     * release. It can run more than once, so it must only use the database. `adjust` can change the record first.
     */
    async function change(pool, storeId, work = null, adjust = null) {
        return inStep(pool, storeId, 'record', async client => {
            const found = await getRecordStore().getWithMetadata(recordKey(storeId), { type: 'json' });
            const record = { ...emptyRecord(), ...found?.data };
            const changes = reconcile(adjust ? adjust(record) : record, await readLocal(client, storeId));
            await apply(client, storeId, changes);
            let { next } = changes;
            let value;
            if (work) {
                value = await work(client);
                next = withChanges(next, await readLocal(client, storeId));
            }
            return { value, saved: await save(recordKey(storeId), found, record, next) };
        });
    }

    return {
        change,
        sync: (pool, storeId) => change(pool, storeId),

        /** Share which conversations have been read, both ways. */
        syncRead: (pool, storeId) => inStep(pool, storeId, 'read', async client => {
            const found = await getRecordStore().getWithMetadata(threadsKey(storeId), { type: 'json' });
            const { rows } = await client.query(`SELECT mailbox.email, thread.thread_id, thread.history_id FROM email_insight_threads thread
                JOIN payment_mailboxes mailbox ON mailbox.id = thread.mailbox_id WHERE mailbox.store_id = $1`, [storeId]);
            const next = structuredClone(found?.data || {});
            const here = new Map();
            for (const { email, thread_id: thread, history_id: history } of rows) {
                here.set(`${email} ${thread}`, history);
                const box = next[email] ||= {};
                if (!(Number(box[thread]) > Number(history))) box[thread] = history;
            }
            const missing = Object.entries(next).flatMap(([email, threads]) => Object.entries(threads)
                .filter(([thread, history]) => here.get(`${email} ${thread}`) !== history).map(([thread, history]) => ({ email, thread, history })));
            if (missing.length) {
                await client.query(`INSERT INTO email_insight_threads (mailbox_id, thread_id, history_id)
                    SELECT mailbox.id, shared.thread, shared.history FROM jsonb_to_recordset($2::jsonb) AS shared (email text, thread text, history text)
                    JOIN payment_mailboxes mailbox ON mailbox.store_id = $1 AND mailbox.email = shared.email
                    ON CONFLICT (mailbox_id, thread_id) DO UPDATE SET history_id = EXCLUDED.history_id`, [storeId, JSON.stringify(missing)]);
            }
            return { saved: await save(threadsKey(storeId), found, found?.data || {}, next) };
        }),

        /** Bring in, once, what `load()` lists from an earlier release. A failed load is tried again next time. */
        async recover(pool, storeId, load) {
            const found = await getRecordStore().getWithMetadata(recordKey(storeId), { type: 'json' });
            if (found?.data?.recovered) return false;
            const listed = await load();
            if (!listed) return false;
            const rows = recoveredInsights(listed);
            await change(pool, storeId, null, record => {
                const known = new Set([...record.insights.map(keyOf), ...record.removed]);
                return { ...record, insights: [...record.insights, ...rows.filter(row => !known.has(keyOf(row)))], recovered: true };
            });
            return true;
        },

        /** Bring every store with a search in step. */
        async syncAll(pool) {
            const { blobs } = await getRecordStore().list({ prefix: 'stores/' });
            const { rows } = await pool.query('SELECT DISTINCT store_id FROM email_insights UNION SELECT DISTINCT store_id FROM email_insight_scans');
            for (const id of new Set([...blobs.map(({ key }) => key.slice('stores/'.length)), ...rows.map(row => row.store_id)])) await change(pool, id);
        },
    };
}

export const sharedEmailInsights = createSharedEmailInsights();

/** Used when nothing is shared: changes only the database at hand. */
export const localInsights = { change: async (pool, storeId, work) => work?.(pool), sync: async () => {}, syncRead: async () => {}, recover: async () => false };

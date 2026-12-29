// Keeps payments found in email, and the mailboxes they come from, available in every release.
//
// Releases and previews can each run on their own copy of the database, so payments used to
// stay behind in the copy they were found in. This keeps one private record per store in
// Netlify Blobs, and brings the database this release is using in step with it, so the rest of
// the code can keep querying email_payments and payment_mailboxes.
//
// The record always wins over a database copy. A change is therefore made with `change`, which
// saves it in both places or in neither. Mailbox access is only ever stored encrypted.
//
// The installed @netlify/blobs is too old for conditional writes, which stop two releases from
// overwriting each other, so a newer one is installed beside it as netlify-blobs-conditional.
import { getStore } from 'netlify-blobs-conditional';

const PREFIX = 'stores/';
const ATTEMPTS = 6;
const mailboxFields = {
    email: 'text', encrypted_refresh_token: 'text', token_iv: 'text', token_tag: 'text', status: 'text', time_zone: 'text',
    history_from: 'timestamptz', scan_from: 'timestamptz', scan_started_at: 'timestamptz', page_token: 'text', scanned_through: 'timestamptz',
    last_checked_at: 'timestamptz', last_error: 'text', connected_by: 'text', find_payments: 'boolean', created_at: 'timestamptz',
};
const paymentFields = {
    id: 'uuid', message_id: 'text', source: 'text', method: 'text', verified: 'boolean', payer: 'text', amount_cents: 'integer', fee_cents: 'integer',
    memo: 'text', reference: 'text', destination: 'text', subject: 'text', problem: 'text', received_on: 'date', received_at: 'timestamptz', status: 'text',
    ignored_reason: 'text', allocations: 'jsonb', resolved_by: 'text', resolved_at: 'timestamptz', created_at: 'timestamptz',
};
const names = fields => Object.keys(fields).join(', ');
const types = fields => Object.entries(fields).map(([name, type]) => `${name} ${type}`).join(', ');
const progress = ['status', 'scan_from', 'scan_started_at', 'page_token', 'scanned_through', 'last_checked_at', 'last_error'];

const openStore = () => getStore({ name: 'email-payments', consistency: 'strong' });
const plain = (row, fields) => Object.fromEntries(Object.keys(fields).map(name => [name, row[name] instanceof Date ? row[name].toISOString() : row[name] ?? null]));
const same = (first, second) => JSON.stringify(first) === JSON.stringify(second);
const samePayment = (first, second) => first.id === second.id || first.message_id === second.message_id
    || Boolean(first.reference && first.source === second.source && first.reference === second.reference);

/** What this database holds for a store, in the form the shared record uses. */
export async function readLocal(client, storeId) {
    const mailboxes = await client.query('SELECT * FROM payment_mailboxes WHERE store_id = $1 ORDER BY created_at, id', [storeId]);
    const payments = await client.query('SELECT *, received_on::text AS received_on FROM email_payments WHERE store_id = $1 ORDER BY received_at, id', [storeId]);
    const emails = new Map(mailboxes.rows.map(row => [row.id, row.email]));
    return {
        mailboxes: mailboxes.rows.map(row => plain(row, mailboxFields)),
        payments: payments.rows.map(row => ({ ...plain(row, paymentFields), mailbox: emails.get(row.mailbox_id) })),
    };
}

/** Adds what only this database has to the record, then lists what has to change here to match it. */
export function reconcile(record, local) {
    const next = { mailboxes: [...record.mailboxes], payments: [...record.payments] };
    next.mailboxes.push(...local.mailboxes.filter(row => !record.mailboxes.some(({ email }) => email === row.email)));
    const known = new Set(record.payments.flatMap(paymentKeys));
    next.payments.push(...local.payments.filter(row => !paymentKeys(row).some(key => known.has(key))));
    const here = new Map(local.payments.map(row => [row.id, row]));
    const payments = next.payments.filter(row => !same(row, here.get(row.id)));
    return {
        next,
        mailboxes: next.mailboxes.filter(row => !same(row, local.mailboxes.find(({ email }) => email === row.email))),
        payments,
        // The same payments as they were here, which the record's versions replace.
        replaced: payments.length ? local.payments.filter(row => payments.some(other => samePayment(row, other))).map(row => row.id) : [],
    };
}
const paymentKeys = row => [`id:${row.id}`, `message:${row.message_id}`, ...(row.reference ? [`reference:${row.source}:${row.reference}`] : [])];

/** Puts rows just changed in this database into the record. */
export function withChanges(record, local) {
    const put = (rows, changed, key) => {
        const changes = new Map(changed.map(row => [row[key], row]));
        return [...rows.map(row => changes.get(row[key]) || row), ...changed.filter(row => !rows.some(other => other[key] === row[key]))];
    };
    return { mailboxes: put(record.mailboxes, local.mailboxes, 'email'), payments: put(record.payments, local.payments, 'id') };
}

async function apply(client, storeId, { mailboxes, payments, replaced }) {
    if (mailboxes.length) {
        await client.query(`INSERT INTO payment_mailboxes (store_id, ${names(mailboxFields)})
            SELECT $1, ${names(mailboxFields)} FROM jsonb_to_recordset($2::jsonb) AS shared (${types(mailboxFields)})
            ON CONFLICT (store_id, email) DO UPDATE SET updated_at = now(), ${Object.keys(mailboxFields).map(name => `${name} = EXCLUDED.${name}`).join(', ')}`,
        [storeId, JSON.stringify(mailboxes)]);
    }
    if (replaced.length) await client.query('DELETE FROM email_payments WHERE store_id = $1 AND id = ANY($2::uuid[])', [storeId, replaced]);
    if (payments.length) {
        await client.query(`INSERT INTO email_payments (store_id, mailbox_id, ${names(paymentFields)})
            SELECT $1, mailbox.id, ${Object.keys(paymentFields).map(name => `shared.${name}`).join(', ')}
            FROM jsonb_to_recordset($2::jsonb) AS shared (mailbox text, ${types(paymentFields)})
            JOIN payment_mailboxes mailbox ON mailbox.store_id = $1 AND mailbox.email = shared.mailbox`,
        [storeId, JSON.stringify(payments)]);
    }
}

export function createSharedEmailPayments(getRecordStore = openStore) {
    /** One try. Returns { retry } when another release saved first. */
    async function attempt(pool, storeId, work, expected) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`shared-email-payments:${storeId}`]);
            const store = getRecordStore();
            const key = `${PREFIX}${storeId}`;
            const saved = await store.getWithMetadata(key, { type: 'json' });
            const record = saved?.data || { mailboxes: [], payments: [] };
            const changes = reconcile(record, await readLocal(client, storeId));
            await apply(client, storeId, changes);
            let { next } = changes;
            let result;
            if (expected && next.payments.find(({ id }) => id === expected.id)?.status !== expected.status) {
                result = { conflict: true };
            } else if (work) {
                result = { value: await work(client) };
                next = withChanges(next, await readLocal(client, storeId));
            }
            if (!same(next, record)) {
                const { modified } = await store.setJSON(key, next, saved ? { onlyIfMatch: saved.etag } : { onlyIfNew: true });
                if (!modified) {
                    await client.query('ROLLBACK');
                    return { retry: true };
                }
            }
            await client.query('COMMIT');
            return result || {};
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally {
            client.release();
        }
    }

    async function change(pool, storeId, work, expected) {
        for (let turn = 0; turn < ATTEMPTS; turn += 1) {
            const result = await attempt(pool, storeId, work, expected);
            if (!result.retry) return result;
            await new Promise(resolve => { setTimeout(resolve, 50 + Math.random() * 100 * (turn + 1)); });
        }
        throw new Error('The shared payment record is busy');
    }

    const sync = (pool, storeId) => change(pool, storeId);

    return {
        /** Bring this database and the shared record in step for one store. Throws, because an outdated list would look complete. */
        sync,

        /**
         * Run `work(client)`, which changes this store's rows here, and save the outcome for every release.
         * It can run more than once, so it must only use the database. With `expected`, a payment that no
         * longer has that status is left alone and { conflict: true } is returned.
         */
        change,

        /** Bring every store in step, for work that isn't about a single store. */
        async syncAll(pool) {
            const { blobs } = await getRecordStore().list({ prefix: PREFIX });
            const { rows } = await pool.query('SELECT DISTINCT store_id FROM payment_mailboxes');
            for (const id of new Set([...blobs.map(({ key }) => key.slice(PREFIX.length)), ...rows.map(row => row.store_id)])) await sync(pool, id);
        },

        /**
         * Run `scan`, which reads a mailbox and saves payments and its place here, then share both.
         * Its place is dropped if the mailbox was reconnected, disconnected or searched again elsewhere meanwhile.
         */
        async scanMailbox(pool, mailboxId, scan) {
            const read = async client => (await client.query('SELECT * FROM payment_mailboxes WHERE id = $1', [mailboxId])).rows[0];
            const mailbox = await read(pool);
            if (!mailbox) return scan();
            await sync(pool, mailbox.store_id);
            const before = await read(pool);
            const result = await scan();
            if (result?.busy) return result;
            const after = await read(pool);
            await change(pool, mailbox.store_id, async client => {
                const current = await read(client);
                const untouched = ['encrypted_refresh_token', 'status', 'history_from', 'scan_from'].every(name => String(current[name]) === String(before[name]));
                if (!untouched) return;
                await client.query(`UPDATE payment_mailboxes SET ${progress.map((name, index) => `${name} = $${index + 2}`).join(', ')} WHERE id = $1`, [mailboxId, ...progress.map(name => after[name])]);
            });
            return result;
        },
    };
}

export const sharedEmailPayments = createSharedEmailPayments();

/**
 * Used when nothing is shared: changes only the database at hand.
 * @type {{ sync: (pool: any, storeId: string) => Promise<any>, change: (pool: any, storeId: string, work: any, expected?: any) => Promise<any> }}
 */
export const localOnly = { sync: async () => {}, change: async (pool, storeId, work) => ({ value: await work(pool) }) };

// Who publishes for a store. The list itself is the store's Airtable
// PublishPermission column, which every permission check in the app reads; the
// database keeps the history of changes and the requests to join.
import formula from './formula-text.js';
import { isRecordId, normalizeEmail } from './wtf-directory.mjs';

const { formulaText } = formula;
export const MAX_PUBLISHERS = 50;
export const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, expose: true, ...extra });
export const publisherIds = store => (Array.isArray(store?.fields?.PublishPermission) ? store.fields.PublishPermission.filter(isRecordId) : []);

export async function airtable(path, init = {}) {
    const { AIRTABLE_PAT, BASE_ID } = process.env;
    if (!AIRTABLE_PAT || !BASE_ID) throw httpError(503, 'Store records are unavailable right now.');
    const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${AIRTABLE_PAT}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
        signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
        console.error('[store-publishers] Airtable refused a request', path.split(/[/?]/)[0], response.status);
        throw response.status === 404 ? httpError(404, 'Shop not found.') : httpError(502, 'Could not reach the store records. Try again shortly.');
    }
    return response.json();
}

async function findUsers(filterByFormula) {
    const users = [];
    let offset;
    do {
        const params = new URLSearchParams({ filterByFormula, ...(offset ? { offset } : {}) });
        for (const field of ['Name', 'Email', 'OwnedStore']) params.append('fields[]', field);
        const page = await airtable(`Users?${params}`);
        users.push(...(page.records || []));
        offset = page.offset;
    } while (offset);
    return users;
}

/** Every account with this email: older sign-ins could leave someone with more than one. */
export const accountsByEmail = email => findUsers(`LOWER(TRIM({Email}))='${formulaText(email)}'`);

export async function createAccount(email) {
    const created = await airtable('Users', {
        method: 'POST',
        // The same starting values as a first sign-in, which then finds this account by its email.
        body: JSON.stringify({ records: [{ fields: { Email: email, Name: email.split('@')[0], NotificationFrequency: 'Real-Time' } }] }),
    });
    if (!isRecordId(created?.records?.[0]?.id)) throw httpError(502, 'The account could not be created.');
    return created.records[0];
}

/** The store's publishers as people: accounts sharing an email are one person. */
export async function publisherPeople(store, actor) {
    const ids = publisherIds(store);
    if (!ids.length) return [];
    const users = new Map((await findUsers(`OR(${ids.map(id => `RECORD_ID()='${id}'`).join(',')})`)).map(user => [user.id, user]));
    const people = new Map();
    for (const id of ids) {
        const fields = users.get(id)?.fields || {};
        const email = normalizeEmail(fields.Email);
        const key = email || id;
        const person = people.get(key) || { userId: id, userIds: [], name: '', email, isOwner: false, isYou: false };
        person.userIds.push(id);
        person.name ||= String(fields.Name || '').trim();
        person.isOwner ||= Array.isArray(fields.OwnedStore) && fields.OwnedStore.includes(store.id);
        person.isYou ||= id === actor.userId || (!!email && email === normalizeEmail(actor.email));
        people.set(key, person);
    }
    return [...people.values()];
}

/** One change at a time to a store's list. A failure, also in Airtable, undoes the database part. */
export async function withStoreLock(pool, storeId, work) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout = '8s'");
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`store-publishers:${storeId}`]);
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error.code === '55P03' ? httpError(409, 'Someone else is changing this shop’s publishers. Try again in a moment.') : error;
    } finally {
        client.release();
    }
}

/** Saves the list, last in a change so that a refusal rolls back what was recorded. */
export const savePublishers = (storeId, ids) => airtable(`Stores/${storeId}`, { method: 'PATCH', body: JSON.stringify({ fields: { PublishPermission: ids } }) });

/** Files a request to publish for a store. Resolves to its status: 'pending' or 'declined'. */
export async function requestStoreAccess(pool, { storeId, storeName, user, email }) {
    const { rows } = await pool.query(
        `INSERT INTO store_access_requests (store_id, user_id, store_name, user_name, user_email) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (store_id, user_id) DO UPDATE SET
           store_name = EXCLUDED.store_name, user_name = EXCLUDED.user_name, user_email = EXCLUDED.user_email,
           requested_at = CASE WHEN store_access_requests.status = 'approved' THEN now() ELSE store_access_requests.requested_at END,
           status = CASE WHEN store_access_requests.status = 'approved' THEN 'pending' ELSE store_access_requests.status END
         RETURNING status`,
        [storeId, user.userId, storeName, user.name, email || null],
    );
    return rows[0].status;
}

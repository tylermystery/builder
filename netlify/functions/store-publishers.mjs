// /api/store-publishers — who publishes for a store, and who is asking to.
//
//   GET  ?storeId=rec…     The store's publishers, open requests and recent changes.
//   GET  ?view=requests    Platform publishers: open requests for every store.
//   POST { action: 'add', storeId, email, createAccount? }
//                          Without an account for that email this answers 404 with
//                          `noAccount`; `createAccount: true` then sets one up.
//   POST { action: 'remove', storeId, userId }
//   POST { action: 'approve' | 'decline', storeId, userId }
//
// Platform publishers can do this for any store, a store's publishers for their
// own. Nobody can remove themselves. Like the shop directory, changes run only on
// the live site (and under `netlify dev`), because every release shares Airtable.
import { getDatabase } from '@netlify/database';
import { directoryAccess, isRecordId, isWtfPublisher, normalizeEmail, publisherEmail, requestUser } from './utils/wtf-directory.mjs';
import {
    MAX_PUBLISHERS, accountsByEmail, airtable, createAccount, httpError, publisherIds, publisherPeople, savePublishers, withStoreLock,
} from './utils/store-publishers.mjs';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

async function loadStore(storeId, actor) {
    if (!isRecordId(storeId)) throw httpError(400, 'Invalid shop.');
    const store = await airtable(`Stores/${storeId}`);
    if (!actor.isPlatform && !publisherIds(store).includes(actor.userId)) throw httpError(403, 'Only this shop’s publishers and platform publishers can manage its publishers.');
    return store;
}

const openRequests = async (pool, storeId = null) => (await pool.query(
    `SELECT store_id, store_name, user_id, user_name, user_email, requested_at FROM store_access_requests
     WHERE status = 'pending' AND ($1::text IS NULL OR store_id = $1) ORDER BY requested_at LIMIT 200`, [storeId],
)).rows.map(row => ({ storeId: row.store_id, storeName: row.store_name, userId: row.user_id, name: row.user_name || '', email: row.user_email || '', at: row.requested_at }));

const recentChanges = async (pool, storeId) => (await pool.query(
    `SELECT action, user_id, email, changed_by_email, created_at FROM store_publisher_changes
     WHERE store_id = $1 ORDER BY created_at DESC, id DESC LIMIT 20`, [storeId],
)).rows.map(row => ({ action: row.action, who: row.email || 'An account without an email', by: row.changed_by_email || 'a publisher', at: row.created_at }));

async function describe(pool, store, actor, canEdit) {
    const [people, requests, changes] = await Promise.all([
        publisherPeople(store, actor),
        canEdit ? openRequests(pool, store.id) : [],
        canEdit ? recentChanges(pool, store.id) : [],
    ]);
    return {
        storeId: store.id, name: store.fields?.Name || '', canEdit, requests, changes, publisherIds: publisherIds(store),
        publishers: people.map(({ userId, name, email, isOwner, isYou }) => ({ userId, name, email, isOwner, isYou })),
    };
}

const record = (client, storeId, action, userId, email, actor) => client.query(
    'INSERT INTO store_publisher_changes (store_id, action, user_id, email, changed_by, changed_by_email) VALUES ($1, $2, $3, $4, $5, $6)',
    [storeId, action, userId, email || null, actor.userId, actor.email || null],
);

const roomFor = ids => { if (ids.length > MAX_PUBLISHERS) throw httpError(400, `A shop can have up to ${MAX_PUBLISHERS} publishers.`); return ids; };

async function add(client, store, actor, data) {
    const email = normalizeEmail(data.email);
    if (email.length > 254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email)) throw httpError(400, 'Enter a valid email address.');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`store-publisher-account:${email}`]);
    let accounts = await accountsByEmail(email);
    const current = publisherIds(store);
    if (accounts.length && accounts.every(account => current.includes(account.id))) throw httpError(409, `${email} already publishes for this shop.`);
    roomFor([...current, 'new']);
    if (!accounts.length) {
        if (data.createAccount !== true) throw httpError(404, `There is no account for ${email} yet.`, { noAccount: true });
        accounts = [await createAccount(email)];
    }
    const ids = roomFor([...new Set([...current, ...accounts.map(account => account.id)])]);
    await record(client, store.id, 'added', accounts[0].id, email, actor);
    await client.query(
        `UPDATE store_access_requests SET status = 'approved', decided_by = $3, decided_at = now()
         WHERE store_id = $1 AND user_id = ANY($2::text[]) AND status <> 'approved'`, [store.id, accounts.map(account => account.id), actor.userId]);
    return ids;
}

async function remove(client, store, actor, data) {
    const person = (await publisherPeople(store, actor)).find(({ userIds }) => userIds.includes(data.userId));
    if (!person) throw httpError(404, 'That person doesn’t publish for this shop.');
    if (person.isYou) throw httpError(400, 'You can’t remove yourself. Ask another publisher to do it.');
    await record(client, store.id, 'removed', person.userId, person.email, actor);
    return publisherIds(store).filter(id => !person.userIds.includes(id));
}

async function decide(client, store, actor, data) {
    const approved = data.action === 'approve';
    const { rows } = await client.query(
        `UPDATE store_access_requests SET status = $3, decided_by = $4, decided_at = now()
         WHERE store_id = $1 AND user_id = $2 AND status = 'pending' RETURNING user_email`,
        [store.id, data.userId, approved ? 'approved' : 'declined', actor.userId]);
    if (!rows.length) throw httpError(409, 'This request was already answered.');
    const current = publisherIds(store);
    if (!approved || current.includes(data.userId)) return null;
    await record(client, store.id, 'added', data.userId, rows[0].user_email, actor);
    return roomFor([...current, data.userId]);
}

export function createStorePublishersHandler({ getPool = () => getDatabase().pool, isWtf = isWtfPublisher } = {}) {
    return async request => {
        const url = new URL(request.url);
        const canEdit = directoryAccess(url) !== 'read-only';
        try {
            const user = requestUser(request);
            if (!user) return json(401, { error: 'Sign in as a publisher to manage publishers.' });
            if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
            if (request.method === 'POST' && !canEdit) return json(403, { error: 'Change publishers on the live site.' });
            const pool = getPool();
            const email = await publisherEmail(user);
            const actor = { ...user, email, isPlatform: await isWtf({ ...user, email }, pool) };

            if (request.method === 'GET') {
                if (url.searchParams.get('view') === 'requests') {
                    if (!actor.isPlatform) return json(403, { error: 'Only platform publishers can see every request.' });
                    return json(200, { canEdit, requests: canEdit ? await openRequests(pool) : [] });
                }
                return json(200, await describe(pool, await loadStore(url.searchParams.get('storeId'), actor), actor, canEdit));
            }

            const data = await request.json().catch(() => null);
            const change = Object.hasOwn(changes, data?.action ?? '') ? changes[data.action] : null;
            if (!change) return json(400, { error: 'Unknown action.' });
            if (data.action !== 'add' && !isRecordId(data.userId)) return json(400, { error: 'Choose a person.' });
            const store = await withStoreLock(pool, data.storeId, async client => {
                // Read inside the lock, so someone removed a moment ago can't still make changes.
                const current = await loadStore(data.storeId, actor);
                const ids = await change(client, current, actor, data);
                if (ids) await savePublishers(current.id, ids);
                return ids ? { ...current, fields: { ...current.fields, PublishPermission: ids } } : current;
            });
            return json(200, await describe(pool, store, actor, canEdit));
        } catch (error) {
            if (error?.expose) return json(error.status, { error: error.message, ...(error.noAccount ? { noAccount: true } : {}) });
            console.error('[store-publishers]', error);
            return json(500, { error: 'Something went wrong. Please try again.' });
        }
    };
}

const changes = { add, remove, approve: decide, decline: decide };

export default createStorePublishersHandler();
export const config = { path: '/api/store-publishers' };

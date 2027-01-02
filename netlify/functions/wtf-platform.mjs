// /api/wtf-platform — platform-level shop directory actions.
//
//   GET  ?view=directory            Public: non-active shop statuses and items
//                                   that link to an entire store. With a token,
//                                   also reports whether the viewer is a WTF
//                                   publisher.
//   GET  ?view=task-item&taskId=…   Signed in: the catalog item a task became.
//   GET  ?view=publishers           WTF publishers: who is on the publisher list.
//   POST { action: 'add-publisher' | 'remove-publisher', email }
//                                   WTF publishers: change that list. Nobody can
//                                   remove themselves, so it is never empty.
//   POST { action: 'set-store-status', storeId, status }
//                                   WTF publishers: archive / restore / remove /
//                                   activate a shop. Removal is a soft hide;
//                                   Airtable store records are never deleted.
//   POST { action: 'escalate', itemKey, name, description?, sourceStoreId? , authorId? }
//                                   WTF publishers: create an independent store
//                                   from an item. The store starts as a draft and
//                                   the item becomes a link to it.
//
// Writes run only on the live site (and under `netlify dev`) because stores live
// in the shared Airtable base; see ./utils/wtf-directory.mjs.
import { getDatabase } from '@netlify/database';
import {
    STORE_STATUSES, directoryAccess, fetchLiveDirectory, isItemKey, isRecordId,
    isWtfPublisher, normalizeEmail, publisherEmail, readLocalDirectory, requestUser,
} from './utils/wtf-directory.mjs';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

async function airtable(path, init = {}) {
    const { AIRTABLE_PAT, BASE_ID } = process.env;
    if (!AIRTABLE_PAT || !BASE_ID) throw Object.assign(new Error('Store configuration unavailable'), { status: 503 });
    const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${AIRTABLE_PAT}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
        signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Object.assign(new Error(`Airtable request failed (${response.status})`), { status: 502 });
    return response.json();
}

const formulaValue = value => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const cleanText = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

async function setStoreStatus(pool, actor, data) {
    const { storeId, status } = data || {};
    if (!isRecordId(storeId) || !STORE_STATUSES.includes(status)) return json(400, { error: 'Invalid shop status request.' });
    await airtable(`Stores/${storeId}`).catch(() => { throw Object.assign(new Error('Shop not found.'), { status: 404 }); });
    await pool.query(
        `INSERT INTO store_statuses (store_id, status, updated_by, updated_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (store_id) DO UPDATE SET status = EXCLUDED.status, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [storeId, status, actor.userId],
    );
    return json(200, { storeId, status });
}

async function listPublishers(pool, actorEmail) {
    const { rows } = await pool.query('SELECT email, added_by, created_at FROM wtf_publishers ORDER BY created_at, email');
    return rows.map(row => ({ email: row.email, addedBy: row.added_by || null, addedAt: row.created_at, isYou: row.email === actorEmail }));
}

async function addPublisher(pool, actor, data) {
    const email = normalizeEmail(data?.email);
    if (email.length > 254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email)) return json(400, { error: 'Enter a valid email address.' });
    const actorEmail = await publisherEmail(actor);
    const { rows } = await pool.query(
        'INSERT INTO wtf_publishers (email, added_by) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING email',
        [email, actorEmail],
    );
    if (!rows.length) return json(409, { error: `${email} is already a platform publisher.` });
    return json(201, { publishers: await listPublishers(pool, actorEmail) });
}

async function removePublisher(pool, actor, data) {
    const email = normalizeEmail(data?.email);
    const actorEmail = await publisherEmail(actor);
    if (!email) return json(400, { error: 'Choose a publisher to remove.' });
    if (email === actorEmail) return json(400, { error: 'You can’t remove yourself. Ask another publisher to do it.' });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Lock the list and re-check the actor, so two publishers removing each
        // other at the same moment can't leave it empty.
        const { rows } = await client.query('SELECT email FROM wtf_publishers ORDER BY email FOR UPDATE');
        const emails = rows.map(row => row.email);
        if (!emails.includes(actorEmail)) throw Object.assign(new Error('Only WTF publishers can manage shops.'), { status: 403 });
        if (!emails.includes(email)) throw Object.assign(new Error(`${email} is not a platform publisher.`), { status: 404 });
        await client.query('DELETE FROM wtf_publishers WHERE email = $1', [email]);
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    return json(200, { publishers: await listPublishers(pool, actorEmail) });
}

async function escalate(pool, actor, data) {
    const itemKey = data?.itemKey;
    const name = cleanText(data?.name, 120);
    const description = cleanText(data?.description, 5000);
    const sourceStoreId = isRecordId(data?.sourceStoreId) ? data.sourceStoreId : null;
    if (!isItemKey(itemKey) || !name) return json(400, { error: 'Choose an item with a name to escalate.' });

    const existing = await pool.query('SELECT store_id FROM store_item_links WHERE item_key = $1', [itemKey]);
    if (existing.rows.length) return json(409, { error: 'This item already links to its own store.', storeId: existing.rows[0].store_id });

    const params = new URLSearchParams({ maxRecords: '1', filterByFormula: `LOWER({Name})='${formulaValue(name.toLowerCase())}'` });
    params.append('fields[]', 'Name');
    const duplicate = await airtable(`Stores?${params}`);
    if (duplicate.records?.length) return json(409, { error: `A shop named “${name}” already exists. Rename the item first.` });

    // The escalating publisher, plus the item's author when known, can publish
    // for the new store.
    const publishers = [...new Set([actor.userId, isRecordId(data?.authorId) ? data.authorId : null].filter(Boolean))];
    const created = await airtable('Stores', {
        method: 'POST',
        body: JSON.stringify({ typecast: true, fields: { Name: name, ...(description ? { Description: description } : {}), PublishPermission: publishers } }),
    });
    const storeId = created?.id;
    if (!isRecordId(storeId)) throw Object.assign(new Error('The shop could not be created.'), { status: 502 });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            `INSERT INTO store_statuses (store_id, status, updated_by) VALUES ($1, 'draft', $2)
             ON CONFLICT (store_id) DO UPDATE SET status = 'draft', updated_by = EXCLUDED.updated_by, updated_at = now()`,
            [storeId, actor.userId],
        );
        await client.query(
            'INSERT INTO store_item_links (item_key, store_id, source_store_id, created_by) VALUES ($1, $2, $3, $4)',
            [itemKey, storeId, sourceStoreId, actor.userId],
        );
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        // Don't leave an orphan shop behind that the directory knows nothing about.
        await airtable(`Stores/${storeId}`, { method: 'DELETE' }).catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    return json(201, { storeId, name, status: 'draft', publishers });
}

export function createWtfPlatformHandler({ getPool = () => getDatabase().pool, liveDirectory = fetchLiveDirectory } = {}) {
    return async request => {
        const url = new URL(request.url);
        const access = directoryAccess(url);
        try {
            if (request.method === 'GET') {
                const view = url.searchParams.get('view');
                if (view === 'directory') {
                    const user = requestUser(request);
                    const [directory, publisher] = await Promise.all([
                        access === 'read-only' ? liveDirectory().catch(() => ({ statuses: {}, links: [] })) : readLocalDirectory(getPool()),
                        user ? isWtfPublisher(user, getPool()).catch(() => false) : false,
                    ]);
                    return json(200, { ...directory, isWtfPublisher: publisher, canEdit: access !== 'read-only' });
                }
                if (view === 'publishers') {
                    const user = requestUser(request);
                    if (!user) return json(401, { error: 'Sign in to manage platform publishers.' });
                    const pool = getPool();
                    if (!await isWtfPublisher(user, pool)) return json(403, { error: 'Only WTF publishers can see this list.' });
                    return json(200, { publishers: await listPublishers(pool, await publisherEmail(user)) });
                }
                if (view === 'task-item') {
                    const taskId = url.searchParams.get('taskId');
                    if (!isRecordId(taskId)) return json(400, { error: 'Invalid task.' });
                    if (!requestUser(request)) return json(401, { error: 'Sign in to see this task’s catalog item.' });
                    const { rows } = await getPool().query(
                        `SELECT id, name, catalog_status, store_id FROM public_items
                         WHERE origin_item_id = $1 AND hidden = false AND catalog_status <> 'private' ORDER BY id DESC LIMIT 1`,
                        [`task-${taskId}`],
                    );
                    const row = rows[0];
                    return json(200, { item: row ? { publicItemId: row.id, name: row.name, catalogStatus: row.catalog_status, storeId: row.store_id } : null });
                }
                return json(400, { error: 'Unknown view.' });
            }
            if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });

            const actor = requestUser(request);
            if (!actor) return json(401, { error: 'Sign in to manage shops.' });
            if (access === 'read-only') return json(403, { error: 'Make shop directory changes on the live site.' });
            const pool = getPool();
            if (!await isWtfPublisher(actor, pool)) return json(403, { error: 'Only WTF publishers can manage shops.' });

            const data = await request.json().catch(() => null);
            if (data?.action === 'set-store-status') return await setStoreStatus(pool, actor, data);
            if (data?.action === 'escalate') return await escalate(pool, actor, data);
            if (data?.action === 'add-publisher') return await addPublisher(pool, actor, data);
            if (data?.action === 'remove-publisher') return await removePublisher(pool, actor, data);
            return json(400, { error: 'Unknown action.' });
        } catch (error) {
            const status = error?.status && error.status >= 400 && error.status < 600 ? error.status : 500;
            if (status === 500) console.error('[wtf-platform]', error);
            return json(status, { error: status === 500 ? 'Something went wrong. Please try again.' : error.message });
        }
    };
}

export default createWtfPlatformHandler();
export const config = { path: '/api/wtf-platform' };

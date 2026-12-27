// Platform ("WTF") shop directory: WTF publishers, shop status overlay, and
// items that link to an entire store.
//
// Stores themselves live in Airtable, which every release of the site shares.
// Their directory status lives in the live site's database. To keep every
// release consistent with Airtable, only the live site (and `netlify dev`) reads
// and writes the directory directly; other releases and previews read the live
// site's public directory feed and never write.
import { getDatabase } from '@netlify/database';
import jwt from 'jsonwebtoken';
import { LIVE_CATALOG_ORIGIN } from '../../../utils/catalogOrigin.mjs';
import { catalogAccess } from './published-catalog.mjs';

export const STORE_STATUSES = ['active', 'draft', 'archived', 'removed'];
export const isRecordId = value => typeof value === 'string' && /^rec[A-Za-z0-9]{14}$/.test(value);
export const isItemKey = value => typeof value === 'string' && (isRecordId(value) || /^public-[1-9]\d{0,9}$/.test(value));
export const normalizeEmail = value => String(value || '').trim().toLowerCase();

export function directoryAccess(url) {
    return catalogAccess(url, process.env.NETLIFY_DEV);
}

// The signed-in app user from the app's Bearer JWT, or null.
export function requestUser(request) {
    const header = request.headers.get('authorization') || '';
    if (!header.startsWith('Bearer ') || !process.env.JWT_SECRET) return null;
    try {
        const user = jwt.verify(header.slice(7), process.env.JWT_SECRET);
        if (!isRecordId(user?.userId)) return null;
        return { userId: user.userId, email: normalizeEmail(user.email), name: user.name || null };
    } catch {
        return null;
    }
}

async function airtableUserEmail(userId) {
    const { AIRTABLE_PAT, BASE_ID } = process.env;
    if (!AIRTABLE_PAT || !BASE_ID) return '';
    const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/Users/${userId}`, {
        headers: { Authorization: `Bearer ${AIRTABLE_PAT}` },
        signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return '';
    return normalizeEmail((await response.json())?.fields?.Email);
}

// The email a signed-in user is matched against the WTF publisher list by.
export async function publisherEmail(user) {
    if (!user) return '';
    return user.email || await airtableUserEmail(user.userId).catch(() => '');
}

// True when the signed-in user's email is on the WTF publisher list.
export async function isWtfPublisher(user, pool = getDatabase().pool) {
    const email = await publisherEmail(user);
    if (!email) return false;
    const { rows } = await pool.query('SELECT 1 FROM wtf_publishers WHERE email = $1', [email]);
    return rows.length > 0;
}

export async function readLocalDirectory(pool = getDatabase().pool) {
    const [statuses, links] = await Promise.all([
        pool.query("SELECT store_id, status FROM store_statuses WHERE status <> 'active'"),
        pool.query('SELECT item_key, store_id FROM store_item_links ORDER BY created_at'),
    ]);
    return {
        statuses: Object.fromEntries(statuses.rows.map(row => [row.store_id, row.status])),
        links: links.rows.map(row => ({ itemKey: row.item_key, storeId: row.store_id })),
    };
}

export function sanitizeDirectory(payload) {
    const statuses = {};
    for (const [storeId, status] of Object.entries(payload?.statuses || {})) {
        if (isRecordId(storeId) && STORE_STATUSES.includes(status)) statuses[storeId] = status;
    }
    const links = (Array.isArray(payload?.links) ? payload.links : [])
        .filter(link => isItemKey(link?.itemKey) && isRecordId(link?.storeId))
        .map(({ itemKey, storeId }) => ({ itemKey, storeId }));
    return { statuses, links };
}

export async function fetchLiveDirectory(fetcher = fetch) {
    const url = new URL('/api/wtf-platform', LIVE_CATALOG_ORIGIN);
    url.searchParams.set('view', 'directory');
    const response = await fetcher(url, {
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`Live directory returned ${response.status}`);
    return sanitizeDirectory(await response.json());
}

// The directory for this release. Never throws: an unavailable directory reads
// as "every shop is active, no store links", which is how the site behaved
// before the directory existed.
export async function readDirectory(url) {
    try {
        return directoryAccess(url) === 'read-only' ? await fetchLiveDirectory() : await readLocalDirectory();
    } catch {
        return { statuses: {}, links: [] };
    }
}

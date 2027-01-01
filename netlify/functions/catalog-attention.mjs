// /api/catalog-attention: what a store's publishers may want to fix in its catalog.
//
//   GET  ?storeId                             { items: [{ key, name, type, planId, problems, fine }], finished, unchecked, canEdit }
//   POST { storeId, itemId, problem, fine }   Mark one problem of an item as fine as it is, or take that back.
//
// Only what shoppers can see is checked. Finished events are listed apart: stores leave them out
// on their own (utils/eventEnd.mjs). A mark applies in every shop that offers the item. Marks are
// kept in Netlify Blobs, which every release and preview reads, so they are saved only from the
// live site (or `netlify dev`).
import { getDatabase } from '@netlify/database';
import { getStore } from 'netlify-blobs-conditional';
import { applyVersionData } from '../../utils/catalogVersionData.mjs';
import { EVENT_END_FIELDS, hasEnded, isFinishedEvent } from '../../utils/eventEnd.mjs';
import { buildStoreStatuses, readStatusConfig, statusCountsAsAvailable } from '../../utils/storeStatuses.mjs';
import { readPhotoChoices } from './item-photos.mjs';
import { loadStoreForPublisher } from './store-settings.mjs';
import { inStore, liveRows, readItems, storeRows } from './utils/organize-items-handler.mjs';
import { catalogAccess, fetchPublishedCatalog } from './utils/published-catalog.mjs';
import { isItemKey, isRecordId, readDirectory, requestUser } from './utils/wtf-directory.mjs';

const KEY = 'fine';
const ATTEMPTS = 5;
const PHOTOS_AT_ONCE = 12;
const FIELDS = ['Name', 'Stores', 'Status', 'Price', 'Options', 'Media Tags', 'Curated Images', 'LinkedSession', ...EVENT_END_FIELDS];
// Menus of other items, internal projects and fundraisers are not things to book.
const NOT_OFFERINGS = ['Grouping', 'Project', 'Donation'];
export const PROBLEMS = ['price', 'photo', 'date', 'past'];

const openStore = () => getStore({ name: 'catalog-attention', consistency: 'strong' });
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const filled = value => (Array.isArray(value) ? value.length > 0 : value != null && String(value).trim() !== '');

/** A price of its own, "0" and "Free" included, or one on any of its options. */
export const hasPrice = fields => filled(fields.Price) || /\bprice\s*:\s*[-+]?\s*\$?\s*\d/i.test(fields.Options || '');

/** What to look at on an item, apart from its photo. */
export function problemsOf({ fields, opensStore }, now) {
    const isEvent = fields['Item Type'] === 'Event';
    return [
        // An event is free unless its plan sells tickets, and an item that opens another shop shows that shop's prices.
        !isEvent && !opensStore && !hasPrice(fields) && 'price',
        isEvent && !filled(fields.Date) && 'date',
        !isEvent && hasEnded(fields, now) && 'past',
    ].filter(Boolean);
}

/** The items a store shows, as shoppers see them: with the edits of their current version. */
async function listedItems(store, rows, links, readRecords) {
    let details = store.fields['Store Details json'];
    try { details = typeof details === 'string' ? JSON.parse(details) : details; } catch { details = null; }
    const statuses = buildStoreStatuses({ configured: readStatusConfig(details || {}) });
    const opensStore = new Set(links.map(link => link.itemKey));
    const withEdits = (key, saved, row) => {
        const fields = { ...saved };
        if (row?.version_name) fields.Name = row.version_name;
        if (filled(row?.version_price)) fields.Price = row.version_price;
        const image = row?.version_image || row?.image_url;
        if (image) fields.imageUrl = image;
        applyVersionData(fields, row?.version_data);
        return { key, fields, name: String(fields.Name || 'Untitled').trim(), opensStore: opensStore.has(key) };
    };
    const versions = new Map(rows.filter(row => row.catalog_item_id).map(row => [row.catalog_item_id, row]));
    const records = (await readRecords()).filter(record => inStore(record, store.id));
    return [
        ...records.map(record => withEdits(record.id, record.fields, versions.get(record.id))),
        ...rows.filter(row => !row.catalog_item_id).map(row => withEdits(`public-${row.id}`,
            { Name: row.name, Price: row.price, 'Item Type': 'Bookable Item', ...row.data?.fields, Status: 'Available' }, row)),
    ].filter(({ fields }) => statusCountsAsAvailable(fields.Status, statuses) && !NOT_OFFERINGS.includes(fields['Item Type']))
        .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/**
 * Whether the media library has a photo with the item's tag. Asks for the address shoppers'
 * browsers use (fetchImagesByTags in api.js), so most answers come from the CDN's copy.
 */
async function findTagged(tags, origin) {
    const expression = (Array.isArray(tags) ? tags : [tags]).map(tag => `tags:"${String(tag).trim()}"`).join(' AND ');
    const response = await fetch(`${origin}/.netlify/functions/cloudinary?expression=${encodeURIComponent(expression)}`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`Photo lookup failed (${response.status})`);
    return (await response.json()).resources?.length > 0;
}

/** Adds "photo" to items without one. Resolves to how many couldn't be checked. */
async function checkPhotos(items, choices, look) {
    const toLook = [];
    for (const item of items) {
        const { imageUrl, _customImages, 'Curated Images': attached, 'Media Tags': tags } = item.fields;
        if (choices[item.key] || [imageUrl, _customImages, attached].some(filled)) continue;
        if (filled(tags)) toLook.push(item); else item.problems.push('photo');
    }
    let unchecked = 0;
    for (let at = 0; at < toLook.length; at += PHOTOS_AT_ONCE) {
        await Promise.all(toLook.slice(at, at + PHOTOS_AT_ONCE).map(async item => {
            try { if (!await look(item.fields['Media Tags'])) item.problems.push('photo'); } catch { unchecked += 1; }
        }));
    }
    return unchecked;
}

export function createCatalogAttentionHandler({ marks = openStore, authenticate = requestUser, loadStore = loadStoreForPublisher,
    access = url => catalogAccess(url, process.env.NETLIFY_DEV), rowsFor = (storeId, live) => (live ? storeRows(getDatabase().pool, storeId) : liveRows(storeId, fetchPublishedCatalog)),
    readRecords = () => readItems(new URLSearchParams({ pageSize: '100' }), FIELDS), directory = readDirectory, readChoices = readPhotoChoices, look = findTagged, now = () => new Date() } = {}) {

    async function list(url, user) {
        const canEdit = access(url) !== 'read-only';
        const store = await loadStore(url.searchParams.get('storeId'), user);
        const [rows, { links }, choices, fine] = await Promise.all([
            rowsFor(store.id, canEdit), directory(url), readChoices().catch(() => ({})), marks().get(KEY, { type: 'json' }),
        ]);
        const items = await listedItems(store, rows, links, readRecords);
        const shown = ({ key, name, fields, problems = [] }) => ({ key, name, type: fields['Item Type'] || '', date: fields.Date || '',
            planId: fields['Item Type'] === 'Event' ? fields.LinkedSession?.[0] || null : null,
            problems, fine: problems.filter(problem => fine?.[key]?.[problem]) });
        const current = items.filter(item => !isFinishedEvent(item, now())).map(item => ({ ...item, problems: problemsOf(item, now()) }));
        const unchecked = await checkPhotos(current, choices, tags => look(tags, url.origin));
        return json(200, { items: current.filter(item => item.problems.length).map(shown), finished: items.filter(item => isFinishedEvent(item, now())).map(shown), checked: current.length, unchecked, canEdit });
    }

    async function mark(request, url, user) {
        if (access(url) === 'read-only') fail(403, 'Items can only be marked on the live site.');
        const { storeId, itemId, problem, fine } = await request.json().catch(() => null) || {};
        if (!isRecordId(storeId) || !isItemKey(itemId) || !PROBLEMS.includes(problem) || typeof fine !== 'boolean') fail(400, 'Choose an item from the list.');
        const store = await loadStore(storeId, user);
        const offered = itemId.startsWith('public-')
            ? (await rowsFor(store.id, true)).some(row => !row.catalog_item_id && `public-${row.id}` === itemId)
            : (await readRecords()).some(record => record.id === itemId && inStore(record, store.id));
        if (!offered) fail(403, 'This store doesn’t offer that item.');
        for (let turn = 0; turn < ATTEMPTS; turn += 1) {
            const found = await marks().getWithMetadata(KEY, { type: 'json' });
            const all = { ...found?.data };
            const own = { ...all[itemId] };
            if (fine) own[problem] = { at: now().toISOString(), by: user.userId }; else delete own[problem];
            if (Object.keys(own).length) all[itemId] = own; else delete all[itemId];
            const { modified } = await marks().setJSON(KEY, all, found ? { onlyIfMatch: found.etag } : { onlyIfNew: true });
            if (modified) return json(200, { fine });
        }
        return fail(503, 'Someone else is marking items. Try again.');
    }

    return async function catalogAttention(request) {
        const url = new URL(request.url);
        try {
            if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
            const user = authenticate(request);
            if (!user) return json(401, { error: 'Sign in as a publisher of this store to see what needs attention.' });
            return request.method === 'GET' ? await list(url, user) : await mark(request, url, user);
        } catch (error) {
            if (error?.status) return json(error.status, { error: error.message });
            console.error('[catalog-attention]', { name: error?.name, message: error?.message });
            return json(503, { error: 'The catalog could not be checked. Try again shortly.' });
        }
    };
}

export default createCatalogAttentionHandler();
export const config = { path: '/api/catalog-attention' };

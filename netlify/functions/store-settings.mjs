// /api/store-settings — store details a store's publishers edit from the store
// dashboard, instead of editing the Airtable Stores record by hand.
//
//   GET   ?storeId=rec…                Publishers: current editable values, the
//                                      store's category choices, recent changes.
//   PATCH { storeId, changes, baseline } Publishers: save changed settings.
//                                      `baseline` holds the values the form
//                                      loaded; a setting changed by someone else
//                                      since then is reported as a conflict
//                                      instead of being overwritten.
//   POST  { action: 'upload-logo', storeId, imageData }
//                                      Publishers: upload a logo to Cloudinary
//                                      under a new tag and point LogoTag at it.
//
// Access: the signed-in app user (Bearer JWT) must be listed in the store's
// Airtable PublishPermission. Access and dashboard-link columns are not editable
// here (see utils/storeSettingsFields.mjs).
//
// Stores live in Airtable, which every release of the site shares, while the
// change history lives in each release's own database. Like the shop directory,
// saves therefore run only on the live site (and under `netlify dev`); other
// releases and previews show the settings read-only.
import crypto from 'node:crypto';
import { getDatabase } from '@netlify/database';
import { requestUser, isRecordId } from './utils/wtf-directory.mjs';
import { catalogAccess } from './utils/published-catalog.mjs';
import {
    FIELD_BY_KEY, buildPatch, readValue, sameValue, validateValue, valuesFromFields,
} from '../../utils/storeSettingsFields.mjs';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const MAX_IMAGE_CHARS = 5_500_000;

export async function airtable(path, init = {}) {
    const { AIRTABLE_PAT, BASE_ID } = process.env;
    if (!AIRTABLE_PAT || !BASE_ID) throw httpError(503, 'Store configuration is unavailable.');
    const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${AIRTABLE_PAT}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
        signal: AbortSignal.timeout(10000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw httpError(response.status === 404 ? 404 : 502, response.status === 404 ? 'Store not found.' : 'Could not reach the store records. Try again shortly.', { airtable: data?.error });
    return data;
}

export async function loadStoreForPublisher(storeId, user) {
    if (!isRecordId(storeId)) throw httpError(400, 'Invalid store.');
    const store = await airtable(`Stores/${storeId}`);
    const publishers = Array.isArray(store?.fields?.PublishPermission) ? store.fields.PublishPermission : [];
    if (!publishers.includes(user.userId)) throw httpError(403, 'Only this store’s publishers can edit its details.');
    return store;
}

const listOf = value => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [])
    .filter(v => typeof v === 'string').map(v => v.trim()).filter(Boolean);

// The store's category records (Item Type "Grouping"), offered in the Pillars and
// Categories pickers. Records the older linked Pillars / Categories columns point
// at are always included, so their names can be shown.
async function loadGroupings(fields) {
    const selected = ['Pillars', 'Categories'].flatMap(column => listOf(fields[column]));
    const ids = [...new Set([...(Array.isArray(fields.Items) ? fields.Items : []), ...selected])].filter(isRecordId);
    const found = [];
    for (let i = 0; i < ids.length; i += 50) {
        const params = new URLSearchParams({ filterByFormula: `OR(${ids.slice(i, i + 50).map(id => `RECORD_ID()='${id}'`).join(',')})` });
        params.append('fields[]', 'Name');
        params.append('fields[]', 'Item Type');
        let offset;
        do {
            if (offset) params.set('offset', offset);
            const page = await airtable(`tblUA4uuS8IYlhKpD?${params}`);
            found.push(...(page?.records || []));
            offset = page?.offset;
        } while (offset);
    }
    const selectedSet = new Set(selected);
    return found
        .filter(record => record.fields?.['Item Type'] === 'Grouping' || selectedSet.has(record.id))
        .map(record => ({ id: record.id, name: String(record.fields?.Name || 'Untitled').trim() }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

// Names for linked category records, used to show the older linked Pillars /
// Categories columns as names. Loaded only when a store still has linked values.
async function settingsContext(fields, groupings = null) {
    const needsNames = ['Pillars', 'Categories'].some(column => listOf(fields[column]).some(isRecordId));
    if (!needsNames && !groupings) return {};
    const list = groupings || await loadGroupings(fields).catch(error => { console.error('[store-settings] groupings', error); return []; });
    return { groupingNames: new Map(list.map(g => [g.id, g.name])) };
}

const uniqueNames = names => [...new Map(names.map(name => [name.toLowerCase(), name])).values()]
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

// What this store's catalog items use: statuses (for the availability status
// list) and categories and tags (for the Pillars and Categories pickers).
// Best-effort: a failure leaves those lists with what the store has saved.
async function loadStoreItemFacts(storeId) {
    const params = new URLSearchParams({ pageSize: '100' });
    for (const field of ['Status', 'Stores', 'Categories', 'Subcategories']) params.append('fields[]', field);
    const statuses = new Set();
    const categories = [];
    const tags = [];
    let offset;
    let pages = 0;
    do {
        if (offset) params.set('offset', offset);
        const page = await airtable(`tblUA4uuS8IYlhKpD?${params}`);
        for (const record of page?.records || []) {
            const stores = Array.isArray(record.fields?.Stores) ? record.fields.Stores : [];
            if (!stores.includes(storeId)) continue;
            const status = record.fields?.Status;
            if (typeof status === 'string' && status.trim()) statuses.add(status.trim());
            categories.push(...listOf(record.fields?.Categories).filter(v => !isRecordId(v)));
            tags.push(...listOf(record.fields?.Subcategories).filter(v => !isRecordId(v)));
        }
        offset = page?.offset;
    } while (offset && ++pages < 30);
    return { statuses: [...statuses], categories: uniqueNames(categories), tags: uniqueNames(tags) };
}

// Categories and tags given to the store's items through Edit Item. Those edits
// are saved in this site's database rather than Airtable: on community / AI /
// manual items made public, and on approved versions of catalog items.
async function loadEditedTaxonomy(pool, storeId) {
    const { rows } = await pool.query(
        `SELECT p.data AS data, NULL::jsonb AS version_data FROM public_items p
           WHERE p.store_id = $1 AND p.hidden = false AND p.catalog_status NOT IN ('rejected', 'private')
         UNION ALL
         SELECT NULL::jsonb, v.data FROM item_variations v JOIN public_items p ON p.id = v.public_item_id
           WHERE p.store_id = $1 AND v.hidden = false AND v.status = 'approved'`,
        [storeId],
    );
    const categories = [];
    const tags = [];
    for (const row of rows) {
        const fields = row.data?.fields;
        if (fields && typeof fields === 'object') {
            categories.push(...listOf(fields.Categories));
            tags.push(...listOf(fields.Subcategories));
        }
        const manual = row.data?._categorization;
        if (manual && typeof manual === 'object') {
            categories.push(...listOf(manual.baseCategories));
            tags.push(...listOf(manual.tags));
        }
        const version = row.version_data;
        if (version && typeof version === 'object') {
            categories.push(...listOf(version.categories));
            tags.push(...listOf(version.tags));
        }
    }
    const clean = names => names.filter(v => !isRecordId(v) && v.length <= 60);
    return { categories: clean(categories), tags: clean(tags) };
}

async function readHistory(pool, storeId) {
    const { rows } = await pool.query(
        `SELECT id, field_key, previous_value, new_value, changed_by_name, created_at
         FROM store_detail_changes WHERE store_id = $1 ORDER BY created_at DESC, id DESC LIMIT 50`,
        [storeId],
    );
    return rows.map(row => ({
        id: row.id, key: row.field_key, label: FIELD_BY_KEY.get(row.field_key)?.label || row.field_key,
        previous: row.previous_value, value: row.new_value, by: row.changed_by_name || 'A publisher', at: row.created_at,
    }));
}

async function recordHistory(pool, storeId, user, entries) {
    if (!entries.length) return;
    const params = [];
    const tuples = entries.map(({ key, previous, value }, i) => {
        params.push(storeId, key, JSON.stringify(previous ?? null), JSON.stringify(value ?? null), user.userId, user.name);
        const n = i * 6;
        return `($${n + 1}, $${n + 2}, $${n + 3}::jsonb, $${n + 4}::jsonb, $${n + 5}, $${n + 6})`;
    });
    await pool.query(
        `INSERT INTO store_detail_changes (store_id, field_key, previous_value, new_value, changed_by, changed_by_name) VALUES ${tuples.join(', ')}`,
        params,
    );
}

// Airtable rejects a whole update when one column doesn't exist on the table
// (some optional columns, e.g. ContactEmail, were never added to every base).
// Retry without those columns and report them, so the rest still saves.
async function patchStore(storeId, patch) {
    const fields = { ...patch };
    const missing = [];
    for (let attempt = 0; attempt < 6; attempt++) {
        if (!Object.keys(fields).length) return { record: null, missing };
        try {
            const record = await airtable(`Stores/${storeId}`, { method: 'PATCH', body: JSON.stringify({ typecast: true, fields }) });
            return { record, missing };
        } catch (error) {
            const column = error.airtable?.type === 'UNKNOWN_FIELD_NAME' && /"([^"]+)"/.exec(error.airtable.message || '')?.[1];
            if (!column || !Object.hasOwn(fields, column)) throw error;
            delete fields[column];
            missing.push(column);
        }
    }
    throw httpError(502, 'Could not save the store details.');
}

async function assertUniqueName(storeId, name) {
    const params = new URLSearchParams({ maxRecords: '2', filterByFormula: `LOWER(TRIM({Name}))='${name.toLowerCase().replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'` });
    params.append('fields[]', 'Name');
    const page = await airtable(`Stores?${params}`);
    if ((page?.records || []).some(record => record.id !== storeId)) throw httpError(409, `Another shop is already named “${name}”.`);
}

// Saves validated changes ({ key: value }) and records their history.
async function saveChanges(pool, store, user, changes, context = {}) {
    const keys = Object.keys(changes);
    const patch = buildPatch(changes, store.fields);
    const { record, missing } = await patchStore(store.id, patch);
    const updatedFields = { ...store.fields, ...(record?.fields || {}) };
    // Airtable omits emptied columns from the response.
    for (const column of Object.keys(patch)) if (!missing.includes(column) && !Object.hasOwn(record?.fields || {}, column)) delete updatedFields[column];
    const skipped = keys.filter(key => missing.includes(FIELD_BY_KEY.get(key).field));
    const saved = keys.filter(key => !skipped.includes(key));
    const history = saved
        .map(key => ({ key, previous: readValue(FIELD_BY_KEY.get(key), store.fields, context), value: readValue(FIELD_BY_KEY.get(key), updatedFields, context) }))
        .filter(entry => !sameValue(entry.previous, entry.value));
    let historySaved = true;
    try {
        await recordHistory(pool, store.id, user, history);
    } catch (error) {
        historySaved = false;
        console.error('[store-settings] Saved to Airtable but could not record history', error);
    }
    return {
        values: valuesFromFields(updatedFields, context),
        name: updatedFields.Name || '',
        saved,
        skipped: skipped.map(key => ({ key, label: FIELD_BY_KEY.get(key).label, column: FIELD_BY_KEY.get(key).field })),
        historySaved,
    };
}

async function updateSettings(pool, user, body) {
    const { storeId, changes, baseline } = body || {};
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw httpError(400, 'Nothing to save.');
    const store = await loadStoreForPublisher(storeId, user);
    const context = await settingsContext(store.fields);
    const current = valuesFromFields(store.fields, context);

    const valid = {};
    const errors = {};
    for (const [key, input] of Object.entries(changes)) {
        const entry = FIELD_BY_KEY.get(key);
        if (!entry) { errors[key] = 'This setting can’t be edited here.'; continue; }
        const result = validateValue(entry, input);
        if (result.error) errors[key] = result.error;
        else if (!sameValue(result.value, current[key])) valid[key] = result.value;
    }
    if (Object.keys(errors).length) return json(400, { error: 'Some settings need attention.', errors });

    // Optimistic concurrency: don't overwrite a setting someone else changed
    // (in another tab, or directly in Airtable) since this form loaded.
    const conflicts = baseline && typeof baseline === 'object'
        ? Object.keys(valid).filter(key => Object.hasOwn(baseline, key) && !sameValue(baseline[key], current[key]))
        : [];
    if (conflicts.length) {
        return json(409, {
            error: 'Someone else changed these settings since you opened the dashboard. Review the latest values and save again.',
            conflicts: conflicts.map(key => ({ key, label: FIELD_BY_KEY.get(key).label })),
            values: current,
        });
    }
    if (!Object.keys(valid).length) return json(200, { values: current, name: store.fields.Name || '', saved: [], skipped: [], historySaved: true });
    if (Object.hasOwn(valid, 'Name')) await assertUniqueName(store.id, valid.Name);
    const result = await saveChanges(pool, store, user, valid, context);
    return json(200, { ...result, history: await readHistory(pool, store.id).catch(() => null) });
}

async function uploadToCloudinary(imageData, storeId) {
    const { CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET, CLOUDINARY_CLOUD_NAME } = process.env;
    if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) throw httpError(503, 'Image uploads are not configured.');
    const stamp = Date.now();
    const tag = `store-logo-${storeId}-${stamp}`;
    const params = {
        display_name: tag,
        folder: 'store-logos',
        public_id: tag,
        tags: `${tag},store-logo`,
        timestamp: Math.floor(stamp / 1000),
    };
    const signature = crypto.createHash('sha1')
        .update(Object.keys(params).sort().map(key => `${key}=${params[key]}`).join('&') + CLOUDINARY_API_SECRET)
        .digest('hex');
    const form = new FormData();
    form.append('file', imageData);
    form.append('api_key', CLOUDINARY_API_KEY);
    form.append('signature', signature);
    for (const [key, value] of Object.entries(params)) form.append(key, String(value));
    const response = await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`, { method: 'POST', body: form, signal: AbortSignal.timeout(30000) });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.secure_url) {
        console.error('[store-settings] Cloudinary upload failed', response.status, data?.error?.message);
        throw httpError(502, 'The logo could not be uploaded. Try a different image.');
    }
    return { tag, url: data.secure_url };
}

async function uploadLogo(pool, user, body) {
    const { storeId, imageData } = body || {};
    if (typeof imageData !== 'string' || !/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(imageData)) throw httpError(400, 'Choose a PNG, JPEG, WebP or GIF image.');
    if (imageData.length > MAX_IMAGE_CHARS) throw httpError(413, 'That image is too large. Choose one under 4 MB.');
    const store = await loadStoreForPublisher(storeId, user);
    const { tag, url } = await uploadToCloudinary(imageData, store.id);
    const result = await saveChanges(pool, store, user, { LogoTag: tag }, await settingsContext(store.fields));
    if (result.skipped.length) throw httpError(409, 'The logo was uploaded, but this store has no LogoTag column in Airtable to point at it.');
    return json(200, { ...result, logoUrl: url, history: await readHistory(pool, store.id).catch(() => null) });
}

export function createStoreSettingsHandler({ getPool = () => getDatabase().pool } = {}) {
    return async request => {
        const url = new URL(request.url);
        const canEdit = catalogAccess(url, process.env.NETLIFY_DEV) !== 'read-only';
        try {
            const user = requestUser(request);
            if (!user) return json(401, { error: 'Sign in as a store publisher to edit store details.' });

            if (request.method === 'GET') {
                const store = await loadStoreForPublisher(url.searchParams.get('storeId'), user);
                const [groupings, history, itemFacts, edited] = await Promise.all([
                    loadGroupings(store.fields).catch(error => { console.error('[store-settings] groupings', error); return []; }),
                    canEdit ? readHistory(getPool(), store.id).catch(error => { console.error('[store-settings] history', error); return null; }) : null,
                    loadStoreItemFacts(store.id).catch(error => { console.error('[store-settings] item facts', error); return { statuses: [], categories: [], tags: [] }; }),
                    canEdit ? loadEditedTaxonomy(getPool(), store.id).catch(error => { console.error('[store-settings] edited taxonomy', error); return null; }) : null,
                ]);
                const context = await settingsContext(store.fields, groupings);
                return json(200, {
                    storeId: store.id, name: store.fields.Name || '', values: valuesFromFields(store.fields, context), groupings, history, canEdit,
                    usedStatuses: itemFacts.statuses,
                    usedCategories: uniqueNames([...itemFacts.categories, ...(edited?.categories || [])]),
                    usedTags: uniqueNames([...itemFacts.tags, ...(edited?.tags || [])]),
                });
            }

            if (!['PATCH', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
            if (!canEdit) return json(403, { error: 'Store details can only be changed on the live site.' });
            const body = await request.json().catch(() => null);
            if (request.method === 'PATCH') return await updateSettings(getPool(), user, body);
            if (body?.action === 'upload-logo') return await uploadLogo(getPool(), user, body);
            return json(400, { error: 'Unknown action.' });
        } catch (error) {
            const status = error?.status >= 400 && error.status < 600 ? error.status : 500;
            if (status >= 500) console.error('[store-settings]', error);
            return json(status, { error: status === 500 ? 'Something went wrong. Please try again.' : error.message });
        }
    };
}

export default createStoreSettingsHandler();
export const config = { path: '/api/store-settings' };

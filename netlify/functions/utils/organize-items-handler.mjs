// /api/organize-items: a store's publishers add and remove categories and tags on
// many catalog items at once, from the dashboard's "Organize items" panel.
//
//   GET  ?storeId=rec…   Publishers: the store's items with the categories and tags
//                        shoppers see, and what the category tree is built from.
//   POST { storeId, items: [key], add: { categories, tags }, remove: { categories, tags } }
//                        Publishers: change those items. Adding and removing apply to
//                        what each item has at that moment, so edits made elsewhere
//                        since the list was loaded are kept.
//   POST { storeId, undo: [{ publicItemId, variationId, previousVariationId }] }
//                        Publishers: go back to the version before such a change,
//                        unless the item has been changed again since.
//
// An item key is an Airtable record id, or `public-<id>` for an item published from
// the community layer. Changes save the way Edit Item saves them: as a new approved
// version that becomes the item's current one. Airtable records are not modified.
//
// Like other catalog changes, writes run only on the live site (and `netlify dev`).
import { requestUser, isItemKey } from './wtf-directory.mjs';
import { catalogAccess, fetchPublishedCatalog } from './published-catalog.mjs';
import { airtable, loadStoreForPublisher } from '../store-settings.mjs';
import { sanitizeVersionData } from '../../../utils/catalogVersionData.mjs';
import { cleanLabel } from '../../../utils/storeSettingsFields.mjs';
import { getSavedNesting, taxonomyKey } from '../../../utils/storeTaxonomy.mjs';

const ITEMS_TABLE = 'tblUA4uuS8IYlhKpD';
const ITEM_FIELDS = ['Name', 'Stores', 'Item Type', 'Status', 'Categories', 'Subcategories'];
export const MAX_ITEMS = 50;
const MAX_LABELS = 20;
const MAX_ITEM_LABELS = 100; // what sanitizeVersionData keeps
const MAX_PAGES = 60;
const VERSION_LABEL = 'Categories & tags';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const refuse = (status, message) => Object.assign(new Error(message), { status });

const labelsOf = value => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [])
    .filter(label => typeof label === 'string').map(label => label.trim()).filter(Boolean);
const publicId = key => (key.startsWith('public-') ? Number(key.slice(7)) : null);

export async function readItems(params, fields = ITEM_FIELDS) {
    for (const field of fields) params.append('fields[]', field);
    const records = [];
    let pages = 0;
    let offset;
    do {
        if (offset) params.set('offset', offset);
        const page = await airtable(`${ITEMS_TABLE}?${params}`);
        records.push(...(page?.records || []));
        offset = page?.offset;
    } while (offset && ++pages < MAX_PAGES);
    if (offset) throw refuse(503, 'This store has too many items to organize here.');
    return records;
}

export const inStore = (record, storeId) => Array.isArray(record.fields?.Stores) && record.fields.Stores.includes(storeId);

// What an item shows: its own labels, unless its current version sets them.
function shownLabels(base, versionData) {
    const data = versionData && typeof versionData === 'object' ? versionData : {};
    return {
        categories: Array.isArray(data.categories) ? labelsOf(data.categories) : base.categories,
        tags: Array.isArray(data.tags) ? labelsOf(data.tags) : base.tags,
    };
}
const airtableLabels = fields => ({ categories: labelsOf(fields?.Categories), tags: labelsOf(fields?.Subcategories) });
const publicLabels = data => ({
    categories: labelsOf(data?._categorization?.baseCategories ?? data?.fields?.Categories),
    tags: labelsOf(data?._categorization?.tags ?? data?.fields?.Subcategories),
});

// The store's published items, and the rows holding versions of its Airtable items.
export async function storeRows(pool, storeId) {
    const { rows } = await pool.query(
        `SELECT p.id, p.catalog_item_id, p.name, p.price, p.image_url, p.data, v.name AS version_name,
                v.price AS version_price, v.image_url AS version_image, v.data AS version_data
           FROM public_items p
           LEFT JOIN item_variations v ON v.id = p.current_variation_id AND v.public_item_id = p.id AND v.status = 'approved' AND v.hidden = false
          WHERE p.store_id = $1 AND p.hidden = false AND (p.catalog_item_id IS NOT NULL OR p.catalog_status = 'published')`,
        [storeId],
    );
    return rows;
}

// Previews and older releases show what the live site has published.
export async function liveRows(storeId, fetchPublished) {
    return (await fetchPublished(storeId)).map(item => {
        const current = item.variations.find(version => version.id === item.currentVariationId);
        return { id: item.id, catalog_item_id: null, name: item.name, price: item.price, image_url: item.imageUrl, data: item.data,
            version_name: current?.name, version_price: current?.price, version_image: current?.imageUrl, version_data: current?.data };
    });
}

async function listItems(store, rows) {
    const linked = new Set(Array.isArray(store.fields.Items) ? store.fields.Items : []);
    const records = await readItems(new URLSearchParams({ pageSize: '100' }));
    const versions = new Map(rows.filter(row => row.catalog_item_id).map(row => [row.catalog_item_id, row]));
    const groupings = [];
    const items = [];
    for (const record of records) {
        const { fields = {} } = record;
        const name = String(fields.Name || 'Untitled').trim();
        if (fields['Item Type'] === 'Grouping') {
            if (inStore(record, store.id) || linked.has(record.id)) groupings.push({ name, parents: labelsOf(fields.Categories).filter(label => !/^rec[A-Za-z0-9]{14}$/.test(label)) });
            continue;
        }
        if (!inStore(record, store.id)) continue;
        const row = versions.get(record.id);
        items.push({ key: record.id, name: row?.version_name || name, type: fields['Item Type'] || '', status: fields.Status || '', ...shownLabels(airtableLabels(fields), row?.version_data) });
    }
    for (const row of rows) {
        if (row.catalog_item_id) continue;
        items.push({ key: `public-${row.id}`, name: row.version_name || row.name, type: row.data?.fields?.['Item Type'] || 'Bookable Item', status: 'Available', ...shownLabels(publicLabels(row.data), row.version_data) });
    }
    items.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    return { items, groupings };
}

function readLabels(input) {
    const read = value => {
        if (value === undefined) return [];
        if (!Array.isArray(value) || value.length > MAX_LABELS) throw refuse(400, 'Choose which categories or tags to change.');
        return value.map(label => cleanLabel(label) ?? (() => { throw refuse(400, 'One of those names can’t be used.'); })());
    };
    return { categories: read(input?.categories), tags: read(input?.tags) };
}

/** `labels` without the removed ones and with the added ones, compared by name. */
export function changeLabels(labels, add, remove) {
    const gone = new Set(remove.map(taxonomyKey));
    const kept = labels.filter(label => !gone.has(taxonomyKey(label)));
    const have = new Set(kept.map(taxonomyKey));
    for (const label of add) {
        if (have.has(taxonomyKey(label))) continue;
        have.add(taxonomyKey(label));
        kept.push(label);
    }
    return kept;
}
const sameLabels = (a, b) => a.length === b.length && a.every((label, index) => label === b[index]);

async function inTransaction(pool, work) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

// The locked row holding an item's versions. A curated item gets one the first time
// it needs it, as the first reaction or edit does.
async function lockRow(client, storeId, key, record, user) {
    const id = publicId(key);
    if (id) {
        const { rows } = await client.query(
            `SELECT id, data, current_variation_id FROM public_items
              WHERE id = $1 AND store_id = $2 AND hidden = false AND catalog_status = 'published' AND catalog_item_id IS NULL FOR UPDATE`, [id, storeId]);
        return rows[0];
    }
    await client.query(
        `INSERT INTO public_items (store_id, source, catalog_item_id, catalog_status, author_id, name, description)
         VALUES ($1, 'catalog', $2, 'none', $3, $4, '') ON CONFLICT (store_id, catalog_item_id) DO NOTHING`,
        [storeId, key, user.userId, String(record.fields?.Name || 'Catalog item')]);
    const { rows } = await client.query(
        'SELECT id, data, current_variation_id FROM public_items WHERE store_id = $1 AND catalog_item_id = $2 FOR UPDATE', [storeId, key]);
    return rows[0];
}

async function changeItems(pool, store, user, body) {
    const keys = [...new Set(Array.isArray(body.items) ? body.items : [])];
    if (!keys.length || !keys.every(isItemKey)) throw refuse(400, 'Choose the items to change.');
    if (keys.length > MAX_ITEMS) throw refuse(400, `Change up to ${MAX_ITEMS} items at a time.`);
    const add = readLabels(body.add);
    const remove = readLabels(body.remove);
    if (![add, remove].some(set => set.categories.length || set.tags.length)) throw refuse(400, 'Choose which categories or tags to change.');

    const airtableKeys = keys.filter(key => !publicId(key));
    const records = airtableKeys.length
        ? await readItems(new URLSearchParams({ filterByFormula: `OR(${airtableKeys.map(key => `RECORD_ID()='${key}'`).join(',')})` })) : [];
    const recordByKey = new Map(records.filter(record => inStore(record, store.id) && record.fields?.['Item Type'] !== 'Grouping').map(record => [record.id, record]));

    return inTransaction(pool, async client => {
        const changed = [];
        const unchanged = [];
        const missing = [];
        // One order for every request, so two of them never wait on each other.
        for (const key of keys.sort()) {
            const record = recordByKey.get(key);
            if (!publicId(key) && !record) { missing.push(key); continue; }
            const row = await lockRow(client, store.id, key, record, user);
            if (!row) { missing.push(key); continue; }
            const { rows: versions } = await client.query(
                'SELECT id, name, description, image_url, price, data, status, hidden FROM item_variations WHERE public_item_id = $1', [row.id]);
            const current = versions.find(version => version.id === row.current_variation_id && version.status === 'approved' && !version.hidden);
            const before = shownLabels(record ? airtableLabels(record.fields) : publicLabels(row.data), current?.data);
            const after = {
                categories: changeLabels(before.categories, add.categories, remove.categories),
                tags: changeLabels(before.tags, add.tags, remove.tags),
            };
            if (sameLabels(before.categories, after.categories) && sameLabels(before.tags, after.tags)) { unchanged.push(key); continue; }
            if (Math.max(after.categories.length, after.tags.length) > MAX_ITEM_LABELS) throw refuse(400, `An item can have up to ${MAX_ITEM_LABELS} categories and ${MAX_ITEM_LABELS} tags.`);
            // Everything else stays as the current version has it. Details no version
            // has set are left out, so they keep following the item itself.
            const { rows: [version] } = await client.query(
                `INSERT INTO item_variations (public_item_id, author_id, name, description, image_url, price, data, status, source, label, based_on_variation_id, position, reviewed_at, reviewed_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'approved', 'edit', $8, $9, $10, now(), $2) RETURNING id`,
                [row.id, user.userId, current?.name ?? null, current?.description ?? null, current?.image_url ?? null, current?.price ?? null,
                    JSON.stringify(sanitizeVersionData({ ...(current?.data || {}), ...after })), VERSION_LABEL, current?.id ?? null, versions.length]);
            await client.query('UPDATE public_items SET current_variation_id = $1 WHERE id = $2', [version.id, row.id]);
            changed.push({ key, ...after, publicItemId: row.id, variationId: version.id, previousVariationId: row.current_variation_id ?? null });
        }
        return { changed, unchanged, missing };
    });
}

async function undoChanges(pool, store, user, undo) {
    const isId = value => Number.isSafeInteger(value) && value > 0;
    if (!Array.isArray(undo) || !undo.length || undo.length > MAX_ITEMS ||
        !undo.every(entry => isId(entry?.publicItemId) && isId(entry.variationId) && (entry.previousVariationId === null || isId(entry.previousVariationId)))) {
        throw refuse(400, 'There is nothing to undo.');
    }
    return inTransaction(pool, async client => {
        let restored = 0;
        for (const entry of [...undo].sort((a, b) => a.publicItemId - b.publicItemId)) {
            const { rows: [row] } = await client.query(
                'SELECT current_variation_id FROM public_items WHERE id = $1 AND store_id = $2 FOR UPDATE', [entry.publicItemId, store.id]);
            if (!row || row.current_variation_id !== entry.variationId) continue;
            // Choosing a version is dated, so other copies of the item know it is newer.
            if (entry.previousVariationId) {
                const { rowCount } = await client.query(
                    `UPDATE item_variations SET reviewed_at = now(), reviewed_by = $3 WHERE id = $1 AND public_item_id = $2 AND status = 'approved'`,
                    [entry.previousVariationId, entry.publicItemId, user.userId]);
                if (!rowCount) continue;
                await client.query('UPDATE public_items SET current_variation_id = $1 WHERE id = $2', [entry.previousVariationId, entry.publicItemId]);
            } else {
                await client.query('UPDATE public_items SET current_variation_id = NULL, reviewed_at = now(), reviewed_by = $2 WHERE id = $1', [entry.publicItemId, user.userId]);
            }
            restored++;
        }
        return { restored, skipped: undo.length - restored };
    });
}

export function createOrganizeItemsHandler({ getPool, afterWrite = async () => {}, fetchPublished = fetchPublishedCatalog }) {
    return async (request, context) => {
        const url = new URL(request.url);
        const canEdit = catalogAccess(url, process.env.NETLIFY_DEV) !== 'read-only';
        try {
            const user = requestUser(request);
            if (!user) return json(401, { error: 'Sign in as a store publisher to organize items.' });
            if (request.method === 'GET') {
                const store = await loadStoreForPublisher(url.searchParams.get('storeId'), user);
                const rows = canEdit ? await storeRows(getPool(), store.id) : await liveRows(store.id, fetchPublished);
                return json(200, { ...await listItems(store, rows), nesting: getSavedNesting(store), canEdit });
            }
            if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
            if (!canEdit) return json(403, { error: 'Items can only be organized on the live site.' });
            const body = await request.json().catch(() => null);
            if (!body || typeof body !== 'object') return json(400, { error: 'Nothing to change.' });
            const store = await loadStoreForPublisher(body.storeId, user);
            const result = body.undo !== undefined ? await undoChanges(getPool(), store, user, body.undo) : await changeItems(getPool(), store, user, body);
            if (result.changed?.length || result.restored) await afterWrite(context);
            return json(200, result);
        } catch (error) {
            const status = error?.status >= 400 && error.status < 600 ? error.status : 500;
            if (status >= 500) console.error('[organize-items]', error);
            return json(status, { error: status === 500 ? 'Something went wrong. Please try again.' : error.message });
        }
    };
}

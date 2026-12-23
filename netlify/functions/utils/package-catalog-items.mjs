// Items made in a shop's own catalog live in the database under ids like `public-12`, not in
// Airtable. Airtable items can also have newer versions there. Packages show both the way the
// catalog does now, following transformPublicRowToRecord() in components/publicCatalog.js.
import { applyVersionData } from '../../../utils/catalogVersionData.mjs';
import { fetchPublishedCatalog } from './published-catalog.mjs';

const shopItemId = /^public-([1-9]\d{0,9})$/;
const visibleToAll = ['none', 'recommended', 'published'];
export const isShopItemId = id => typeof id === 'string' && shopItemId.test(id) && Number(id.slice(7)) <= 2147483647;

export async function readShopItems(ids, pool) {
    const shopIds = [...ids].filter(isShopItemId).map(id => Number(id.slice(7)));
    const airtableIds = [...ids].filter(id => typeof id === 'string' && id.startsWith('rec'));
    if (!shopIds.length && !airtableIds.length) return [];
    const { rows } = await pool.query(`SELECT p.id, p.store_id, p.catalog_item_id, p.catalog_status, p.author_id,
            p.name, p.description, p.image_url, p.price, p.data,
            CASE WHEN v.id IS NOT NULL THEN jsonb_build_object('name', v.name, 'description', v.description,
                'price', v.price, 'image_url', v.image_url, 'data', v.data) END AS version
        FROM public_items p
        LEFT JOIN item_variations v ON v.id = p.current_variation_id AND v.public_item_id = p.id AND v.hidden = false AND v.status = 'approved'
        WHERE p.hidden = false AND (p.id = ANY($1::int[]) OR p.catalog_item_id = ANY($2::text[]))`, [shopIds, airtableIds]);
    return rows;
}

/** For previews, whose database can lack the shop's items: read them from the live catalog, as the catalog page does. */
export async function readLiveShopItems(ids, pool, storeIds, fetchCatalog = fetchPublishedCatalog) {
    const wanted = new Set([...ids].filter(isShopItemId));
    if (!wanted.size) return [];
    const catalogs = await Promise.all([...new Set(storeIds)].filter(Boolean).map(storeId => fetchCatalog(storeId)));
    return catalogs.flat().filter(item => wanted.has(`public-${item.id}`)).map(item => {
        const version = item.variations.find(({ id }) => id === item.currentVariationId);
        return {
            id: item.id, store_id: item.storeId, catalog_item_id: null, catalog_status: item.catalogStatus, author_id: null,
            name: item.name, description: item.description, image_url: item.imageUrl, price: item.price, data: item.data,
            version: version ? { ...version, image_url: version.imageUrl } : null
        };
    });
}

function applyVersion(fields, version) {
    if (!version) return;
    if (version.name) fields.Name = version.name;
    if (version.description) fields.Description = version.description;
    if (version.price != null) fields.Price = version.price;
    if (version.image_url) fields.imageUrl = version.image_url;
    applyVersionData(fields, version.data);
}

/** The catalog items one plan can use: Airtable records plus shop items, each at its newest version. */
export function catalogRecordsFor(plan, records, rows) {
    const catalog = new Map(records);
    const members = [].concat(plan.fields?.Collaborators || []);
    for (const row of rows) {
        if (row.catalog_item_id) {
            const record = records.get(row.catalog_item_id);
            if (!record || !row.version || row.store_id !== plan.fields?.Stores?.[0]) continue;
            const fields = { ...record.fields };
            applyVersion(fields, row.version);
            catalog.set(record.id, { ...record, fields });
            continue;
        }
        // Ideas awaiting review stay hidden, except in plans their author is on.
        if (!visibleToAll.includes(row.catalog_status) && !members.includes(row.author_id)) continue;
        const fields = { ...row.data?.fields };
        fields.Name = row.name || fields.Name;
        if (row.description) fields.Description = row.description;
        if (row.image_url && !fields['Curated Images']) fields.imageUrl = row.image_url;
        if (row.price != null && fields.Price == null) fields.Price = row.price;
        fields['Item Type'] ||= 'Bookable Item';
        applyVersion(fields, row.version);
        // Pictures are read from the photo list, so an item with only a lead image gets it as its photo.
        if (!fields._customImages?.length && !fields['Curated Images']?.length && fields.imageUrl) fields._customImages = [{ url: fields.imageUrl }];
        catalog.set(`public-${row.id}`, { id: `public-${row.id}`, fields });
    }
    return catalog;
}

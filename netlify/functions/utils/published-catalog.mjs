import { LIVE_CATALOG_ORIGIN, isLiveCatalogOrigin, isLocalCatalogHost } from '../../../utils/catalogOrigin.mjs';
import { sanitizeVersionData } from '../../../utils/catalogVersionData.mjs';

const itemFields = [
    'Name', 'Description', 'Price', 'Options', 'Pricing Type', 'Item Type',
    'Categories', 'Subcategories', 'Category', 'Tags', 'Headcount min', 'Headcount max',
    'Duration', 'Duration (hours)', 'Capacity', 'Location Details', 'Additional Information',
    'Lead Time (days)', 'Curated Images', 'Media Tags', 'imageUrl', '_customImages',
    'Package Contents', 'Package Discount', 'Package Tiers',
];

const planItemId = /^(?:ai|manual|solution|custom)-[\w-]{1,140}$/;

export function catalogAccess(url, netlifyDev) {
    if (isLiveCatalogOrigin(url.origin)) return 'live';
    if (netlifyDev === 'true' && isLocalCatalogHost(url.hostname)) return 'local';
    return 'read-only';
}

export function publishedCatalogItems(items, storeId) {
    const published = [];
    const seen = new Set();
    for (const item of items) {
        if (!Number.isSafeInteger(item?.id) || item.id <= 0 || item.storeId !== storeId ||
            item.catalogStatus !== 'published' || item.hidden !== false || item.catalogItemId != null || seen.has(item.id)) continue;
        seen.add(item.id);
        const fields = Object.fromEntries(itemFields.flatMap(key => Object.hasOwn(item.data?.fields ?? {}, key)
            ? [[key, item.data.fields[key]]] : []));
        const variations = (Array.isArray(item.variations) ? item.variations : [])
            .filter(version => version?.publicItemId === item.id && version.status === 'approved' && version.hidden === false)
            .map(({ id, publicItemId, name, description, price, imageUrl, label, source, status, hidden, position, data }) =>
                ({ id, publicItemId, name, description, price, imageUrl, label, source, status, hidden, position, data: sanitizeVersionData(data) }));
        published.push({
            id: item.id,
            storeId,
            catalogStatus: 'published',
            hidden: false,
            name: item.name,
            description: item.description,
            imageUrl: item.imageUrl,
            price: item.price,
            source: item.source,
            // Lets a release match the listing to the copy of the idea in the visitor's own plan.
            originItemId: planItemId.test(item.originItemId || '') ? item.originItemId : null,
            data: { fields },
            currentVariationId: variations.some(version => version.id === item.currentVariationId) ? item.currentVariationId : null,
            variations,
            catalogReadOnly: true,
        });
    }
    return published;
}

export async function fetchPublishedCatalog(storeId, fetcher = fetch) {
    const url = new URL('/api/public-catalog', LIVE_CATALOG_ORIGIN);
    url.searchParams.set('storeId', storeId);
    url.searchParams.set('view', 'published');
    const response = await fetcher(url, {
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`Live catalog returned ${response.status}`);
    const payload = await response.json();
    if (!Array.isArray(payload?.items)) throw new Error('Invalid live catalog response');
    return publishedCatalogItems(payload.items, storeId);
}

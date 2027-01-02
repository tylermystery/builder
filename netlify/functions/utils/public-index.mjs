// Everything WTFun shows publicly, in one list: active shops and the items they
// offer. The sitemap, the /site-index page and /llms.txt are all built from it,
// so a new shop or item reaches crawlers without any of them being edited.
import { listBusinesses } from '../business-pages.mjs';
import { fetchPublishedCatalog } from './published-catalog.mjs';
import { EVENT_END_FIELDS, isFinishedEvent } from '../../../utils/eventEnd.mjs';
import { hideAlcohol, isAlcoholItem } from '../../../utils/ageGate.mjs';
import { shareBrand } from '../../../utils/shareBrand.mjs';

export const SITE_URL = 'https://whatthefun.wtf';
export const SITE_SUMMARY = 'WTFun (whatthefun.wtf) brings together local shops and service providers offering unique, fun experiences and creative offerings that bring people together and strengthen community.';

const ITEMS_TABLE = 'tblUA4uuS8IYlhKpD';

// Must match generateSlug() in utils.js, or listed addresses differ from the app's own.
export function itemSlug(name, id, tags = []) {
    const clean = value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    let slug = clean(name);
    const extra = (Array.isArray(tags) ? tags : []).slice(0, 3).map(clean).filter(tag => tag && !slug.includes(tag));
    if (extra.length) slug = `${slug}-${extra.join('-')}`;
    return `${slug.substring(0, 60)}-${id}`;
}

// Events saved before anyone named them. They stay in the app but say nothing useful in search.
export const isPlaceholderName = name => /^untitled\b/i.test(String(name || '').trim());

export function plainText(value, max = 220) {
    if (typeof value !== 'string') return '';
    const text = value
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/<(https?:\/\/[^\s<>]+)>/g, '$1')
        .replace(/<[^>]*>/g, ' ')
        .replace(/[*_#>`~]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (text.length <= max) return text;
    return `${text.slice(0, max).replace(/\s+\S*$/, '')}…`;
}

export function itemTags(fields) {
    try {
        const profile = JSON.parse(fields.AI_Profile || fields.Rankings || '{}');
        return profile?.Tags || profile?.SearchTerms || [];
    } catch { return []; }
}

export async function availableItems(extraFields = []) {
    const { AIRTABLE_PAT, BASE_ID } = process.env;
    if (!AIRTABLE_PAT || !BASE_ID) throw new Error('Catalog configuration unavailable');
    const params = new URLSearchParams({ filterByFormula: "OR({Status}='Available', {Status}='Featured')" });
    for (const field of ['Name', 'Description', 'Status', 'AI_Profile', 'Rankings', 'Stores', ...extraFields]) params.append('fields[]', field);
    const records = [];
    let offset;
    do {
        if (offset) params.set('offset', offset);
        const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${ITEMS_TABLE}?${params}`, {
            headers: { Authorization: `Bearer ${AIRTABLE_PAT}` },
            signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error(`Catalog lookup failed (${response.status})`);
        const page = await response.json();
        records.push(...(page.records || []));
        offset = page.offset;
    } while (offset);
    return records;
}

export async function loadPublicIndex(url, { loadItems = () => availableItems(['Categories', ...EVENT_END_FIELDS]), loadShops = listBusinesses, loadPublished = fetchPublishedCatalog } = {}) {
    const [records, shops] = await Promise.all([loadItems(), loadShops(url)]);
    // One shop's published items being unavailable must not hide everything else.
    const published = await Promise.all(shops.map(shop => shop.id ? loadPublished(shop.id).catch(() => []) : []));

    const items = [];
    for (const record of records) {
        const { id, fields = {} } = record;
        if (isFinishedEvent(record) || isAlcoholItem(record)) continue; // its page stays; a 21+ one asks for a date of birth
        if (typeof fields.Name !== 'string' || !fields.Name.trim() || isPlaceholderName(fields.Name)) continue;
        items.push({
            id,
            name: fields.Name.trim(),
            description: hideAlcohol(plainText(fields.Description)),
            url: `${SITE_URL}/item/${itemSlug(fields.Name, id, itemTags(fields))}`,
            shopIds: Array.isArray(fields.Stores) ? fields.Stores : [],
            brand: shareBrand(fields.Stores, fields.Categories),
        });
    }
    published.forEach((list, index) => {
        for (const item of list) {
            const version = item.variations?.find(entry => entry.id === item.currentVariationId);
            const name = version?.name || item.name;
            const description = version?.description || item.description;
            if (!name || isPlaceholderName(name) || isAlcoholItem({ fields: { Name: name, Description: description } })) continue;
            const id = `public-${item.id}`;
            items.push({
                id,
                name,
                description: hideAlcohol(plainText(description)),
                // Same address the item page declares as its canonical one.
                url: `${SITE_URL}/item/${itemSlug(name, id)}?openItem=${id}`,
                shopIds: [shops[index].id],
                brand: shareBrand([shops[index].id]),
            });
        }
    });
    items.sort((a, b) => a.name.localeCompare(b.name));
    return { shops: shops.map(({ id, slug, name }) => ({ id, name, url: `${SITE_URL}/shops/${slug}/` })), items };
}

// Each item once, under the first listed shop that offers it.
export function groupByShop({ shops, items }) {
    const groups = shops.map(shop => ({ ...shop, items: [] }));
    const other = [];
    for (const item of items) {
        (groups.find(group => group.id && item.shopIds.includes(group.id))?.items || other).push(item);
    }
    return { groups, other };
}

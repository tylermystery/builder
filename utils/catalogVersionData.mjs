import { cleanStatusName, statusCountsAsAvailable } from './storeStatuses.mjs';

// The extra details a store-catalog version carries beyond its name,
// description, price and lead image: pricing type, every photo, categories,
// tags and the option set. They travel in the variation's `data` column and are
// overlaid onto the item's fields when that version is the one the catalog shows.
//
// Shared by the browser, the public-catalog function and the read-only mirror,
// so all three agree on which keys exist and how they are cleaned.

// Free-text "additional details" an item shows under its description.
export const DETAIL_FIELD_KEYS = ['Duration', 'Capacity', 'Location Details', 'Additional Information'];

// The item's availability calendar choice (see utils/itemCalendar.js).
export const CALENDAR_FIELD_KEYS = ['Calendar Source', 'iCal URL'];
// The item's availability status, the same `Status` values the catalog's
// Status filter reads. Each store has its own list (see storeStatuses.mjs), so
// any valid status name is accepted here; 'Public Idea' never is.
export const AVAILABILITY_STATUS_FIELD = 'Status';
export const AVAILABILITY_STATUS_CHOICES = ['Available', 'Coming Soon', 'Sold Out'];
export const isAvailabilityStatus = value => !!cleanStatusName(value) && cleanStatusName(value) === value;

// What a card or the item modal shows for a record's status. `isAvailable`
// decides whether a non-standard status counts as available in the store.
// Returns null for records without an availability status (e.g. public ideas).
const STATUS_DISPLAY = {
    Available: { icon: '✅', className: 'available' },
    Featured: { icon: '⭐', className: 'featured' },
    'Coming Soon': { icon: '⏳', className: 'coming-soon' },
    'Sold Out': { icon: '🚫', className: 'sold-out' },
};
export function availabilityStatusDisplay(fields, isAvailable = status => statusCountsAsAvailable(status)) {
    const status = fields?.[AVAILABILITY_STATUS_FIELD];
    if (!isAvailabilityStatus(status)) return null;
    const available = !!isAvailable(status);
    const display = STATUS_DISPLAY[status] || (available ? { icon: '✅', className: 'available' } : { icon: '•', className: 'custom' });
    return { status, label: status, icon: display.icon, className: display.className, available };
}

const VERSION_DETAIL_KEYS = [...DETAIL_FIELD_KEYS, ...CALENDAR_FIELD_KEYS, AVAILABILITY_STATUS_FIELD];

export const VERSION_FIELD_KEYS = ['Pricing Type', '_customImages', 'Categories', 'Subcategories', 'Options', ...VERSION_DETAIL_KEYS];
const MAX_DETAIL = 5000;

const MAX_LABELS = 100;
const MAX_PHOTOS = 50;
const MAX_TEXT = 20000;

const cleanText = (value, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : null;

const cleanLabels = value => Array.isArray(value)
    ? [...new Set(value.map(label => cleanText(label)).filter(Boolean))].slice(0, MAX_LABELS)
    : null;

// Only hosted photos belong in the catalog; inline base64 previews never leave the plan.
const cleanPhotos = value => Array.isArray(value)
    ? value.map(photo => {
        const url = typeof photo === 'string' ? photo : photo?.url;
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || url.length > 2048) return null;
        return photo && typeof photo === 'object' && photo.isAIGenerated === true
            ? { url, isAIGenerated: true }
            : { url };
    }).filter(Boolean).slice(0, MAX_PHOTOS)
    : null;

/**
 * Clean a version's `data` payload, keeping only the known keys. Returns null
 * when nothing usable is left, so old-style versions stay exactly as they were.
 */
export function sanitizeVersionData(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const out = {};
    const pricingType = cleanText(data.pricingType);
    if (pricingType) out.pricingType = pricingType;
    const photos = cleanPhotos(data.photos);
    if (photos) out.photos = photos;
    const categories = cleanLabels(data.categories);
    if (categories) out.categories = categories;
    const tags = cleanLabels(data.tags);
    if (tags) out.tags = tags;
    if (typeof data.options === 'string') out.options = data.options.slice(0, MAX_TEXT);
    if (data.details && typeof data.details === 'object' && !Array.isArray(data.details)) {
        const details = {};
        for (const key of VERSION_DETAIL_KEYS) {
            if (typeof data.details[key] === 'string') details[key] = data.details[key].trim().slice(0, MAX_DETAIL);
        }
        if (details['Calendar Source'] && !['store', 'custom'].includes(details['Calendar Source'])) delete details['Calendar Source'];
        if (details['iCal URL'] && !/^https?:\/\/\S{1,1000}$/i.test(details['iCal URL'])) delete details['iCal URL'];
        // Only a known status is kept; anything else (including blank) leaves the item's own status alone.
        if (AVAILABILITY_STATUS_FIELD in details && !isAvailabilityStatus(details[AVAILABILITY_STATUS_FIELD])) delete details[AVAILABILITY_STATUS_FIELD];
        if (Object.keys(details).length) out.details = details;
    }
    return Object.keys(out).length ? out : null;
}

/** Overlay a version's extra details onto an item's fields (mutates `fields`). */
export function applyVersionData(fields, data) {
    const clean = sanitizeVersionData(data);
    if (!fields || !clean) return false;
    if (clean.pricingType) fields['Pricing Type'] = clean.pricingType;
    if (clean.photos) fields._customImages = clean.photos;
    if (clean.categories) fields.Categories = clean.categories;
    if (clean.tags) fields.Subcategories = clean.tags;
    if ('options' in clean) fields.Options = clean.options;
    for (const [key, value] of Object.entries(clean.details || {})) {
        if (value) fields[key] = value;
        else delete fields[key];
    }
    return true;
}

/** Snapshot the fields a version can overwrite, so they can be restored later. */
export function snapshotVersionFields(fields) {
    const snapshot = {};
    for (const key of VERSION_FIELD_KEYS) {
        snapshot[key] = Object.hasOwn(fields, key) ? structuredClone(fields[key]) : undefined;
    }
    return snapshot;
}

/** Put snapshotted fields back, removing keys the original item never had. */
export function restoreVersionFields(fields, snapshot) {
    for (const [key, value] of Object.entries(snapshot || {})) {
        if (value === undefined) delete fields[key];
        else fields[key] = value;
    }
}

// --- Comparing and copying what an item shows --------------------------------

const labelsOf = value => Array.isArray(value) ? value : null;

/**
 * Everything a version can carry, read from a record: what publishing that
 * record should show. `null` means the record says nothing about that detail.
 */
export function versionFromRecord(record) {
    const fields = record?.fields || {};
    const details = {};
    for (const key of VERSION_DETAIL_KEYS) {
        if (typeof fields[key] === 'string') details[key] = fields[key];
    }
    return {
        name: typeof fields.Name === 'string' ? fields.Name.trim() : null,
        description: typeof fields.Description === 'string' ? fields.Description.trim() : null,
        price: fields.Price == null || fields.Price === '' ? null : String(fields.Price),
        imageUrl: typeof fields.imageUrl === 'string' ? fields.imageUrl : null,
        data: sanitizeVersionData({
            pricingType: fields['Pricing Type'],
            photos: labelsOf(fields._customImages),
            categories: labelsOf(record?._categorization?.baseCategories) ?? labelsOf(fields.Categories),
            tags: labelsOf(record?._categorization?.tags) ?? labelsOf(fields.Subcategories),
            options: fields.Options,
            details,
        }),
    };
}

const sameText = (a, b) => String(a ?? '').replace(/\r\n/g, '\n').trim() === String(b ?? '').replace(/\r\n/g, '\n').trim();
const samePrice = (a, b) => {
    const [x, y] = [a, b].map(value => value == null || value === '' ? 0 : Number(value));
    return Number.isFinite(x) && Number.isFinite(y) ? x === y : sameText(a, b);
};
const sameList = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());
const photoUrls = version => (version?.data?.photos || []).map(photo => photo.url);

/**
 * True when `next` would change what `current` shows. Details `next` says
 * nothing about are ignored, so a thinner record never counts as an edit.
 */
export function versionDiffers(next, current) {
    if (next.name && !sameText(next.name, current.name)) return true;
    if (next.description && !sameText(next.description, current.description)) return true;
    if (next.price != null && !samePrice(next.price, current.price)) return true;
    if (next.imageUrl && next.imageUrl !== current.imageUrl && !photoUrls(current).includes(next.imageUrl)) return true;
    const a = next.data || {};
    const b = current.data || {};
    if (a.pricingType && !sameText(a.pricingType.toLowerCase(), (b.pricingType || 'flat rate').toLowerCase())) return true;
    if (a.photos?.length && photoUrls(next).join('\n') !== photoUrls(current).join('\n')) return true;
    if (a.categories && !sameList(a.categories, b.categories)) return true;
    if (a.tags && !sameList(a.tags, b.tags)) return true;
    if (a.options !== undefined && !sameText(a.options, b.options)) return true;
    // An item with no status of its own shows as Available.
    return Object.entries(a.details || {}).some(([key, value]) =>
        !sameText(value, b.details?.[key] ?? (key === AVAILABILITY_STATUS_FIELD ? 'Available' : '')));
}

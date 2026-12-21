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
// availability filter reads. 'Featured' counts as available and is kept so a
// featured item is never demoted by an edit that leaves the status alone.
export const AVAILABILITY_STATUS_FIELD = 'Status';
export const AVAILABILITY_STATUS_CHOICES = ['Available', 'Coming Soon', 'Sold Out'];
const AVAILABILITY_STATUS_VALUES = [...AVAILABILITY_STATUS_CHOICES, 'Featured'];
export const isAvailabilityStatus = value => AVAILABILITY_STATUS_VALUES.includes(value);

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

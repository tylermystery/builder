// Which availability calendar (iCal feed) an item uses.
//
// An item opts in per item through Edit Item:
//   - no calendar:        no `Calendar Source`, no `iCal URL`
//   - the store calendar: `Calendar Source` = 'store'; the store's current
//                         "Store calendar (iCal URL)" setting is copied into
//                         `iCal URL` so every existing availability reader works
//   - its own calendar:   `Calendar Source` = 'custom' with the link in `iCal URL`
// Items that already had an `iCal URL` before this choice existed keep it and
// are treated as using their own calendar.
import { state } from '../state.js';
import { CONSTANTS } from '../config.js';
import { toCalendarFeedUrl } from './calendarUrl.mjs';

export const CALENDAR_SOURCE_FIELD = 'Calendar Source';
const ICAL_FIELD = CONSTANTS.FIELD_NAMES.ICAL_URL;

/** Accept http(s), webcal and Google share links; webcal is fetched over https. */
export function normalizeCalendarUrl(value) {
    const url = typeof value === 'string' ? value.trim() : '';
    if (!url || url.length > 1000) return '';
    const httpUrl = toCalendarFeedUrl(url).replace(/^webcals?:\/\//i, 'https://');
    try {
        const parsed = new URL(httpUrl);
        return ['http:', 'https:'].includes(parsed.protocol) ? parsed.toString() : '';
    } catch {
        return '';
    }
}

/** The store-wide iCal link for the store this item belongs to (or the open store). */
export function getStoreCalendarUrl(record) {
    const stores = state.stores?.all || [];
    const itemStores = Array.isArray(record?.fields?.Stores) ? record.fields.Stores : [];
    const store = stores.find(s => itemStores.includes(s.id) && s.fields?.iCal)
        || stores.find(s => s.id === state.ui?.activeShopId);
    return normalizeCalendarUrl(store?.fields?.iCal);
}

/** 'store' | 'custom' | 'none' — what the item's Edit Item calendar choice shows. */
export function getCalendarSource(record) {
    const source = record?.fields?.[CALENDAR_SOURCE_FIELD];
    if (source === 'store' || source === 'custom') return source;
    return record?.fields?.[ICAL_FIELD] ? 'custom' : 'none';
}

/**
 * The iCal link the item uses right now, or ''. For store-calendar items the
 * store's current link is copied onto the record so availability code that
 * reads `iCal URL` directly follows store calendar changes.
 */
export function resolveItemCalendarUrl(record) {
    if (!record?.fields) return '';
    if (record.fields[CALENDAR_SOURCE_FIELD] === 'store') {
        const storeUrl = getStoreCalendarUrl(record);
        if (storeUrl) record.fields[ICAL_FIELD] = storeUrl;
        return record.fields[ICAL_FIELD] || '';
    }
    return record.fields[ICAL_FIELD] || '';
}

/**
 * Apply an Edit Item calendar choice to a record's fields (mutates `fields`).
 * Returns false when a custom link was chosen but is not a valid URL.
 */
export function applyCalendarChoice(fields, source, customUrl, storeUrl) {
    if (source === 'store') {
        fields[CALENDAR_SOURCE_FIELD] = 'store';
        if (storeUrl) fields[ICAL_FIELD] = storeUrl;
        else delete fields[ICAL_FIELD];
        return true;
    }
    if (source === 'custom') {
        const url = normalizeCalendarUrl(customUrl);
        if (!url) return false;
        fields[CALENDAR_SOURCE_FIELD] = 'custom';
        fields[ICAL_FIELD] = url;
        return true;
    }
    delete fields[CALENDAR_SOURCE_FIELD];
    delete fields[ICAL_FIELD];
    return true;
}

// Availability statuses for a store: the values an item's `Status` can take,
// which of them count as "available", and which the shopper Status filter shows.
//
// Every store starts from the standard statuses below. On top of those it gets
// every status its items already use, plus any a publisher adds (from Edit Item
// or the store dashboard). A publisher can mark an added or in-use status as
// available, and can hide any status except Available from the Status filter.
// That configuration is kept in the store's `Store Details json` under
// `catalog.availabilityStatuses` as a list of { name, available, hidden }.
//
// Shared by the app, the store dashboard and /api/store-settings.

export const STATUS_CONFIG_PATH = ['catalog', 'availabilityStatuses'];
export const MAX_STATUS_NAME = 40;
export const MAX_STATUSES = 60;

// `fixedAvailable`: whether the standard status always counts as available.
// `lockedVisible`: the status can never be hidden from the filter.
const STANDARD = [
    { name: 'Available', fixedAvailable: true, lockedVisible: true },
    { name: 'Featured', fixedAvailable: true },
    { name: 'Coming Soon', fixedAvailable: false },
    { name: 'Sold Out', fixedAvailable: false },
];
const STANDARD_BY_KEY = new Map(STANDARD.map(entry => [entry.name.toLowerCase(), entry]));
// Featured only shows up for stores that use it.
const ALWAYS_LISTED = ['Available', 'Coming Soon', 'Sold Out'];

// Values with another meaning in the app (the Collab Ideas board and the
// filter's own "Show All" entry), so they can never be a store status.
const RESERVED = new Set(['public idea', 'all', 'show all']);

export const standardStatus = name => STANDARD_BY_KEY.get(String(name || '').toLowerCase()) || null;

/** A cleaned status name, or null when it can't be one. */
export function cleanStatusName(value) {
    if (typeof value !== 'string') return null;
    const name = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name || name.length > MAX_STATUS_NAME || RESERVED.has(name.toLowerCase())) return null;
    // Standard statuses keep their canonical spelling.
    return standardStatus(name)?.name || name;
}

const byName = (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase());

/**
 * Normalize a stored / submitted configuration list: valid names only, one entry
 * per name (case-insensitive), booleans only, sorted by name. Returns null when
 * `input` is not a list of entries at all.
 */
export function normalizeStatusConfig(input) {
    if (!Array.isArray(input)) return null;
    const seen = new Map();
    for (const raw of input) {
        if (!raw || typeof raw !== 'object') return null;
        const name = cleanStatusName(raw.name);
        if (!name) return null;
        const standard = standardStatus(name);
        seen.set(name.toLowerCase(), {
            name,
            available: standard ? standard.fixedAvailable : raw.available === true,
            hidden: standard?.lockedVisible ? false : raw.hidden === true,
        });
    }
    return [...seen.values()].sort(byName);
}

export function readStatusConfig(storeDetails) {
    let node = storeDetails;
    for (const key of STATUS_CONFIG_PATH) node = node && typeof node === 'object' ? node[key] : undefined;
    return normalizeStatusConfig(node) || [];
}

/**
 * The full status list for a store, in display order: standard statuses first,
 * then every other status alphabetically. Each entry is
 * { name, available, hidden, standard, configurable, inUse, listed }.
 *   inUse  — at least one of the store's items has it
 *   listed — it is in the store's saved configuration
 */
export function buildStoreStatuses({ configured = [], used = [] } = {}) {
    const config = new Map((normalizeStatusConfig(configured) || []).map(entry => [entry.name.toLowerCase(), entry]));
    const usedNames = new Map();
    for (const value of used) {
        const name = cleanStatusName(value);
        if (name) usedNames.set(name.toLowerCase(), name);
    }
    const names = new Map();
    for (const name of ALWAYS_LISTED) names.set(name.toLowerCase(), name);
    for (const [key, name] of usedNames) names.set(key, name);
    for (const [key, entry] of config) names.set(key, entry.name);

    const list = [...names].map(([key, name]) => {
        const standard = standardStatus(name);
        const saved = config.get(key);
        return {
            name,
            available: standard ? standard.fixedAvailable : saved?.available === true,
            hidden: standard?.lockedVisible ? false : saved?.hidden === true,
            standard: !!standard,
            configurable: !standard,
            canHide: !standard?.lockedVisible,
            inUse: usedNames.has(key),
            listed: !!saved,
        };
    });
    const standardOrder = name => STANDARD.findIndex(entry => entry.name === name);
    return list.sort((a, b) => {
        if (a.standard !== b.standard) return a.standard ? -1 : 1;
        if (a.standard) return standardOrder(a.name) - standardOrder(b.name);
        return byName(a, b);
    });
}

/** Whether items with `status` are listed with the available items. */
export function statusCountsAsAvailable(status, statuses = []) {
    const standard = standardStatus(status);
    if (standard) return standard.fixedAvailable;
    const key = String(status || '').toLowerCase();
    return statuses.some(entry => entry.name.toLowerCase() === key && entry.available);
}

/**
 * The configuration to save for a status list (inverse of buildStoreStatuses):
 * every status that was already saved or is newly added, plus any status whose
 * settings differ from the defaults. Statuses that are only in use and untouched
 * stay out, so opening and saving the dashboard changes nothing.
 */
export function statusConfigFromList(list) {
    return normalizeStatusConfig(list
        .filter(entry => entry.listed || entry.added || (entry.configurable && entry.available) || entry.hidden)
        .map(({ name, available, hidden }) => ({ name, available: !!available, hidden: !!hidden }))) || [];
}

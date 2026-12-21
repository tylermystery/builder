// The active store's availability statuses in the app: the Status filter's
// options, which statuses count as available, and adding a new status from
// Edit Item (store publishers only). The status rules live in storeStatuses.mjs.
import { state } from '../state.js';
import { STATUS_CONFIG_PATH, buildStoreStatuses, cleanStatusName, readStatusConfig, statusConfigFromList, statusCountsAsAvailable } from './storeStatuses.mjs';

const CONFIG_KEY = STATUS_CONFIG_PATH.join('.');
const PUBLIC_IDEA = 'Public Idea';

function activeStore() {
    const id = state.ui?.activeShopId;
    return id ? (state.stores?.all || []).find(store => store.id === id) || null : null;
}

function storeDetails(store) {
    const raw = store?.fields?.['Store Details json'];
    if (raw && typeof raw === 'object') return raw;
    try { return raw ? JSON.parse(raw) : {}; } catch { return null; }
}

// Statuses used by the active store's own items (public ideas excluded: their
// status marks them as ideas, not their availability).
function usedStatuses(storeId) {
    const used = new Set();
    for (const record of state.records?.all || []) {
        const status = record?.fields?.Status;
        if (typeof status !== 'string' || !status.trim() || status === PUBLIC_IDEA || record.isPublicIdea) continue;
        const stores = record.fields.Stores;
        if (storeId && Array.isArray(stores) && !stores.includes(storeId)) continue;
        used.add(status.trim());
    }
    return [...used];
}

// The list is reused for the rest of the current task (filtering asks once per
// item), then rebuilt, so status edits and newly loaded items show up next time.
let cachedStatuses = null;

/** The active store's full status list (see buildStoreStatuses). */
export function getStoreStatuses() {
    if (cachedStatuses) return cachedStatuses;
    const store = activeStore();
    cachedStatuses = buildStoreStatuses({ configured: readStatusConfig(storeDetails(store) || {}), used: usedStatuses(store?.id) });
    setTimeout(() => { cachedStatuses = null; }, 0);
    return cachedStatuses;
}

/** Whether items with `status` are listed with the available items in this store. */
export function isStatusAvailableInStore(status) {
    return statusCountsAsAvailable(status, getStoreStatuses());
}

/**
 * Rebuild the Status filter for the active store: Available, Show All, every
 * status the store shows to shoppers, then Collab Ideas. The current choice is
 * kept; a choice that no longer exists falls back to Available.
 */
export function refreshStatusFilterOptions(preferredValue) {
    const select = typeof document !== 'undefined' && document.getElementById('status-filter');
    if (!select) return;
    const wanted = preferredValue ?? select.value;
    const statuses = getStoreStatuses().filter(entry => entry.name !== 'Available' && !entry.hidden);
    const options = [
        ['Available', 'Available'],
        ['all', 'Show All'],
        ...statuses.map(entry => [entry.name, entry.name]),
        [PUBLIC_IDEA, '💡 Collab Ideas'],
    ];
    select.replaceChildren(...options.map(([value, label]) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        return option;
    }));
    select.value = options.some(([value]) => value === wanted) ? wanted : 'Available';
}

/**
 * Add a status to the active store's list (store publishers, live site only).
 * Returns { ok, name } or { ok: false, error }.
 */
export async function addStoreStatus(name, { available = false } = {}) {
    const clean = cleanStatusName(name);
    if (!clean) return { ok: false, error: 'Use a name of up to 40 characters (not “Public Idea” or “Show All”).' };
    const store = activeStore();
    if (!store) return { ok: false, error: 'No store is open.' };
    if (getStoreStatuses().some(entry => entry.name.toLowerCase() === clean.toLowerCase())) return { ok: true, name: getStoreStatuses().find(entry => entry.name.toLowerCase() === clean.toLowerCase()).name, existed: true };

    const token = localStorage.getItem('jwt');
    if (!token) return { ok: false, error: 'Sign in as a store publisher to add a status.' };
    const send = async baseline => {
        const list = buildStoreStatuses({ configured: baseline, used: usedStatuses(store.id) });
        list.push({ name: clean, available, hidden: false, configurable: true, added: true });
        const response = await fetch('/api/store-settings', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ storeId: store.id, changes: { [CONFIG_KEY]: statusConfigFromList(list) }, baseline: { [CONFIG_KEY]: baseline } }),
        });
        return { response, data: await response.json().catch(() => null) };
    };

    try {
        let { response, data } = await send(readStatusConfig(storeDetails(store) || {}));
        // Someone else changed the list meanwhile: add to their latest version.
        if (response.status === 409 && Array.isArray(data?.values?.[CONFIG_KEY])) ({ response, data } = await send(data.values[CONFIG_KEY]));
        if (!response.ok) return { ok: false, error: data?.error || 'The status could not be added.' };
        const saved = data?.values?.[CONFIG_KEY];
        if (Array.isArray(saved)) {
            const details = storeDetails(store) || {};
            let node = details;
            for (const key of STATUS_CONFIG_PATH.slice(0, -1)) node = node[key] = node[key] && typeof node[key] === 'object' ? node[key] : {};
            node[STATUS_CONFIG_PATH[STATUS_CONFIG_PATH.length - 1]] = saved;
            store.fields['Store Details json'] = JSON.stringify(details, null, 2);
        }
        cachedStatuses = null;
        refreshStatusFilterOptions();
        return { ok: true, name: clean };
    } catch {
        return { ok: false, error: 'Could not connect. Check your connection and try again.' };
    }
}

// Display groups for sorting: 0 = available now (and items with no availability
// status, such as plan ideas), 1 = coming up (Coming Soon, Returning Soon and any
// other status that isn't available), 2 = not available (Sold Out, Unavailable).
const LAST_GROUP_STATUSES = new Set(['sold out', 'unavailable']);

export function statusSortGroup(record) {
    const status = record?.fields?.Status;
    if (typeof status !== 'string' || !status.trim() || status === PUBLIC_IDEA || (record.isPublicIdea && record.catalogStatus !== 'published')) return 0;
    if (isStatusAvailableInStore(status)) return 0;
    return LAST_GROUP_STATUSES.has(status.trim().toLowerCase()) ? 2 : 1;
}

/**
 * Stable-sort already ordered items into status groups: available first, then
 * coming up, then not available, keeping each group's existing order.
 */
export function orderByStatusGroup(items) {
    return items
        .map((item, index) => ({ item, index, group: statusSortGroup(item) }))
        .sort((a, b) => (a.group - b.group) || (a.index - b.index))
        .map(entry => entry.item);
}

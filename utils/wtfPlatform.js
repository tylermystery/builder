// Client for the platform ("WTF") shop directory: /api/wtf-platform.
//
// Holds the directory (non-active shop statuses and items that link to an
// entire store) and whether the signed-in user is a WTF publisher. Every read is
// best-effort: when the directory cannot be loaded, every shop reads as active
// and nothing links to a store, which is how the app behaved before.
import { state } from '../state.js';

const BASE = '/api/wtf-platform';
let directory = { statuses: {}, links: [], isWtfPublisher: false, canEdit: false };
let loading = null;
let loadedToken = undefined;

function authHeaders(json = false) {
    const token = localStorage.getItem('jwt');
    return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

export function loadWtfDirectory({ force = false } = {}) {
    const token = localStorage.getItem('jwt') || null;
    if (loading && !force && loadedToken === token) return loading;
    loadedToken = token;
    loading = fetch(`${BASE}?view=directory`, { headers: authHeaders() })
        .then(response => (response.ok ? response.json() : null))
        .then(data => {
            if (data && typeof data === 'object') {
                directory = {
                    statuses: data.statuses && typeof data.statuses === 'object' ? data.statuses : {},
                    links: Array.isArray(data.links) ? data.links : [],
                    isWtfPublisher: data.isWtfPublisher === true,
                    canEdit: data.canEdit === true,
                };
            }
            return directory;
        })
        .catch(() => directory);
    return loading;
}

export function getWtfDirectory() {
    return directory;
}

export function isWtfPublisher() {
    return directory.isWtfPublisher === true && !!state.session?.user?.isAuthenticated;
}

export function storeStatus(storeId) {
    return directory.statuses[storeId] || 'active';
}

// The store an item stands for, or null. Escalated items are linked explicitly;
// a curated item filed under the "Stores" category that carries a shop's exact
// name (how shops already appear inside other shops) links to that shop too.
export function storeLinkedToRecord(record) {
    if (!record?.id) return null;
    const stores = state.stores?.all || [];
    const keys = [record.id, record.publicItemId != null ? `public-${record.publicItemId}` : null].filter(Boolean);
    const link = directory.links.find(entry => keys.includes(entry.itemKey));
    let store = link ? stores.find(s => s.id === link.storeId) : null;
    if (!store && link) return { id: link.storeId, name: record.fields?.Name || 'this shop', status: storeStatus(link.storeId) };
    if (!store && typeof record.id === 'string' && record.id.startsWith('rec')) {
        const categories = String(record.fields?.Categories || '').split(',').map(c => c.trim().toLowerCase());
        const name = String(record.fields?.Name || '').trim();
        if (name && categories.includes('stores')) store = stores.find(s => s.fields?.Name?.trim() === name) || null;
    }
    if (!store || store.id === state.ui?.activeShopId) return null;
    const status = storeStatus(store.id);
    if (status === 'removed' || ((status === 'archived' || status === 'draft') && !isWtfPublisher())) return null;
    return { id: store.id, name: store.fields?.Name || 'this shop', status };
}

async function post(body) {
    if (!localStorage.getItem('jwt')) return { ok: false, error: 'Sign in to manage shops.' };
    try {
        const response = await fetch(BASE, { method: 'POST', headers: authHeaders(true), body: JSON.stringify(body) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) return { ok: false, error: data.error || 'Something went wrong. Please try again.', data };
        return { ok: true, data };
    } catch {
        return { ok: false, error: 'Network error. Please try again.' };
    }
}

export async function setStoreStatus(storeId, status) {
    const result = await post({ action: 'set-store-status', storeId, status });
    if (result.ok) {
        if (status === 'active') delete directory.statuses[storeId];
        else directory.statuses[storeId] = status;
    }
    return result;
}

// Platform publishers: { ok, publishers } or { ok: false, error }.
export async function getWtfPublishers() {
    try {
        const response = await fetch(`${BASE}?view=publishers`, { headers: authHeaders() });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !Array.isArray(data.publishers)) return { ok: false, error: data.error || 'Platform publishers could not be loaded.' };
        return { ok: true, publishers: data.publishers };
    } catch {
        return { ok: false, error: 'Network error. Please try again.' };
    }
}

export async function changeWtfPublisher(action, email) {
    const result = await post({ action: action === 'add' ? 'add-publisher' : 'remove-publisher', email });
    return result.ok ? { ok: true, publishers: result.data.publishers } : result;
}

export async function escalateItemToStore(record, sourceStoreId) {
    const itemKey = record.publicItemId != null ? `public-${record.publicItemId}` : record.id;
    const result = await post({
        action: 'escalate',
        itemKey,
        name: record.fields?.Name || '',
        description: record.fields?.Description || '',
        sourceStoreId: sourceStoreId || null,
        authorId: record.publicAuthorId || null,
    });
    if (result.ok) {
        const { storeId, name } = result.data;
        directory.statuses[storeId] = 'draft';
        directory.links.push({ itemKey, storeId });
        const stores = state.stores?.all;
        if (Array.isArray(stores) && !stores.some(s => s.id === storeId)) stores.push({ id: storeId, fields: { Name: name } });
    }
    return result;
}

export async function getTaskCatalogItem(taskId) {
    if (!localStorage.getItem('jwt')) return null;
    try {
        const response = await fetch(`${BASE}?view=task-item&taskId=${encodeURIComponent(taskId)}`, { headers: authHeaders() });
        if (!response.ok) return null;
        return (await response.json()).item || null;
    } catch {
        return null;
    }
}

if (typeof window !== 'undefined') {
    // Sign-in changes who is a WTF publisher.
    window.addEventListener('public-catalog-refresh', () => loadWtfDirectory({ force: true }));
}

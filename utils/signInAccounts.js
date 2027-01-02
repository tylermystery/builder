// Accounts signed in on this device, for the account picker.
//
// Each entry keeps the account's own sign-in token, so switching between
// accounts that are still signed in is instant. Signing out of an account
// clears its token but keeps it listed (as "signed out") so it can be picked
// again; "Remove" forgets it from this device entirely.
const KEY = 'wtf.accounts';
const MAX_ACCOUNTS = 8;

function decodeToken(token) {
    try {
        const part = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const json = new TextDecoder().decode(Uint8Array.from(atob(part), c => c.charCodeAt(0)));
        return JSON.parse(json);
    } catch {
        return null;
    }
}

export function tokenIsValid(token, now = Date.now()) {
    const payload = token ? decodeToken(token) : null;
    return !!payload && typeof payload.exp === 'number' && payload.exp * 1000 > now;
}

export function readAccounts(storage = localStorage) {
    let list;
    try { list = JSON.parse(storage.getItem(KEY) || '[]'); } catch { list = []; }
    if (!Array.isArray(list)) return [];
    return list
        .filter(a => a && typeof a.id === 'string' && typeof a.email === 'string')
        .map(a => ({ ...a, token: tokenIsValid(a.token) ? a.token : null }))
        .sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0));
}

function write(list, storage) {
    try { storage.setItem(KEY, JSON.stringify(list.slice(0, MAX_ACCOUNTS))); } catch { /* storage full or blocked */ }
}

/** `phone`: its last digits, for an account that signs in by text and may have no email. */
export function rememberAccount({ id, email, phone, name, token }, storage = localStorage) {
    if (!id || !(email || phone || name)) return;
    const before = readAccounts(storage);
    phone ||= before.find(a => a.id === id)?.phone;
    const list = before.filter(a => a.id !== id);
    list.unshift({ id, email: email || '', ...(phone && { phone }), name: name || (email || '').split('@')[0], token: tokenIsValid(token) ? token : null, lastUsed: Date.now() });
    write(list, storage);
}

// Adds the token currently in use (from before accounts were tracked).
export function rememberTokenAccount(token, storage = localStorage) {
    const payload = tokenIsValid(token) ? decodeToken(token) : null;
    if (!payload?.userId || !(payload.email || payload.name)) return;
    if (readAccounts(storage).some(a => a.id === payload.userId && a.token === token)) return;
    const existing = readAccounts(storage).find(a => a.id === payload.userId);
    const list = readAccounts(storage).filter(a => a.id !== payload.userId);
    list.unshift({ id: payload.userId, email: payload.email || '', ...(existing?.phone && { phone: existing.phone }), name: payload.name || payload.email.split('@')[0], token, lastUsed: existing?.lastUsed || Date.now() });
    write(list, storage);
}

/** What tells an account apart from another with the same name. */
export const contactOf = account => account.email || account.phone || 'No email';

export function signOutAccount(id, storage = localStorage) {
    write(readAccounts(storage).map(a => (a.id === id ? { ...a, token: null } : a)), storage);
}

export function removeAccount(id, storage = localStorage) {
    write(readAccounts(storage).filter(a => a.id !== id), storage);
}

export function touchAccount(id, storage = localStorage) {
    write(readAccounts(storage).map(a => (a.id === id ? { ...a, lastUsed: Date.now() } : a)), storage);
}

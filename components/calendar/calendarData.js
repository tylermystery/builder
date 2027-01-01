// What the calendar reads and saves. Signed in, everything comes from /api/my-calendar. Signed out, there
// are only the public events of the store that is open.
import { state } from '../../state.js';
import * as api from '../../api.js';
import { planWriteFetch } from '../../utils/planWriteFetch.js';
import { ALL_STORES, DEFAULT_PREFS, dayOf, eventTimes } from '../../utils/calendarEntries.mjs';

const token = () => { try { return localStorage.getItem('jwt'); } catch { return null; } };
export const isSignedIn = () => !!token();

async function request(method, body) {
    const response = await fetch('/api/my-calendar', { method, headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw Object.assign(new Error(data?.error || 'Your calendar is unavailable right now. Please try again.'), { status: response.status });
    return data;
}

/** The open store's public events, as entries. `ready` is false while the catalog loads. */
export function publicCalendar() {
    const entries = (state.records?.all || []).filter(({ fields }) => fields?.['Item Type'] === 'Event' && dayOf(fields.Date)).map(({ id, fields }) => ({
        kind: 'store', id, itemId: id, title: fields.Name || 'Event', date: dayOf(fields.Date), ...eventTimes({ start: fields.Start_time, end: fields.End_time, time: fields.Time, duration: fields.Duration }),
        planId: null, planName: '', storeId: fields.Stores?.[0] || null, storeIds: fields.Stores || [], storeName: '', where: '', answer: null
    }));
    return { entries, plans: [], stores: [], prefs: { ...DEFAULT_PREFS, publicStores: [ALL_STORES] }, link: null, signedOut: true, ready: !!state.records?.all?.length };
}

export const loadCalendar = () => request('GET');
export const savePrefs = prefs => request('PUT', { prefs }).then(data => data.prefs);
export const changeLink = link => request('PUT', { link }).then(data => data.link);

/** Change a task's date or status, in the open plan or any other. Throws when it isn't saved. */
export async function saveTask(entry, fields) {
    if (entry.planId === state.session?.id) {
        const saved = await api.updateTask(entry.id, fields).catch(() => null);
        if (!saved) throw new Error('That couldn’t be saved. Please try again.');
        window.dispatchEvent(new CustomEvent('task-updated-in-chat', { detail: { taskId: entry.id, task: saved } }));
        return;
    }
    const response = await planWriteFetch(`https://api.airtable.com/v0/plans/Tasks/${entry.id}`, { method: 'PATCH', body: JSON.stringify({ fields }) }).catch(() => null);
    if (!response?.ok) throw new Error(response?.status === 403 ? 'You can’t change tasks on this one.' : 'That couldn’t be saved. Please try again.');
}

/** The store whose catalog is open, for its "public events" switch. */
export function openStore() {
    const id = state.ui?.activeShopId;
    const store = (state.stores?.all || []).find(one => one.id === id);
    return id && /^rec/.test(id) ? { id, name: store?.fields?.Name || 'this store' } : null;
}

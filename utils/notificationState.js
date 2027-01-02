// What this person, and the others on the open plan, hear about its chats (/api/notifications), for the
// chats to show. Announces 'notification-settings-changed' on window. Rules: notificationRules.mjs.
import { state } from '../state.js';
import { digestFor, mentionedIds, tellNow } from './notificationRules.mjs';

const token = () => { try { return localStorage.getItem('jwt'); } catch { return null; } };
export const canChooseNotifications = () => !!(state.session?.user?.isAuthenticated && state.session.user.id && token());

export async function notificationsRequest(method, body, query) {
    const response = await fetch(`/api/notifications${query ? `?${new URLSearchParams(query)}` : ''}`, {
        method, headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) })
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || 'Notification settings are unavailable right now. Please try again.');
    return data;
}

let data = null, key = null, asked = 0;
const keyNow = () => (canChooseNotifications() && state.session?.id ? `${state.session.user.id} ${state.session.id}` : null);
/** The answer for the open plan and person, or null while there is none. */
export const planNotifications = () => (data && key === keyNow() ? data : null);

/** Reads it again. Keeps what is there when that fails. */
export async function loadPlanNotifications() {
    const wanted = keyNow();
    if (!wanted) { data = key = null; return null; }
    const ask = ++asked;
    try {
        const found = await notificationsRequest('GET', null, { plan: state.session.id });
        if (ask !== asked || wanted !== keyNow()) return null;
        const same = key === wanted && JSON.stringify(found) === JSON.stringify(data);
        data = found;
        key = wanted;
        if (!same) window.dispatchEvent(new CustomEvent('notification-settings-changed'));
        return found;
    } catch (error) {
        console.warn('[Notifications]', error.message);
        return null;
    }
}

/** Who sees how others are told, can mention them and can mark messages urgent: those who work on the plan. */
export const seesPlanNotices = () => !!planNotifications()?.plan?.works;
export const planPeople = () => planNotifications()?.people || [];
export const isUrgentMessage = id => !!planNotifications()?.urgent?.includes(id);
/** 'email' or 'text' when a message was sent from there. */
export const sentVia = id => planNotifications()?.via?.[id] || null;

/**
 * Who would hear about a message, and when.
 * @param {{ chatId?: string, isReply?: boolean, writers?: Set<string>, text?: string, urgent?: boolean, senderId?: string, guestsSee?: boolean }} about
 * @returns {{ now: object[], daily: object[], weekly: object[], app: object[] }} people by when they hear
 */
export function whoHears({ chatId = null, isReply = false, writers = new Set(), text = '', urgent = false, senderId = null, guestsSee = false } = {}) {
    const groups = { now: [], daily: [], weekly: [], app: [] };
    const people = planPeople();
    const mentioned = text.includes('@') ? mentionedIds(text, people) : new Set();
    for (const person of people) {
        if (person.id === senderId || (person.guest && !guestsSee)) continue;
        const here = person.chats?.[chatId];
        const choice = { when: (here || person).when, from: here?.chosenHere ? 'thread' : '' };
        const direct = urgent || mentioned.has(person.id);
        groups[tellNow(choice, { direct, isReply, isWriter: writers.has(person.id) }) ? 'now' : digestFor(choice, { direct }) || 'app'].push(person);
    }
    return groups;
}

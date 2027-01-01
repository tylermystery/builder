// Private messages between two people: the shape of a conversation and what may be done with it, without
// storage or requests. See direct-messages.mjs.
//
// A conversation: { people: { id: name }, messages, pages, read: { id: time }, blocked: [id] }
// A message: { id, from, text, at, plan?, planName?, item?, edited?, deleted? }
import { getPlanTeam } from './plan-team.mjs';

export const MOST_TEXT = 4000;
export const PAGE = 200;          // messages moved to an older page at a time
export const MOST_A_MINUTE = 30;
const MINUTE = 60 * 1000;

const messageId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const itemId = /^[\w:.-]{1,200}$/;

export const pairKey = (a, b) => `pair/${[a, b].sort().join('_')}`;
export const pageKey = (a, b, page) => `old/${[a, b].sort().join('_')}/${page}`;
export const inboxKey = id => `inbox/${id}`;

/** What someone wants to send, or null when it can't be. */
export function cleanMessage({ id, text, item } = {}) {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!messageId.test(id || '') || !clean || clean.length > MOST_TEXT) return null;
    return { id, text: clean, ...(itemId.test(item || '') && { item }) };
}

/**
 * Whether two people may start writing to each other on a plan: both are on it, and at least one is a host.
 * Guests can write to the hosts, and not to each other.
 * @param {(id: string) => Promise<string>} roleOf 'owner' | 'editor' | 'guest' | 'open'
 */
export async function mayMeetOn(plan, ids, roleOf) {
    const { members, creatorId } = getPlanTeam(plan);
    let left = [];
    try { left = JSON.parse(plan.fields?.['Items with Variations'] || '{}')?.leftCollaborators || []; } catch { /* unreadable plan data names no one */ }
    const roles = await Promise.all(ids.map(roleOf));
    const isHost = role => role === 'owner' || role === 'editor';
    const isOn = ids.map((id, index) => isHost(roles[index]) || ((members.includes(id) || creatorId === id) && ![].concat(left).includes(id)));
    return isOn.every(Boolean) && roles.some(isHost);
}

export const unreadFor = (conversation, id) => (conversation?.messages || []).filter(message => message.from !== id && !message.deleted && message.at > (conversation.read?.[id] || '')).length;

/** Whether the person who sends has been blocked, or has blocked the other. */
export const blockedBetween = conversation => (conversation?.blocked || []).length > 0;

/**
 * The conversation with a message added, or { error, status }. Sending the same id twice adds it once.
 * Once there are two pages' worth, the older page is returned as `old` to be kept apart.
 */
export function addMessage(conversation, { from, to, names, message, plan, at }) {
    const now = conversation || { people: {}, messages: [], pages: 0, read: {}, blocked: [] };
    const same = now.messages.find(({ id }) => id === message.id);
    if (same) return same.from === from ? { conversation: now, message: same, again: true } : { error: 'That message can’t be sent.', status: 400 };
    if (blockedBetween(now)) return { error: now.blocked.includes(from) ? 'You blocked this person. Unblock them to write.' : 'This person isn’t taking private messages from you.', status: 403 };
    const since = new Date(Date.parse(at) - MINUTE).toISOString();
    if (now.messages.filter(one => one.from === from && one.at > since).length >= MOST_A_MINUTE) return { error: 'That’s a lot of messages at once. Wait a minute, then try again.', status: 429 };
    const added = { id: message.id, from, text: message.text, at, ...(plan && { plan: plan.id, planName: plan.name }), ...(plan && message.item && { item: message.item }) };
    const messages = [...now.messages, added];
    const next = { ...now, people: { ...now.people, [to]: names[to] || now.people[to] || 'Someone', [from]: names[from] || now.people[from] || 'Someone' }, messages, read: { ...now.read, [from]: at } };
    if (messages.length < PAGE * 2) return { conversation: next, message: added };
    return { conversation: { ...next, messages: messages.slice(PAGE), pages: now.pages + 1 }, message: added, old: { page: now.pages + 1, messages: messages.slice(0, PAGE) } };
}

/** Change or take back your own message. Returns the conversation, or null when it isn't yours or isn't there. */
export function changeMessage(conversation, { from, id, text }) {
    const at = conversation?.messages.findIndex(message => message.id === id && message.from === from && !message.deleted) ?? -1;
    if (at < 0) return null;
    const messages = [...conversation.messages];
    const { text: _, edited: __, ...kept } = messages[at];
    messages[at] = text === null ? { ...kept, text: '', deleted: true } : { ...messages[at], text, edited: true };
    return { ...conversation, messages };
}

/** One line of the list of conversations. */
export function summaryFor(conversation, me, other) {
    const last = conversation.messages.at(-1);
    return {
        id: other, name: conversation.people[other] || 'Someone', unread: unreadFor(conversation, me), blocked: conversation.blocked.includes(me),
        last: last ? { from: last.from, at: last.at, text: last.deleted ? '' : last.text.slice(0, 140), deleted: !!last.deleted, planName: last.planName || null } : null
    };
}

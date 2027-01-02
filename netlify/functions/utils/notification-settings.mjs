// Everyone's notification choices, and plans', stores' and the platform's defaults (rules: utils/notificationRules.mjs).
//
// Kept in Blobs (`notifications`), which every release shares, like phone numbers and private messages:
//   person/<user>   { account: { when, by, legacy }, tasks: { remind: 'on' | 'off', text: { at, said } }, plans: { <plan>: { when, by, threads: { <chat>: { when, by } } } } }
//   read/<user>     { all, plans: { <plan>: at }, chats: { <plan>: { <chat>: at } }, seen: { <plan>: at } }
//                   how far they have read: everything, a plan, one chat; `seen` is for a plan's changes
//   plan/<plan>     { when, urgent: [message], via: { <message>: 'email' | 'text' } }
//   store/<store>   { when }      platform   { when }
import { connectLambda, getStore } from 'netlify-blobs-conditional';
import { LEGACY, isBy, isWhen, mentionedIds, resolveChoice, toLegacy } from '../../../utils/notificationRules.mjs';
import { sharedRecords } from './shared-record.mjs';

let consistency = 'strong';
export const notificationRecords = sharedRecords('notifications', () => getStore({ name: 'notifications', consistency }));
/** Functions in the older `handler` format have to pass their event before they can reach Blobs. */
export function connectNotifications(event) {
    if (!event?.blobs) return;
    connectLambda(event);
    consistency = 'eventual';
}
export const personKey = id => `person/${id}`;
export const readKey = id => `read/${id}`;
export const planKey = id => `plan/${id}`;
export const storeKey = id => `store/${id}`;
export const PLATFORM = 'platform';
const MOST_MARKS = 3000;

/** The older setting was changed since (by an earlier release, or by hand): then that is what counts. */
const current = (account, frequency) => (account && (account.legacy || null) === (frequency || null) ? account : null);

/** Reads all that decides who hears what on a plan. What can't be read counts as not chosen, so people still hear by the older setting. */
export async function readSettings({ planId, storeId, userIds = [] }, records = notificationRecords) {
    const read = async key => {
        try { return await records.read(key); } catch (error) { console.error(`notifications: could not read ${key.split('/')[0]}:`, error?.message || error); return null; }
    };
    const [plan, store, platform, ...people] = await Promise.all([planId ? read(planKey(planId)) : null, storeId ? read(storeKey(storeId)) : null, read(PLATFORM), ...userIds.map(id => read(personKey(id)))]);
    const byId = new Map(userIds.map((id, index) => [id, people[index]]));
    return {
        planDefault: plan?.when || null, storeDefault: store?.when || null, platformDefault: platform?.when || null,
        urgent: new Set(plan?.urgent || []), via: plan?.via || {}, people: byId,
        /** What counts for this person: in general, on this plan, or in one of its chats. */
        choice(user, { threadId = null, texts = false, general = false } = {}) {
            const mine = byId.get(user.id);
            const frequency = user.fields?.NotificationFrequency;
            const here = general ? null : mine?.plans?.[planId];
            return resolveChoice({ thread: here?.threads?.[threadId], plan: here, account: current(mine?.account, frequency), frequency, texts,
                planDefault: plan?.when, storeDefault: store?.when, platformDefault: platform?.when });
        },
        account: user => current(byId.get(user.id)?.account, user.fields?.NotificationFrequency)
    };
}

/**
 * Reminders before someone's tasks are due: { on, text }. On unless they turned them, or everything by email, off.
 * `text`: they also agreed to get these by text, which signing up for chats doesn't cover.
 */
export const taskReminders = (person, { when }) => ({ on: person?.tasks?.remind ? person.tasks.remind === 'on' : when !== 'app', text: Boolean(person?.tasks?.text?.at) });
/** Saves `remind` (true or false) or `text` (what they agreed to, or null). What isn't given stays. */
export const saveTaskReminders = (userId, { remind, text }, records = notificationRecords) => records.change(personKey(userId), record => ({ ...record, tasks: {
    ...record?.tasks, ...(remind !== undefined && { remind: remind ? 'on' : 'off' }), ...(text !== undefined && { text: text ? { at: new Date().toISOString(), said: text } : null })
} }));

/** People on the plan as mentionsIn() wants them. */
export const namesOf = users => users.map(user => ({ id: user.id, name: user.fields?.Name || '' }));
/** Who a message is aimed at: whoever it mentions, or everyone when it is urgent. */
export function aimedAt(message, users, urgent) {
    return urgent.has(message.id) ? new Set(users.map(user => user.id)) : mentionedIds(message.fields.Content, namesOf(users));
}

const clean = ({ when, by }) => ({ ...(isWhen(when) && { when }), ...(isBy(by) && { by }) });

/** Saves the person's own choice for a plan or one chat. Nothing chosen means: as set one level up. */
export function savePlanChoice(userId, { planId, threadId, when, by }, records = notificationRecords) {
    return records.change(personKey(userId), record => {
        const plans = { ...record?.plans };
        const { threads = {}, ...own } = plans[planId] || {};
        const next = { ...threads };
        const chosen = clean({ when, by });
        if (threadId) { delete next[threadId]; if (Object.keys(chosen).length) next[threadId] = chosen; }
        const plan = { ...(threadId ? own : chosen), ...(Object.keys(next).length && { threads: next }) };
        delete plans[planId];
        if (Object.keys(plan).length) plans[planId] = plan;
        return { ...record, plans };
    });
}

/** Saves the general choice here and, for older code, in Airtable. `saveLegacy(value)` gets 'Real-Time', 'Digest', 'None' or null. */
export async function saveAccountChoice(userId, { when, by, frequency }, saveLegacy, records = notificationRecords) {
    const chosen = clean({ when, by });
    // Only how was chosen: when stays as it was, also when it was the older setting.
    const legacy = chosen.when ? toLegacy(chosen.when) : when === null ? null : LEGACY[frequency] ? frequency : null;
    if (legacy !== (frequency || null)) await saveLegacy(legacy);
    return records.change(personKey(userId), record => {
        const before = current(record?.account, frequency);
        const account = { ...(when === undefined && isWhen(before?.when) && { when: before.when }), ...(by === undefined && isBy(before?.by) && { by: before.by }), ...chosen, legacy };
        return { ...record, account };
    });
}

export const saveDefault = (key, when, records = notificationRecords) => records.change(key, record => {
    const { when: before, ...rest } = record || {};
    return isWhen(when) ? { ...rest, when } : rest;
});

export const markUrgent = (planId, messageId, records = notificationRecords) => records.change(planKey(planId), record =>
    record?.urgent?.includes(messageId) ? undefined : { ...record, urgent: [...(record?.urgent || []), messageId].slice(-MOST_MARKS) });
export const markVia = (planId, messageId, via, records = notificationRecords) => records.change(planKey(planId), record =>
    record?.via?.[messageId] ? undefined : { ...record, via: Object.fromEntries([...Object.entries(record?.via || {}), [messageId, via]].slice(-MOST_MARKS)) });

// What was read. A chat is read up to a moment; what is written after it is new again.
const KEEP_CHATS_MS = 31 * 24 * 60 * 60 * 1000; // nothing older is ever listed as new
const ms = at => Date.parse(at) || 0;
/** Without what is too old to matter, or is covered by reading the whole plan or everything. */
function tidyChats(chats, record, now) {
    const kept = {};
    for (const [plan, read] of Object.entries(chats || {})) {
        const from = Math.max(now - KEEP_CHATS_MS, ms(record.all), ms(record.plans?.[plan]));
        const left = Object.entries(read).filter(([, at]) => ms(at) > from);
        if (left.length) kept[plan] = Object.fromEntries(left);
    }
    return kept;
}
const upTo = (at, now) => new Date(Math.min(now, ms(at) || now)).toISOString();
const later = (a, b) => (ms(a) > ms(b) ? a : b);

/** They have read all of a plan, or everything, up to `at`. */
export const markRead = (userId, planId, at, records = notificationRecords, now = Date.now()) => records.change(readKey(userId), record => {
    const next = { ...record };
    const until = upTo(at, now);
    if (planId) next.plans = { ...record?.plans, [planId]: later(record?.plans?.[planId], until) };
    else {
        next.all = later(record?.all, until);
        for (const key of ['plans', 'seen']) next[key] = Object.fromEntries(Object.entries(record?.[key] || {}).filter(([, each]) => ms(each) > ms(next.all)));
    }
    return { ...next, chats: tidyChats(record?.chats, next, now) };
});
/** They have read these chats of a plan: [{ id, at }]. */
export const markChatsRead = (userId, planId, chats, records = notificationRecords, now = Date.now()) => records.change(readKey(userId), record => {
    const fresh = chats.map(({ id, at }) => [id, upTo(at, now)]).filter(([id, at]) => ms(at) > readUntil(record, planId, id));
    if (!fresh.length) return undefined;
    return { ...record, chats: tidyChats({ ...record?.chats, [planId]: { ...record?.chats?.[planId], ...Object.fromEntries(fresh) } }, record || {}, now) };
});
/** They have seen what changed in a plan. */
export const markSeen = (userId, planId, records = notificationRecords, now = Date.now()) => records.change(readKey(userId), record => ({ ...record, seen: { ...record?.seen, [planId]: new Date(now).toISOString() } }));

/** How far they have read a plan, or one of its chats. */
export const readUntil = (record, planId, chatId = null) => Math.max(ms(record?.all), ms(record?.plans?.[planId]), chatId ? ms(record?.chats?.[planId]?.[chatId]) : 0);
export const seenUntil = (record, planId) => Math.max(readUntil(record, planId), ms(record?.seen?.[planId]));
/** Answering in the app means having read the chat up to there. Answers from an email or a text don't: those say themselves what was read (chat-reply.mjs). */
export function answeredUntil(messages, userId, via, chatOf) {
    const until = new Map();
    for (const message of messages) {
        if (message.fields.SenderID !== userId || via?.[message.id]) continue;
        const chat = chatOf(message);
        until.set(chat, Math.max(until.get(chat) || 0, ms(message.createdTime)));
    }
    return until;
}

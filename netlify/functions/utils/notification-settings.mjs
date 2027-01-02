// Everyone's notification choices, and plans', stores' and the platform's defaults (rules: utils/notificationRules.mjs).
//
// Kept in Blobs (`notifications`), which every release shares, like phone numbers and private messages:
//   person/<user>   { account: { when, by, legacy }, plans: { <plan>: { when, by, threads: { <chat>: { when, by } } } } }
//   read/<user>     { all, plans: { <plan>: when they last read its chats } }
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

/** They have read a plan's chats, or everything. */
export const markRead = (userId, planId, at = new Date().toISOString(), records = notificationRecords) => records.change(readKey(userId), record =>
    planId ? { ...record, plans: { ...record?.plans, [planId]: at } } : { all: at, plans: {} });
export const readUntil = (record, planId) => Math.max(Date.parse(record?.all) || 0, Date.parse(record?.plans?.[planId]) || 0);

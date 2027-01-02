// /api/notifications: when and how the signed-in person hears about chats, and the defaults for those who never chose.
//
//   GET ?plan=ID&store=ID     everything the settings window and the chats show; both are optional
//   PUT { scope, ... }        scope 'account' | 'plan' | 'thread' { plan, thread, when, by }: their own choice,
//                             null for "as set one level up"; `keep: true` changes only how, for 'account'
//                             scope 'tasks' { remind | text }: reminders before their tasks are due, and whether by text too
//                             scope 'plan-default' | 'store-default' | 'platform-default' { plan, store, when }
//   POST { urgent: messageId }   mark a message you just sent as urgent, before it is announced (not guests)
//   POST { read: planId, at }    you have read the plan, up to then; { read: 'all', at } everything;
//                                { read: { plan, chats: [{ id, at }] } } only these chats
//   POST { seen: planId }        you have seen what changed in the plan
//
// People who work on a plan see when each of them is told about its chats, and how replies came in. Nobody
// but the person sees whether that is by email or text. Guests see only their own.
import roster from './utils/plan-email-invites.mjs';
import { airtable, loadUser, saveFrequency } from './email-updates.mjs';
import { markAsked } from './utils/email-updates.mjs';
import { PLATFORM, markChatsRead, markRead, markSeen, markUrgent, notificationRecords, planKey, readSettings, saveAccountChoice, saveDefault, savePlanChoice, saveTaskReminders, storeKey, taskReminders } from './utils/notification-settings.mjs';
import newMessage from './utils/new-message.js';
import { TASK_CONSENT, getsTexts, personKey as textKey, textRecords, textsReady } from './utils/phone-texts.mjs';
import { readGuestIds, readPlan, readPlanRole } from './utils/plan-guests.mjs';
import { signalPeople } from './utils/user-signal.mjs';
import { directoryAccess, isWtfPublisher } from './utils/wtf-directory.mjs';
import { isBy, isWhen } from '../../utils/notificationRules.mjs';

const { getActor, getPlanTeam, isRecordId } = roster;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const MOST_CHATS = 100;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

async function readRecords(table, ids, fields) {
    if (!ids.length) return [];
    const query = new URLSearchParams({ filterByFormula: `OR(${ids.map(id => `RECORD_ID()='${id}'`).join(',')})` });
    for (const field of fields) query.append('fields[]', field);
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${table}?${query}`, { headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` }, signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`Could not read ${table} (${response.status})`);
    return (await response.json()).records;
}

export const live = {
    authenticate: getActor, loadUser, loadPlan: readPlan, readRole: readPlanRole, readGuests: readGuestIds,
    loadUsers: ids => readRecords('Users', ids, ['Name', 'NotificationFrequency']),
    loadStore: async id => (await readRecords('Stores', [id], ['Name', 'PublishPermission']))[0] || null,
    loadMessage: async id => (await readRecords('Messages', [id], ['SenderID', 'SessionID']))[0] || null,
    runsPlatform: actor => isWtfPublisher({ userId: actor.id, email: actor.email }),
    texts: async id => { const on = getsTexts(await textRecords.read(textKey(id))); return { on, ready: on && Boolean(await textsReady()) }; },
    saveFrequency, asked: markAsked, records: notificationRecords, signal: signalPeople,
    // Shops' and the platform's settings are changed on the live site only, like their other settings.
    mayChangeShops: request => directoryAccess(new URL(request.url)) !== 'read-only'
};

export function createNotificationsHandler(overrides = {}) {
    const on = { ...live, ...overrides };

    async function planAccess(actor, planId) {
        if (!isRecordId(planId)) fail(400, 'Choose a plan.');
        const plan = await on.loadPlan(planId);
        if (!plan) fail(404, 'This plan is no longer available.');
        const role = await on.readRole(actor, plan);
        const { members, creatorId, owners } = getPlanTeam(plan);
        return { plan, role, members, works: role === 'owner' || role === 'editor',
            // Older plans have no recorded owner; there, collaborators manage it together.
            manages: role === 'owner' || (role === 'editor' && !creatorId && !owners.length) };
    }
    const publishes = (store, actor) => Boolean(store?.fields?.PublishPermission?.includes(actor.id));

    async function show(actor, request) {
        const query = new URL(request.url).searchParams;
        const planId = query.get('plan'), askedStore = query.get('store');
        if (askedStore && !isRecordId(askedStore)) fail(400, 'Choose a store.');
        const [access, user, texts, runsPlatform] = await Promise.all([planId ? planAccess(actor, planId) : null, on.loadUser(actor.id), on.texts(actor.id), on.runsPlatform(actor).catch(() => false)]);
        if (!user) fail(404, 'This account no longer exists.');
        const onPlan = access?.members.includes(actor.id);
        const storeId = access?.plan.fields?.Stores?.[0] || askedStore || null;
        const ids = access?.works ? access.members : [];
        const [store, others, guests, settings] = await Promise.all([storeId ? on.loadStore(storeId).catch(() => null) : null, on.loadUsers(ids.filter(id => id !== actor.id)), ids.length ? on.readGuests(planId) : [],
            readSettings({ planId, storeId, userIds: [...new Set([actor.id, ...ids])] }, on.records)]);
        const mine = settings.people.get(actor.id);
        const own = mine?.plans?.[planId];
        const told = (person, options) => settings.choice(person, { texts: person.id === actor.id && texts.ready, ...options });
        const maySet = on.mayChangeShops(request);
        // Someone else who gets texts may have no other choice: then every message is texted to them.
        const team = await Promise.all(others.map(async person => ({ person, texts: (await on.texts(person.id).catch(() => null))?.ready || false })));
        const people = ids.length ? [{ person: user, texts: texts.ready }, ...team].filter(({ person }) => ids.includes(person.id)).map(({ person, texts: byText }) => {
            const of = options => { const { when, from } = told(person, { ...options, texts: byText }); return { when, ...(from === 'thread' && { chosenHere: true }) }; };
            const chats = Object.keys(settings.people.get(person.id)?.plans?.[planId]?.threads || {});
            return { id: person.id, name: person.fields?.Name || 'Someone', guest: guests.includes(person.id), ...of(), chats: Object.fromEntries(chats.map(id => [id, of({ threadId: id })])) };
        }) : [];
        const now = told(user, { general: true });
        return {
            account: { mine: settings.account(user) || {}, now, texts, tasks: { ...taskReminders(mine, now), ...(texts.on && { consent: TASK_CONSENT }) } },
            plan: access && { id: planId, name: access.plan.fields?.Name || '', onPlan, works: access.works, mine: own ? { when: own.when, by: own.by } : {}, now: told(user), threads: own?.threads || {},
                default: settings.planDefault, maySetDefault: access.manages },
            store: storeId && store && { id: storeId, name: store.fields?.Name || 'The store', default: settings.storeDefault, maySetDefault: publishes(store, actor) && maySet },
            platform: { default: settings.platformDefault, maySetDefault: runsPlatform && maySet },
            people,
            urgent: access?.works ? [...settings.urgent] : [], via: access?.works ? settings.via : {}
        };
    }

    async function save(actor, { scope, plan: planId, thread, store: storeId, when = null, by = null, keep = false, remind, text } = {}, request) {
        if (scope === 'tasks') {
            if (![remind, text].some(value => typeof value === 'boolean')) fail(400, 'Unsupported change.');
            if (text === true && !(await on.texts(actor.id)).on) fail(400, 'Confirm your number first to get texts.');
            await saveTaskReminders(actor.id, { ...(typeof remind === 'boolean' && { remind }), ...(typeof text === 'boolean' && { text: text ? TASK_CONSENT : null }) }, on.records);
            return { ok: true };
        }
        if (when !== null && !isWhen(when)) fail(400, 'Choose when you want to hear about it.');
        if (by !== null && !isBy(by)) fail(400, 'Choose email, text or both.');
        if (by && by !== 'email' && !(await on.texts(actor.id)).on) fail(400, 'Confirm your number first to get texts.');
        if (scope === 'account') {
            const user = await on.loadUser(actor.id);
            if (!user) fail(404, 'This account no longer exists.');
            await saveAccountChoice(actor.id, { when: keep === true ? undefined : when, by, frequency: user.fields?.NotificationFrequency }, value => on.saveFrequency(actor.id, value), on.records);
            await on.asked(actor.id).catch(error => console.error('notifications: saved, but may ask again:', error?.message || error));
        } else if (scope === 'plan' || scope === 'thread') {
            const { members } = await planAccess(actor, planId);
            if (!members.includes(actor.id)) fail(403, 'Join this plan first.');
            if (scope === 'thread' && !isRecordId(thread)) fail(400, 'Choose a chat.');
            await savePlanChoice(actor.id, { planId, ...(scope === 'thread' && { threadId: thread }), when, by }, on.records);
        } else if (scope === 'plan-default') {
            if (!(await planAccess(actor, planId)).manages) fail(403, 'Only the plan’s owner can change this.');
            await saveDefault(planKey(planId), when, on.records);
        } else if (scope === 'store-default') {
            if (!isRecordId(storeId)) fail(400, 'Choose a store.');
            if (!on.mayChangeShops(request)) fail(403, 'Store settings can only be changed on the live site.');
            if (!publishes(await on.loadStore(storeId), actor)) fail(403, 'Only this store’s publishers can change this.');
            await saveDefault(storeKey(storeId), when, on.records);
        } else if (scope === 'platform-default') {
            if (!on.mayChangeShops(request)) fail(403, 'Platform settings can only be changed on the live site.');
            if (!await on.runsPlatform(actor)) fail(403, 'Only platform publishers can change this.');
            await saveDefault(PLATFORM, when, on.records);
        } else fail(400, 'Unsupported change.');
        return { ok: true };
    }

    async function note(actor, { urgent, read, seen, at } = {}) {
        if (read === 'all' || isRecordId(read)) {
            const until = new Date(Math.min(Date.now(), Date.parse(at) || Date.now())).toISOString();
            await markRead(actor.id, read === 'all' ? null : read, until, on.records);
            await on.signal([actor.id], { read: { ...(read === 'all' ? { all: true } : { plan: read }), at: until } });
            return { ok: true };
        }
        if (read && typeof read === 'object') {
            const chats = (Array.isArray(read.chats) ? read.chats : []).slice(0, MOST_CHATS).filter(chat => isRecordId(chat?.id) && Date.parse(chat.at)).map(chat => ({ id: chat.id, at: new Date(Math.min(Date.now(), Date.parse(chat.at))).toISOString() }));
            if (!isRecordId(read.plan) || !chats.length) fail(400, 'Unsupported change.');
            await markChatsRead(actor.id, read.plan, chats, on.records);
            await on.signal([actor.id], { read: { plan: read.plan, chats } });
            return { ok: true };
        }
        if (isRecordId(seen)) { await markSeen(actor.id, seen, on.records); return { ok: true }; }
        if (!isRecordId(urgent)) fail(400, 'Unsupported change.');
        const message = await on.loadMessage(urgent);
        const planId = message?.fields?.SessionID?.[0];
        // Only right after it was sent: that is when it is announced.
        if (!planId || message.fields.SenderID !== actor.id || !newMessage.isNewMessage(message)) fail(403, 'Only a message you just sent can be marked urgent.');
        if (!(await planAccess(actor, planId)).works) fail(403, 'Guests can’t mark messages urgent.');
        await markUrgent(planId, urgent, on.records);
        return { ok: true };
    }

    return async function notifications(request) {
        if (!['GET', 'PUT', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        try {
            const actor = on.authenticate(request);
            if (!actor) fail(401, 'Sign in to choose how you hear about chats.');
            if (request.method === 'GET') return json(200, await show(actor, request));
            const body = await request.json().catch(() => null) || {};
            return json(200, request.method === 'PUT' ? await save(actor, body, request) : await note(actor, body));
        } catch (error) {
            if (error.status) return json(error.status, { error: error.message });
            console.error('notifications failed:', error?.message || error);
            return json(503, { error: 'Notification settings are unavailable right now. Please try again.' });
        }
    };
}

export default createNotificationsHandler();
export const config = { path: '/api/notifications' };

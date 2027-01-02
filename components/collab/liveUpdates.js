// Live updates: what someone changes in the plan's chats and tasks shows for everyone who
// has the plan open.
//
//   sending    api.js announces every saved change as 'plan-live-change'. Changes are
//              collected for a moment, then sent once over the plan's realtime channel.
//   receiving  each change is checked, put in the shared copy of the messages or tasks, and
//              the views that show it follow, as they do for a change made on this device.
//   catching up after a lost connection, messages and tasks are read again.
//
// Between collaborators these go over a channel guests aren't on (utils/planChannel.js); guests
// are told to read again, and get what is shared with them. What guests send reaches everyone
// who has the plan's link, so what arrives is never trusted
// further than its shape allows. Nothing received here is saved or sent on.
import { state } from '../../state.js';
import { addPlanMessage, updatePlanMessage, setPlanMessageReactions, getPlanMessage, planMessagesLoaded } from '../../utils/openConversations.js';
import { upsertProjectTask, removeProjectTask, getTaskInProject, loadProjectTasks, getProjectTaskLoadState } from '../../utils/projectTasks.js';
import { isTaskRoot } from '../../utils/taskDiscussion.js';
import { noteIncomingChat } from '../chatUnread.js';
import { isPlanGuest } from '../../utils/planAccess.js';
import { GUEST_REFRESH_EVENT } from '../../utils/planChannel.js';

export const LIVE_EVENT = 'client-collab-changes';
const COLLECT_MS = 150;          // also the least time between sends (the channel allows 10 a second)
const MAX_BYTES = 8000;          // the channel allows 10 KB
const MAX_WAITING = 60;          // more than this while offline: ask everyone to read again
const CATCH_UP_GAP_MS = 15 * 1000;
const REFRESH_GAP_MS = 3 * 1000;   // when someone moved or cleared things
const AWAY_MS = 60 * 1000;
const ROLE_SETTLE_MS = 3500;      // the server remembers a role for 3 s (airtable-data.mjs)

const clientId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const channels = new Set();
const seen = new Set();
let deps = { fetchMessages: null, fetchTasks: null, getUserId: () => null };
let waiting = new Map();
let sendTimer = null;
let batchCount = 0;
let recent = [];                 // applied lately, for reads that began before them
let lastRead = 0;
let catchUpTimer = null;
let catchUpAt = 0;
let hiddenAt = 0;
let started = false;

const planId = () => state.session?.id || null;
const openChannel = () => [...channels].find(c => c.subscribed && c.name === `presence-session-${planId()}`) || null;
const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;

// ===== What a change may look like =====

const isId = (v) => typeof v === 'string' && /^rec[\w-]{1,40}$/.test(v);
const isItemId = (v) => typeof v === 'string' && /^[\w:.-]{1,200}$/.test(v);
const isUserId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 200;
const isEmoji = (v) => typeof v === 'string' && v.length > 0 && v.length <= 24 && !/[<>&"'`\w\s]/.test(v);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function cleanReactions(value) {
    if (!isObject(value)) return null;
    const out = {};
    for (const [emoji, users] of Object.entries(value)) {
        if (isEmoji(emoji) && Array.isArray(users)) out[emoji] = [...new Set(users.filter(isUserId))];
    }
    return out;
}

const MESSAGE_FIELDS = {
    Content: (v) => typeof v === 'string',
    IsEdited: (v) => typeof v === 'boolean',
    IsDeleted: (v) => typeof v === 'boolean',
    'Item Link': (v) => v === null || (Array.isArray(v) && v.every(isId)),
    ParentMessageID: (v) => v === null || isId(v)
};

/** A change that is safe to apply to this plan, or null. */
export function cleanChange(change, plan = planId()) {
    if (!isObject(change) || !plan) return null;
    const { type, id } = change;
    if (type === 'refresh') return { type };
    if (type === 'reactions') {
        const reactions = cleanReactions(change.reactions);
        return isId(id) && reactions ? { type, id, reactions } : null;
    }
    if (type === 'item-reactions') {
        if (!isItemId(id) || !isUserId(change.userId) || !Array.isArray(change.emojis)) return null;
        return { type, id, userId: change.userId, emojis: change.emojis.filter(isEmoji) };
    }
    if (type === 'message') {
        const { record } = change;
        const f = record?.fields;
        if (!isId(record?.id) || !isObject(f) || typeof f.Content !== 'string' || !isUserId(f.SenderID) || f.SenderID === 'system') return null;
        if (f.SessionID && ![].concat(f.SessionID).includes(plan)) return null;
        const fields = { SenderID: f.SenderID, Content: f.Content, SessionID: [plan], SenderName: typeof f.SenderName === 'string' ? f.SenderName : 'Anonymous' };
        const time = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null;
        if (time(f.Timestamp)) fields.Timestamp = f.Timestamp;
        if (isId(f.ParentMessageID)) fields.ParentMessageID = f.ParentMessageID;
        if (f['Item Link'] && MESSAGE_FIELDS['Item Link'](f['Item Link'])) fields['Item Link'] = f['Item Link'];
        if (f.MessageType === 'idea') fields.MessageType = 'idea';
        return { type, id: record.id, record: { id: record.id, createdTime: time(record.createdTime) || new Date().toISOString(), fields } };
    }
    if (type === 'message-fields') {
        if (!isId(id) || !isObject(change.fields)) return null;
        const fields = Object.fromEntries(Object.entries(change.fields).filter(([key, v]) => Object.hasOwn(MESSAGE_FIELDS, key) && MESSAGE_FIELDS[key](v)));
        return Object.keys(fields).length ? { type, id, fields } : null;
    }
    if (type === 'task') {
        const { task } = change;
        const f = task?.fields;
        if (!isId(task?.id) || !isObject(f) || !Array.isArray(f.ProjectId) || !f.ProjectId.includes(plan)) return null;
        const text = ['Name', 'Description', 'Status', 'DueDate', 'DueTime', 'Priority'].every(key => f[key] == null || typeof f[key] === 'string');
        const lists = ['LinkedItem', 'Assignee', 'ParentTask'].every(key => f[key] == null || Array.isArray(f[key]) || typeof f[key] === 'string');
        return text && lists ? { type, id: task.id, task: { id: task.id, createdTime: task.createdTime, fields: { ...f } } } : null;
    }
    if (type === 'task-deleted') return isId(id) ? { type, id } : null;
    return null;
}

// ===== Sending =====

function idOf(change) {
    return change.id || change.record?.id || change.task?.id || '';
}

function keyOf(change) {
    if (change.type === 'item-reactions') return `item:${change.id}:${change.userId}`;
    return `${change.type.startsWith('task') ? 'task' : change.type}:${idOf(change)}`;
}

/** Keep a saved change to send. Only the latest state of each thing is sent. */
function queue(change) {
    const plan = planId();
    if (!plan || !change?.type) return;
    if (change.sessionId && change.sessionId !== plan) return; // saved to another plan
    if (change.type === 'task' && !change.task?.fields?.ProjectId?.includes(plan)) return;
    const { sessionId, ...rest } = change;
    void sessionId;
    remember([cleanChange(rest, plan)].filter(Boolean), plan); // a read under way may not have this device's own change either
    const key = keyOf(rest);
    const before = waiting.get(key);
    if (rest.type === 'message-fields' && before?.plan === plan) rest.fields = { ...before.change.fields, ...rest.fields };
    waiting.delete(key); // the order stays the order things were last changed in
    waiting.set(key, { plan, change: rest });
    if (waiting.size > MAX_WAITING) waiting = new Map([['refresh:', { plan, change: { type: 'refresh' } }]]);
    sendTimer ||= setTimeout(send, COLLECT_MS);
}

/** One message's worth; the rest goes a moment later. Waits for the channel when there is none. */
function send() {
    sendTimer = null;
    const plan = planId();
    for (const [key, entry] of waiting) if (entry.plan !== plan) waiting.delete(key);
    const channel = openChannel();
    if (!waiting.size || !channel) return;
    const batch = { sessionId: plan, clientId, batch: `${clientId}-${++batchCount}`, changes: [] };
    const taken = new Map();
    for (const [key, { change }] of waiting) {
        const alone = bytes({ ...batch, changes: [change] }) > MAX_BYTES;
        const next = alone ? { type: 'refresh' } : change; // too long to send: everyone reads it instead
        if (bytes({ ...batch, changes: [...batch.changes, next] }) > MAX_BYTES) break;
        batch.changes.push(next);
        taken.set(key, waiting.get(key));
    }
    let sent = false;
    try { sent = channel.trigger(LIVE_EVENT, batch) !== false; } catch { /* tried again when the channel is back */ }
    if (sent) for (const key of taken.keys()) waiting.delete(key);
    if (sent && waiting.size) sendTimer = setTimeout(send, COLLECT_MS);
}

// ===== Receiving =====

function receive(data) {
    const plan = planId();
    if (!isObject(data) || data.clientId === clientId || !plan || data.sessionId !== plan || !Array.isArray(data.changes)) return;
    // This tab can be on the channel twice (the catalog's chat and the plan view's).
    if (typeof data.batch !== 'string' || seen.has(data.batch)) return;
    seen.add(data.batch);
    if (seen.size > 300) seen.delete(seen.values().next().value);

    const changes = data.changes.slice(0, 200).map(change => cleanChange(change, plan)).filter(Boolean);
    remember(changes, plan);
    let messages = false;
    for (const change of changes) messages = apply(change) || messages;
    if (messages) window.dispatchEvent(new CustomEvent('plan-messages-changed'));
}

/** Apply one change. Returns whether messages (rather than only their reactions) changed. */
function apply(change) {
    const { type, id } = change;
    if (type === 'refresh') { requestCatchUp(300 + Math.random() * 700, REFRESH_GAP_MS); return false; }
    if (type === 'task') { upsertProjectTask(change.task, planId()); return false; }
    if (type === 'task-deleted') { if (getTaskInProject(id, planId())) removeProjectTask(id); return false; }
    if (type === 'item-reactions') {
        const all = state.session.reactions;
        if (!(all instanceof Map)) return false;
        if (!(all.get(id) instanceof Map)) all.set(id, new Map());
        if (change.emojis.length) all.get(id).set(change.userId, new Set(change.emojis));
        else all.get(id).delete(change.userId);
        window.dispatchEvent(new CustomEvent('collab-updated', { detail: { kind: 'item', id } }));
        return false;
    }
    if (type === 'message') {
        const { record } = change;
        if (!isTaskRoot(record.fields.Content) && record.fields.SenderID !== deps.getUserId()) {
            noteIncomingChat({ id: record.id, senderId: record.fields.SenderID, timestamp: record.createdTime });
        }
        if (!planMessagesLoaded() || getPlanMessage(record.id)) return false;
        addPlanMessage(record);
        return true;
    }
    if (!planMessagesLoaded() || !getPlanMessage(id)) return false;
    if (type === 'reactions') { setPlanMessageReactions(id, change.reactions); return false; }
    updatePlanMessage(id, change.fields);
    return true;
}

function remember(changes, plan) {
    const now = Date.now();
    recent = [...recent.filter(entry => now - entry.at < 60 * 1000), ...changes.map(change => ({ at: now, plan, change }))];
}

// A read that began before a change arrived may not have it yet.
function completeRead({ detail }) {
    const { sessionId, records, startedAt } = detail || {};
    if (sessionId !== planId() || !Array.isArray(records)) return;
    lastRead = Date.now();
    if (!startedAt) return;
    for (const { at, plan, change } of recent) {
        if (plan !== sessionId || at < startedAt) continue;
        const record = records.find(r => r.id === change.id);
        if (change.type === 'message' && !record) records.push({ ...change.record, fields: { ...change.record.fields } });
        else if (record && change.type === 'message-fields') Object.assign(record.fields, change.fields);
        else if (record && change.type === 'reactions') record.fields.Reactions = change.reactions;
    }
}

// ===== Catching up =====

function requestCatchUp(delay = 0, gap = CATCH_UP_GAP_MS) {
    const wait = Math.max(delay, lastRead + gap - Date.now());
    if (catchUpTimer && catchUpAt <= Date.now() + wait) return;
    clearTimeout(catchUpTimer);
    catchUpAt = Date.now() + wait;
    catchUpTimer = setTimeout(() => { catchUpTimer = null; catchUp(); }, wait);
}

async function catchUp() {
    const plan = planId();
    if (!plan) return;
    lastRead = Date.now();
    const reads = [];
    if (planMessagesLoaded() && deps.fetchMessages) {
        reads.push(Promise.resolve(deps.fetchMessages(plan, { throwOnError: true }))
            .then(() => { if (planId() === plan) window.dispatchEvent(new CustomEvent('plan-messages-changed')); }));
    }
    if (getProjectTaskLoadState(plan).loaded && deps.fetchTasks) reads.push(loadProjectTasks(plan, deps.fetchTasks, { force: true }));
    await Promise.allSettled(reads);
}

/** Follow a plan's realtime channel. Called for each connection as it is made. */
export function bindLiveUpdates(channel) {
    if (!channel?.bind || channels.has(channel)) return;
    for (const old of channels) if (old.name !== channel.name) channels.delete(old);
    channels.add(channel);
    channel.bind(LIVE_EVENT, receive);
    channel.bind(GUEST_REFRESH_EVENT, () => { if (isPlanGuest()) requestCatchUp(300 + Math.random() * 700, REFRESH_GAP_MS); });
    // The server saved something itself: a reply sent by email (email-replies.mjs).
    channel.bind('plan-refresh', () => { if (channel.name === `presence-session-${planId()}`) requestCatchUp(300 + Math.random() * 700, REFRESH_GAP_MS); });
    let connected = false;
    channel.bind('pusher:subscription_succeeded', () => {
        const again = connected;
        connected = true;
        if (again && channel.name === `presence-session-${planId()}`) requestCatchUp(Math.random() * 1000); // it was lost: something may have been missed
        sendTimer ||= setTimeout(send, COLLECT_MS);
    });
}

export function initLiveUpdates({ fetchMessages, fetchTasks, getUserId } = {}) {
    if (fetchMessages) deps.fetchMessages = fetchMessages;
    if (fetchTasks) deps.fetchTasks = fetchTasks;
    if (getUserId) deps.getUserId = getUserId;
    if (started) return;
    started = true;
    window.addEventListener('plan-live-change', ({ detail }) => queue(detail));
    window.addEventListener('plan-messages-loaded', completeRead);
    window.addEventListener('pagehide', () => { if (sendTimer) { clearTimeout(sendTimer); send(); } });
    // Someone who became a guest, or stopped being one, sees different chats and tasks.
    window.addEventListener('plan-access-changed', ({ detail }) => { if (detail.before && (detail.role === 'guest') !== (detail.before === 'guest')) requestCatchUp(ROLE_SETTLE_MS, 0); });
    window.addEventListener('remote-plan-roles', () => { if (isPlanGuest()) requestCatchUp(500, REFRESH_GAP_MS); });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
        if (hiddenAt && Date.now() - hiddenAt > AWAY_MS) requestCatchUp();
        hiddenAt = 0;
    });
}

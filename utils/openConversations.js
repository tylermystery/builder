// Open chat/task counts for the plan view.
//
// "Open" means:
//   • a task on this plan whose status is not completed, and
//   • a top-level chat thread that nobody has marked resolved yet.
// A chat thread that has been turned into a task (or is a task's own discussion)
// is represented by that task, so it is never counted twice.
//
// Resolved threads are stored with the plan's saved details (like comment↔task
// links), so every collaborator sees the same state without a schema change.
import { state } from '../state.js';
import { getTaskDiscussion, taskMessageId } from './taskDiscussion.js';
import { getProjectTaskLoadState } from './projectTasks.js';
import { cannotEditPlan, isPlanGuest } from './planAccess.js';
import { workDone } from './workDone.js';

export const RESOLVED_THREADS_KEY = '_resolvedChatThreads';
const PLAN_COMMENT_PREFIX = /^\[PLAN_COMMENT:item:([^\]]+)\]/;
const REFRESH_DELAY_MS = 1200;
const SNAPSHOT_DELAY_MS = 4000;

let deps = { fetchChatMessages: null, triggerSave: null, saveSnapshot: null };
let snapshotTimer = null;
let records = [];
let recordsSessionId = null;
let failedSessionId = null;
let refreshTimer = null;
let listening = false;

let notifyQueued = false;

// Announced on the next tick, so links saved right after a task is created (in the
// same flow) are already in place when listeners read the counts.
function notify() {
    if (notifyQueued) return;
    notifyQueued = true;
    setTimeout(() => {
        notifyQueued = false;
        window.dispatchEvent(new CustomEvent('open-conversations-updated'));
        scheduleSnapshotSave();
    }, 0);
}

export function initOpenConversations({ fetchChatMessages, triggerSave, saveSnapshot } = {}) {
    if (fetchChatMessages) deps.fetchChatMessages = fetchChatMessages;
    if (triggerSave) deps.triggerSave = triggerSave;
    if (saveSnapshot) deps.saveSnapshot = saveSnapshot;
    if (listening) return;
    listening = true;
    // Any full message fetch (this module's, the conversation panel's, ...) is authoritative.
    window.addEventListener('plan-messages-loaded', (event) => {
        const { sessionId, records: loaded } = event.detail || {};
        if (!sessionId || sessionId !== state.session?.id || !Array.isArray(loaded)) return;
        clearTimeout(refreshTimer);
        refreshTimer = null;
        records = loaded;
        recordsSessionId = sessionId;
        failedSessionId = null;
        notify();
        scheduleLinkRepair();
    });
    window.addEventListener('plan-chat-activity', () => scheduleOpenConversationsRefresh());
    window.addEventListener('tasks-state-updated', () => { notify(); scheduleLinkRepair(); });
    // A chat was just turned into a task (the link is saved right after the task).
    window.addEventListener('task-created-from-message', () => setTimeout(notify, 0));
    document.addEventListener('planStateChanged', () => {
        if (recordsSessionId !== state.session?.id) scheduleOpenConversationsRefresh(0);
        else notify();
    });
}

/** Re-read the plan's messages soon; collapses bursts of activity into one request. */
export function scheduleOpenConversationsRefresh(delay = REFRESH_DELAY_MS) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
        refreshTimer = null;
        const sessionId = state.session?.id;
        if (!sessionId || !deps.fetchChatMessages) return;
        // The fetch announces its result via 'plan-messages-loaded'.
        Promise.resolve(deps.fetchChatMessages(sessionId, { throwOnError: true })).catch(() => {
            if (state.session?.id !== sessionId || recordsSessionId === sessionId) return;
            failedSessionId = sessionId;
            notify();
        });
    }, delay);
}

export function getResolvedThreads() {
    const value = state.eventDetails?.combined?.get(RESOLVED_THREADS_KEY);
    return value && typeof value === 'object' ? value : {};
}

export function isThreadResolved(messageId) {
    return !!(messageId && getResolvedThreads()[messageId]);
}

export function setThreadResolved(messageId, resolved, user = null, { quiet = false } = {}) {
    if (!messageId || cannotEditPlan()) return;
    const next = { ...getResolvedThreads() };
    if (resolved) {
        next[messageId] = { by: user?.id || null, byName: user?.name || null, at: new Date().toISOString() };
    } else {
        delete next[messageId];
    }
    state.eventDetails.combined.set(RESOLVED_THREADS_KEY, next);
    deps.triggerSave?.();
    notify();
    if (resolved && !quiet) workDone({ kind: 'chat', how: 'resolved', name: excerptOf(messageId) });
}

function excerptOf(messageId) {
    const text = String(getPlanMessage(messageId)?.fields?.Content || '').replace(LEADING_TAGS, '').replace(/\s+/g, ' ').trim();
    return text.length > 60 ? `${text.slice(0, 60).trim()}…` : text;
}

function itemIdForFields(fields) {
    const link = fields['Item Link'];
    const linked = Array.isArray(link) ? link[0] : link;
    if (linked) return linked;
    return String(fields.Content || '').match(PLAN_COMMENT_PREFIX)?.[1] || null;
}

function projectTasks() {
    const projectId = state.session?.id;
    if (!projectId) return [];
    return (state.tasks.byProject.get(projectId) || []).map(task => state.tasks.all.get(task.id) || task);
}

/**
 * Returns all item IDs associated with a task — both explicit LinkedItem
 * and item associations inferred from linked chat message threads.
 */
export function getTaskItemIds(task, itemIdsByTask = null) {
    const explicit = task?.fields?.LinkedItem || [];
    const inferred = itemIdsByTask
        ? (itemIdsByTask.get(task?.id) || [])
        : (getTaskThreadRoots().itemIdsByTask.get(task?.id) || []);
    return new Set([...explicit, ...inferred]);
}

/**
 * What the plan's status is worked out from. Hosts: every chat and task. Guests: the chats
 * they can see. Tasks are the hosts' work, so a guest's status doesn't count or mention them.
 */
export function getPlanConversationStatuses() {
    const sessionId = state.session?.id;
    if (!sessionId) return { entries: [], ready: true, error: false };

    const taskLoad = getProjectTaskLoadState(sessionId);
    const ready = recordsSessionId === sessionId && taskLoad.loaded;
    const error = !ready && (failedSessionId === sessionId || (!taskLoad.loaded && !!taskLoad.error));
    if (!ready) return { entries: [], ready, error };

    const tasks = projectTasks();
    const guest = isPlanGuest();
    const { roots, itemIdsByTask } = getTaskThreadRoots(tasks);
    // A chat that became a task is still a chat to a guest, and done when its task is.
    const finished = guest ? getTaskThreadRoots(tasks.filter(task => ['completed', 'archived'].includes(task.fields?.Status))).roots : null;
    const entries = guest ? [] : tasks.filter(task => task.fields?.Status !== 'archived').map(task => ({
        type: 'tasks', id: task.id, name: task.fields?.Name || 'Unnamed task', status: task.fields?.Status,
        done: task.fields?.Status === 'completed',
        itemIds: task.fields?.LinkedItem?.length ? task.fields.LinkedItem : itemIdsByTask.get(task.id) || []
    }));
    const resolved = getResolvedThreads();
    for (const record of records) {
        const fields = record?.fields;
        if (!fields || fields.SenderID === 'system' || fields.IsDeleted || fields.ParentMessageID || (!guest && roots.has(record.id))) continue;
        const itemId = itemIdForFields(fields);
        entries.push({ type: 'chats', id: record.id, name: excerptOf(record.id), done: !!resolved[record.id] || !!finished?.has(record.id), itemIds: itemId ? [itemId] : [] });
    }
    return { entries, ready, error };
}

function bucket(map, key) {
    if (!map.has(key)) map.set(key, { chats: 0, tasks: 0, comments: 0, total: 0 });
    return map.get(key);
}

/**
 * @returns {{ plan: {chats:number, tasks:number, comments:number, total:number},
 *             byItem: Map<string, {chats:number, tasks:number, comments:number, total:number}> }}
 */
export function getOpenConversationCounts() {
    const plan = { chats: 0, tasks: 0, comments: 0, total: 0 };
    const byItem = new Map();
    const sessionId = state.session?.id;
    if (!sessionId) return { plan, byItem };

    const tasks = projectTasks();
    const { roots: taskThreads, itemIdsByTask } = recordsSessionId === sessionId ? getTaskThreadRoots(tasks) : { roots: new Set(), itemIdsByTask: new Map() };
    const resolved = getResolvedThreads();

    if (recordsSessionId === sessionId) {
        for (const record of records) {
            const fields = record?.fields;
            if (!fields || fields.SenderID === 'system' || fields.IsDeleted) continue;
            const itemId = itemIdForFields(fields);
            plan.comments++;
            if (itemId) bucket(byItem, itemId).comments++;

            if (fields.ParentMessageID) continue; // replies belong to their thread
            // A chat turned into a task is the same conversation: its task counts instead.
            if (taskThreads.has(record.id)) continue;
            if (resolved[record.id]) continue;
            plan.chats++;
            if (itemId) bucket(byItem, itemId).chats++;
        }
    }

    for (const task of tasks) {
        if (['completed', 'archived'].includes(task.fields?.Status)) continue;
        plan.tasks++;
        for (const itemId of getTaskItemIds(task, itemIdsByTask)) bucket(byItem, itemId).tasks++;
    }

    plan.total = plan.chats + plan.tasks;
    for (const counts of byItem.values()) counts.total = counts.chats + counts.tasks;
    return { plan, byItem };
}

// ===== Chat ↔ task linking =====

const LEADING_TAGS = /^(?:\s*\[(?:PLAN_COMMENT:item:[^\]]+|TASK:[^\]]+|IDEA)\]\s*)+/;
const normalize = text => String(text || '').replace(LEADING_TAGS, '').replace(/\s+/g, ' ').trim().toLowerCase();
const MATCH_SKEW_MS = 2 * 60 * 1000;

function recordTime(record) {
    return Date.parse(record?.fields?.Timestamp || record?.createdTime || '') || 0;
}

// Tasks created from a chat copy its text into their name ("first 100 chars…") and
// description. Used to recognise conversions whose saved link went missing.
function taskMatchesMessage(task, text) {
    if (text.length < 3) return false;
    let name = normalize(task.fields?.Name).replace(/^\[[^\]]*\]\s*/, '');
    const truncated = name.endsWith('...');
    if (truncated) name = name.slice(0, -3).trim();
    if (name.length >= 3 && (truncated ? text.startsWith(name) : text === name || text.slice(0, 100) === name)) return true;
    const description = normalize(task.fields?.Description);
    return text.length >= 12 && description.endsWith(text);
}

/**
 * Which chat threads are represented by a task.
 * Also returns inferred links and item context from the linked threads.
 */
export function getTaskThreadRoots(tasks = projectTasks()) {
    const links = state.eventDetails?.combined?.get('_commentTaskLinks') || {};
    const taskIds = new Set(tasks.map(task => task.id));
    const byId = new Map(records.map(record => [record.id, record]));
    const rootOf = (id) => {
        let current = byId.get(id);
        for (let hops = 0; current?.fields?.ParentMessageID && hops < 50; hops++) {
            const parent = byId.get(current.fields.ParentMessageID);
            if (!parent) break;
            current = parent;
        }
        return current?.id || id;
    };

    const linkedTasks = new Set();
    const roots = new Set();
    const itemIdsByTask = new Map();
    const mark = (messageId, taskId) => {
        if (!messageId || !taskIds.has(taskId)) return;
        const rootId = rootOf(messageId);
        linkedTasks.add(taskId);
        roots.add(rootId); // a reply turned into a task covers its whole thread
        const itemId = itemIdForFields(byId.get(rootId)?.fields || {}) || itemIdForFields(byId.get(messageId)?.fields || {});
        if (!itemId) return;
        if (!itemIdsByTask.has(taskId)) itemIdsByTask.set(taskId, new Set());
        itemIdsByTask.get(taskId).add(itemId);
    };
    for (const [messageId, taskId] of Object.entries(links)) mark(messageId, taskId);
    for (const task of tasks) if (task.fields?.SourceCommentId) mark(task.fields.SourceCommentId, task.id);
    for (const record of records) {
        const taskId = taskMessageId(record?.fields?.Content || '');
        if (taskId) mark(record.id, taskId);
    }

    // Fallback: match unlinked tasks to the latest unlinked thread that carries their text.
    const inferred = new Map();
    const candidates = records.filter(record => record?.fields && !record.fields.IsDeleted &&
        record.fields.SenderID !== 'system' && !roots.has(rootOf(record.id)));
    for (const task of tasks) {
        if (linkedTasks.has(task.id)) continue;
        const created = Date.parse(task.fields?.CreatedTime || task.createdTime || '') || Infinity;
        let best = null;
        for (const record of candidates) {
            if (roots.has(rootOf(record.id)) || recordTime(record) > created + MATCH_SKEW_MS) continue;
            if (!taskMatchesMessage(task, normalize(record.fields.Content))) continue;
            if (!best || recordTime(record) > recordTime(best)) best = record;
        }
        if (best) {
            inferred.set(best.id, task.id);
            mark(best.id, task.id);
        }
    }
    return { roots, inferred, itemIdsByTask };
}

let repairTimer = null;

// Save links recognised from content so every view (and every collaborator) treats
// the chat and its task as one from now on. Only for people who can edit the plan.
function scheduleLinkRepair() {
    clearTimeout(repairTimer);
    repairTimer = setTimeout(() => {
        repairTimer = null;
        const sessionId = state.session?.id;
        if (!sessionId || recordsSessionId !== sessionId || !deps.triggerSave) return;
        if (!state.session.user?.isAuthenticated || cannotEditPlan()) return;
        if (!getProjectTaskLoadState(sessionId).loaded) return;
        const { inferred, itemIdsByTask } = getTaskThreadRoots();
        let changed = false;
        const links = { ...(state.eventDetails.combined.get('_commentTaskLinks') || {}) };
        const getTask = (id) => state.tasks.all?.get(id) || (state.tasks.byProject?.get(sessionId) || []).find(t => t.id === id);
        if (inferred.size > 0) {
            for (const [messageId, taskId] of inferred) {
                links[messageId] = taskId;
                const task = getTask(taskId);
                if (task?.fields && !task.fields.SourceCommentId) task.fields.SourceCommentId = messageId;
                changed = true;
            }
        }
        // Heal tasks created from comments whose LinkedItem was not set
        for (const [taskId, itemIds] of itemIdsByTask) {
            const task = getTask(taskId);
            if (!task?.fields) continue;
            const existing = task.fields.LinkedItem || [];
            const missing = [...itemIds].filter(id => !existing.includes(id));
            if (missing.length > 0) {
                task.fields.LinkedItem = [...existing, ...missing];
                changed = true;
            }
        }
        if (changed) {
            state.eventDetails.combined.set('_commentTaskLinks', links);
            deps.triggerSave();
            window.dispatchEvent(new CustomEvent('open-conversations-updated'));
        }
    }, 1500);
}

export function describeOpenCounts(counts, { emptyLabel = 'No open chats or tasks' } = {}) {
    const parts = [];
    if (counts.chats) parts.push(`${counts.chats} open chat${counts.chats !== 1 ? 's' : ''}`);
    if (counts.tasks) parts.push(`${counts.tasks} open task${counts.tasks !== 1 ? 's' : ''}`);
    const head = parts.join(' · ') || emptyLabel;
    return counts.comments ? `${head} (${counts.comments} message${counts.comments !== 1 ? 's' : ''} total)` : head;
}

/** Combined counts for several items (e.g. an option group); a task linked to several counts once. */
export function getOpenCountsForItems(itemIds = []) {
    const ids = new Set(itemIds);
    const { byItem } = getOpenConversationCounts();
    const counts = { chats: 0, tasks: 0, comments: 0, total: 0 };
    for (const id of ids) {
        const c = byItem.get(id);
        if (c) { counts.chats += c.chats; counts.comments += c.comments; }
    }
    const { itemIdsByTask } = getTaskThreadRoots();
    for (const task of projectTasks()) {
        if (['completed', 'archived'].includes(task.fields?.Status)) continue;
        const taskItems = getTaskItemIds(task, itemIdsByTask);
        if ([...taskItems].some(id => ids.has(id))) counts.tasks++;
    }
    counts.total = counts.chats + counts.tasks;
    return counts;
}

// ===== Saved snapshot (used by the plans list for plans that aren't open) =====

/**
 * The current plan's open counts, or null while its messages or tasks are still
 * loading (so a partial count is never saved over a good one).
 */
export function getOpenConversationSnapshot() {
    const sessionId = state.session?.id;
    if (!sessionId || recordsSessionId !== sessionId) return null;
    if (!getProjectTaskLoadState(sessionId).loaded) return null;
    const { plan } = getOpenConversationCounts();
    return { chats: plan.chats, tasks: plan.tasks, total: plan.total, at: new Date().toISOString() };
}

/** The snapshot to write with a full plan save: fresh when known, otherwise the last saved one. */
export function getOpenConversationSnapshotForSave() {
    const fresh = getOpenConversationSnapshot();
    if (fresh) {
        state.session.openConversationsSnapshot = fresh;
        return fresh;
    }
    return state.session?.openConversationsSnapshot || undefined;
}

export function readSavedOpenConversations(planData) {
    const snap = planData?.openConversations;
    if (!snap || typeof snap !== 'object') return null;
    const chats = Number(snap.chats) || 0;
    const tasks = Number(snap.tasks) || 0;
    return { chats, tasks, total: chats + tasks, at: snap.at || null };
}

// When the live count drifts from the saved one (e.g. a new chat arrived), save
// just the snapshot after things settle, so the plans list stays close to current.
function scheduleSnapshotSave() {
    if (!deps.saveSnapshot) return;
    clearTimeout(snapshotTimer);
    snapshotTimer = setTimeout(() => {
        snapshotTimer = null;
        const sessionId = state.session?.id;
        const fresh = getOpenConversationSnapshot();
        if (!sessionId || !fresh) return;
        const saved = state.session.openConversationsSnapshot;
        if (saved && saved.chats === fresh.chats && saved.tasks === fresh.tasks) return;
        Promise.resolve(deps.saveSnapshot(sessionId, fresh)).then(ok => {
            if (ok && state.session?.id === sessionId) state.session.openConversationsSnapshot = fresh;
        }).catch(() => {});
    }, SNAPSHOT_DELAY_MS);
}

/** This plan's messages about one item, newest first (non-deleted, not system). */
export function planMessagesForItem(itemId) {
    if (!itemId || recordsSessionId !== state.session?.id) return [];
    return records
        .filter(r => r?.fields && !r.fields.IsDeleted && r.fields.SenderID !== 'system' && itemIdForFields(r.fields) === itemId)
        .sort((a, b) => String(b.fields.Timestamp || b.createdTime || '').localeCompare(String(a.fields.Timestamp || a.createdTime || '')));
}

/** Whether this plan's messages have been read (so planMessagesForItem is complete). */
export function planMessagesLoaded() {
    return !!state.session?.id && recordsSessionId === state.session.id;
}

/** One plan message record by id (from the last full read), or null. */
export function getPlanMessage(id) {
    return records.find(r => r?.id === id) || null;
}

// ===== One copy of the plan's messages for every view =====
// The panel, the task window, the reactions sheet and the detail view each show the
// same chats. A change made in one is recorded here, and the others follow it.

/** All of this plan's message records from the last full read. */
export function getPlanMessages() {
    return planMessagesLoaded() ? records : [];
}

/** Every reply under a message, including replies to replies, oldest first. */
export function getPlanReplies(id) {
    const all = getPlanMessages();
    const under = new Set([id]);
    let size;
    do {
        size = under.size;
        for (const r of all) if (under.has(r.fields?.ParentMessageID)) under.add(r.id);
    } while (under.size > size);
    under.delete(id);
    return all.filter(r => under.has(r.id)).sort((a, b) => recordTime(a) - recordTime(b));
}

/** Record a message's saved reactions, and tell the views showing it. */
export function setPlanMessageReactions(id, reactions) {
    const record = getPlanMessage(id);
    if (record?.fields) record.fields.Reactions = reactions;
    window.dispatchEvent(new CustomEvent('plan-message-reactions', { detail: { id, reactions } }));
    notify();
}

/** Record a change to a message's saved fields. */
export function updatePlanMessage(id, fields) {
    const record = getPlanMessage(id);
    if (!record?.fields) return;
    Object.assign(record.fields, fields);
    notify();
}

/** Record a message that was just sent. */
export function addPlanMessage(record) {
    if (!record?.id || !planMessagesLoaded()) return;
    if (!getPlanMessage(record.id)) records.push(record);
    notify();
}

/** The task a message was turned into, or null. */
export function getMessageTask(id) {
    const taskId = (state.eventDetails?.combined?.get('_commentTaskLinks') || {})[id]
        || taskMessageId(getPlanMessage(id)?.fields?.Content || '');
    return projectTasks().find(task => (taskId ? task.id === taskId : task.fields?.SourceCommentId === id)) || null;
}

/**
 * A task's conversation. `root` is the message that carries the task's reactions: the
 * chat it was made from, or the task's own thread. It is null until there is one.
 */
export function getTaskThread(task) {
    const links = state.eventDetails?.combined?.get('_commentTaskLinks') || {};
    const thread = getTaskDiscussion(getPlanMessages(), task, links);
    return { ...thread, root: thread.roots.find(r => !r.fields?.IsDeleted) || null };
}

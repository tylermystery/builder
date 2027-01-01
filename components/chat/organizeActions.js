// What organizing does to chats and tasks: the work behind the Organize sheet, the bar for several
// messages, and merging. The rules are in utils/chatOrganize.mjs. Loaded when first used.
//
// An entry is what someone picked: see utils/chatOrganize.mjs, plus { text, senderName, itemId, task }.
import { state, invalidateRecordsIndex } from '../../state.js';
import * as api from '../../api.js';
import { broadcastTaskCreated, broadcastTaskDeleted, broadcastTaskMoved, broadcastTaskUpdated } from '../../utils/realtimeUpdates.js';
import { createTaskRoot } from '../../utils/taskDiscussion.js';
import { addPlanMessage, getTaskThread, setThreadResolved } from '../../utils/openConversations.js';
import { getTaskInProject } from '../../utils/projectTasks.js';
import { loadTaskCollaborators, saveTaskCollaborators, taskAssignmentRefs } from '../../utils/taskCollaborators.js';
import { syncPlanState } from '../../utils/planStateSync.js';
import { parentTaskId, taskNameFor } from '../../utils/chatOrganize.mjs';

const ITEM_FIELDS = ['Location Details', 'Additional Information', 'Options', 'Parent Item', 'Headcount min', 'Media Tags', 'Curated Images',
    'Subcategories', 'iCal URL', 'Lead Time (days)', 'RSVPs', 'Date', 'Duration', 'Capacity'];

/** A new item of the plan's own, as an idea. Unlike one added from search, it isn't suggested to the community: its name came from a chat. */
export function addPlanItem(name) {
    const id = `manual-add-${Date.now()}`;
    state.records.all.push({
        id, isManual: true,
        fields: {
            Name: name, Description: '', Price: 0, ServiceType: 'Custom Item', 'Item Type': 'Bookable Item', Status: 'Available', 'Pricing Type': 'flat rate',
            Stores: [state.ui.activeShopId], Rankings: JSON.stringify({ profileSource: 'manual_add', Tags: ['manual-add', 'custom'] }), 'Chat Enabled': false,
            ...Object.fromEntries(ITEM_FIELDS.map(field => [field, null]))
        }
    });
    invalidateRecordsIndex();
    state.cart.items.set(id, { quantity: 1, selectedOptionIndex: 0, selections: {}, note: '' });
    syncPlanState('chatOrganize', 'itemAdded', { recordId: id, itemName: name });
    api.triggerSave();
    return id;
}

async function assign(planId, taskId, refs, { add = false } = {}) {
    if (add) {
        await loadTaskCollaborators(planId);
        refs = [...new Set([...taskAssignmentRefs(planId, taskId), ...refs])];
    }
    await saveTaskCollaborators(planId, taskId, refs);
}

/**
 * Make a task, from a chat when messageId is given. Returns its record, or throws.
 * `people` are collaborator references; a task that is saved without them comes back with `unassigned`.
 */
export async function makeTask(planId, { name, description = '', itemId = null, fields = {}, people = [], messageId = null }) {
    const orders = (state.tasks.byProject.get(planId) || []).map(other => other.fields?.Order ?? 0);
    const task = await api.createTask(planId, { Name: name, Description: description, LinkedItem: itemId, Order: Math.max(0, ...orders) + 1, ...fields });
    if (!task) throw new Error('The task couldn’t be made. Please try again.');
    if (planId === state.session.id) {
        broadcastTaskCreated(task);
        if (messageId) {
            const links = { ...(state.eventDetails.combined.get('_commentTaskLinks') || {}), [messageId]: task.id };
            state.eventDetails.combined.set('_commentTaskLinks', links);
            task.fields.SourceCommentId = messageId;
            api.triggerSave();
            window.dispatchEvent(new CustomEvent('task-created-from-message', { detail: { messageId, taskId: task.id, task } }));
        }
    }
    let unassigned = false;
    if (people.length) await assign(planId, task.id, people).catch(error => { console.error('[Organize] Could not assign:', error); unassigned = true; });
    return { task: state.tasks.all.get(task.id) || task, unassigned };
}

const taskFromChat = (entry, fields, people) => makeTask(state.session.id, {
    name: taskNameFor(entry.text) || 'Photo from the chat', description: entry.text.length > 100 || entry.text.includes('\n') ? entry.text : '', itemId: entry.itemId, fields, people, messageId: entry.messageId
});

async function changeTask(taskId, fields) {
    const saved = await api.updateTask(taskId, fields);
    if (!saved) throw new Error('The task couldn’t be saved. Please try again.');
    broadcastTaskUpdated(saved, fields);
    window.dispatchEvent(new CustomEvent('task-updated-in-chat', { detail: { taskId, task: saved } }));
    return saved;
}

/**
 * Apply what was chosen to everything picked, one at a time, since each is saved under the plan's own lock.
 * @param {object[]} entries
 * @param {{ where?: 'item'|'new'|'plan', itemId?: string|null, itemName?: string, planId?: string, makeTasks?: boolean,
 *           fields?: object, people?: string[], replacePeople?: boolean }} changes only what was touched
 * @param {(done: number, total: number) => void} [progress]
 * @returns {Promise<{ done: object[], failed: {entry: object, error: Error}[], unassigned: number, itemId: string|null }>}
 */
export async function organize(entries, changes, progress = () => {}) {
    const planId = state.session.id;
    const result = { done: [], failed: [], unassigned: 0, itemId: null };
    let itemId = changes.itemId || null;
    if (changes.where === 'new') itemId = result.itemId = addPlanItem(changes.itemName);
    const toItem = changes.where === 'item' || changes.where === 'new';
    const moving = changes.where === 'plan';
    const people = changes.people || [];
    for (const [index, entry] of entries.entries()) {
        progress(index, entries.length);
        try {
            let { taskId } = entry;
            if (!taskId && changes.makeTasks) {
                const made = await taskFromChat(toItem ? { ...entry, itemId } : entry, changes.fields || {}, moving ? [] : people);
                taskId = made.task.id;
                result.unassigned += made.unassigned ? 1 : 0;
                if (toItem && entry.messageId && (entry.itemId || null) !== itemId) await api.moveChatToItem(entry.messageId, itemId);
            } else if (taskId) {
                const fields = { ...changes.fields, ...(toItem && { LinkedItem: itemId }) };
                if (Object.keys(fields).length) await changeTask(taskId, fields);
                // The chat a task was made from says where it belongs too.
                if (toItem && entry.messageId) await api.moveChatToItem(entry.messageId, itemId);
                if (changes.people && !moving) await assign(planId, taskId, people, { add: !changes.replacePeople }).catch(() => { result.unassigned += 1; });
            } else if (toItem && (entry.itemId || null) !== itemId) {
                await api.moveChatToItem(entry.messageId, itemId);
            }
            if (moving && taskId) {
                broadcastTaskMoved(planId, await api.moveTaskToPlan(taskId, planId, changes.planId, 'remove'));
                if (people.length) await assign(changes.planId, taskId, people, { add: true }).catch(() => { result.unassigned += 1; });
            } else if (moving) await api.moveChatToPlan(entry.messageId, planId, changes.planId);
            result.done.push(entry);
        } catch (error) {
            console.error('[Organize] Could not finish:', error);
            result.failed.push({ entry, error });
        }
    }
    progress(entries.length, entries.length);
    return result;
}

/** Finish chats and tasks, or open them again. Returns how to undo it. */
export async function setDone(entries, done, user) {
    const undo = [];
    let failed = 0;
    for (const entry of entries) {
        if (entry.done === done) continue;
        if (entry.kind === 'chat') {
            setThreadResolved(entry.messageId, done, user);
            undo.push(() => setThreadResolved(entry.messageId, !done, user));
            continue;
        }
        const before = entry.task.fields?.Status || 'pending';
        try {
            await changeTask(entry.taskId, { Status: done ? 'completed' : 'pending' });
            undo.push(() => changeTask(entry.taskId, { Status: before }));
        } catch { failed += 1; }
    }
    window.dispatchEvent(new CustomEvent('plan-messages-changed'));
    return { changed: undo.length, failed, undo: () => runBack(undo) };
}

/** Take tasks out from under the task they are part of. */
export async function separate(entries) {
    const undo = [];
    let failed = 0;
    for (const { taskId, parentTaskId: before } of entries.filter(entry => entry.parentTaskId)) {
        try {
            await changeTask(taskId, { ParentTask: null });
            undo.push(() => changeTask(taskId, { ParentTask: before }));
        } catch { failed += 1; }
    }
    return { changed: undo.length, failed, undo: () => runBack(undo) };
}

/** Undo steps, last first. Every one is tried, so one that fails leaves the rest undone rather than stuck. */
async function runBack(steps) {
    let failed = 0;
    for (const step of steps.reverse()) await Promise.resolve().then(step).catch(error => { console.error('[Organize] Could not undo:', error); failed += 1; });
    window.dispatchEvent(new CustomEvent('plan-messages-changed'));
    return failed;
}

/** The message a task's replies go under, starting its thread when it has none. */
async function threadOf(taskId, user) {
    const task = getTaskInProject(taskId, state.session.id);
    const { root } = getTaskThread(task);
    if (root) return root.id;
    const made = await createTaskRoot(api, task, state.session.id, user);
    addPlanMessage(made);
    return made.id;
}

/**
 * Merge, as planned by planMerge(). When something can't be saved, what was merged so far stays and can be undone.
 * @returns {Promise<{ merged: number, failed: number, undo: () => Promise<number> }>}
 */
export async function merge(entries, plan, user, progress = () => {}) {
    const byKey = new Map(entries.map(entry => [entry.key, entry]));
    const taskOf = new Map(entries.filter(entry => entry.taskId).map(entry => [entry.key, entry.taskId]));
    const undo = [];
    let merged = 0, failed = 0;
    for (const key of plan.becomeTasks) {
        const entry = byKey.get(key);
        const { task } = await taskFromChat(entry, {}, []); // nothing is merged yet, so this can simply fail
        taskOf.set(key, task.id);
        undo.push(async () => {
            if (!await api.deleteTask(task.id)) throw new Error('The task could not be removed.');
            const links = { ...(state.eventDetails.combined.get('_commentTaskLinks') || {}) };
            delete links[entry.messageId];
            state.eventDetails.combined.set('_commentTaskLinks', links);
            api.triggerSave();
            broadcastTaskDeleted(task.id, task.fields?.Name);
        });
    }
    for (const key of plan.detach) {
        const id = taskOf.get(key);
        const before = parentTaskId(getTaskInProject(id, state.session.id));
        await changeTask(id, { ParentTask: null });
        undo.push(() => changeTask(id, { ParentTask: before }));
    }
    for (const key of plan.reopen) {
        setThreadResolved(key, false, user);
        undo.push(() => setThreadResolved(key, true, user));
    }
    const threads = new Map();
    for (const [index, step] of plan.steps.entries()) {
        progress(index, plan.steps.length);
        const entry = byKey.get(step.key);
        try {
            if (step.do === 'sub-task') {
                const before = parentTaskId(getTaskInProject(entry.taskId, state.session.id));
                await changeTask(entry.taskId, { ParentTask: taskOf.get(step.parent) });
                undo.push(() => changeTask(entry.taskId, { ParentTask: before }));
            } else {
                if (!threads.has(step.parent)) {
                    const parent = byKey.get(step.parent);
                    threads.set(step.parent, parent.kind === 'chat' ? parent.messageId : await threadOf(parent.taskId, user));
                }
                await api.setChatParent(entry.messageId, threads.get(step.parent));
                undo.push(() => api.setChatParent(entry.messageId, null));
            }
            merged += 1;
        } catch (error) {
            console.error('[Organize] Could not merge:', error);
            failed += 1;
        }
    }
    return { merged, failed, undo: () => runBack(undo) };
}

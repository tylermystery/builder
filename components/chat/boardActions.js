// What a drop on the organizing board saves, in any plan the person can edit, and how it is undone.
// The rules are in utils/chatBoard.mjs. Loaded with the board.
//
// Across plans a chat or task is moved first, by the same services as “Move to another plan”, and merged once
// it is there. If something can't be saved, what was done so far stays and can be undone.
import { state } from '../../state.js';
import * as api from '../../api.js';
import { planText } from '../../utils/planWording.js';
import { broadcastTaskCreated, broadcastTaskDeleted, broadcastTaskMoved, broadcastTaskUpdated } from '../../utils/realtimeUpdates.js';
import { createTaskRoot } from '../../utils/taskDiscussion.js';
import { addPlanMessage, getPlanMessages, getResolvedThreads, planMessagesLoaded, setThreadResolved } from '../../utils/openConversations.js';
import { getProjectTaskLoadState, loadProjectTasks } from '../../utils/projectTasks.js';
import { loadTaskCollaborators, saveTaskCollaborators, taskAssignmentRefs } from '../../utils/taskCollaborators.js';
import { knownPlanAccess } from '../../utils/planAccess.js';
import { readPlanAccess } from '../../utils/planRole.js';
import { parentTaskId, taskNameFor } from '../../utils/chatOrganize.mjs';
import { CONSTANTS } from '../../config.js';

const isOpen = planId => planId === state.session.id;
const taskOf = id => state.tasks.all.get(id);

// ===== Reading =====

/** The open plan as this page has it, or null until its chats and tasks are here. */
export function openPlanNow() {
    const id = state.session.id;
    if (!getProjectTaskLoadState(id).loaded || !planMessagesLoaded()) return null;
    const details = state.eventDetails.combined;
    const access = knownPlanAccess();
    return {
        id, name: details.get(CONSTANTS.DETAIL_TYPES.EVENT_NAME) || planText('Untitled {plan}'), messages: getPlanMessages(),
        tasks: (state.tasks.byProject.get(id) || []).map(task => taskOf(task.id) || task),
        links: details.get('_commentTaskLinks') || {}, resolved: getResolvedThreads(), shared: access?.shared || null
    };
}

/** Read a plan for the board. Throws when it can't all be read, since a board with gaps would invite mistakes. */
export async function readPlan(planId) {
    const people = loadTaskCollaborators(planId, { force: true }).catch(() => null); // names are left out without them
    const tasks = () => loadProjectTasks(planId, api.fetchTasks, { force: true });
    if (isOpen(planId)) {
        await Promise.all([api.fetchChatMessages(planId, { throwOnError: true }), tasks(), people]);
        return openPlanNow();
    }
    const [messages, list, access, [record]] = await Promise.all([
        api.fetchChatMessages(planId, { throwOnError: true }), tasks(), readPlanAccess(planId), api.fetchSessionsByIds([planId]), people
    ]);
    if (!record) throw new Error(planText('This {plan} could not be read.'));
    const details = JSON.parse(record.fields?.['Items with Variations'] || '{}')?.eventDetails || {};
    return {
        id: planId, name: record.fields?.Name || planText('Untitled {plan}'), messages, tasks: list,
        links: details._commentTaskLinks || {}, resolved: details._resolvedChatThreads || {}, shared: access.shared ? new Set(access.shared) : null
    };
}

// ===== Who is on a task =====

/** The people of the tasks being moved who aren't on the other plan: [{ label, canInvite }], one each. */
export async function missingPeople(op) {
    const checks = op.entries.filter(entry => entry.crossing && entry.taskId)
        .flatMap(entry => entry.takes.filter(id => taskAssignmentRefs(entry.planId, id).length).map(id => [id, entry.planId]));
    const people = new Map();
    for (let start = 0; start < checks.length; start += 3) {
        const found = await Promise.all(checks.slice(start, start + 3).map(([id, from]) => api.previewTaskMoveAssignments(id, from, op.to)));
        for (const person of found.flatMap(each => each.people || [])) people.set(person.label, person);
    }
    return [...people.values()];
}

async function moveTask(taskId, from, to, { choice, agreed = [] }, undo) {
    const refs = taskAssignmentRefs(from, taskId);
    const { LinkedItem: [itemId] = [] } = { LinkedItem: [], ...taskOf(taskId)?.fields };
    const check = refs.length ? await api.previewTaskMoveAssignments(taskId, from, to) : { missing: 0 };
    if (check.missing && (!choice || (check.people || []).some(({ label }) => !agreed.includes(label)))) throw new Error('Who is on this task has changed. Please try again.');
    const answer = check.missing ? (choice === 'invite' && check.invitable ? 'invite' : 'remove') : undefined;
    const moved = await api.moveTaskToPlan(taskId, from, to, answer, check.fingerprint);
    if (isOpen(from)) broadcastTaskMoved(from, moved);
    undo.push(async () => {
        const back = refs.length ? await api.previewTaskMoveAssignments(taskId, to, from) : { missing: 0 };
        const task = await api.moveTaskToPlan(taskId, to, from, back.missing ? 'remove' : undefined, back.fingerprint);
        if (isOpen(to)) broadcastTaskMoved(to, task);
        if (itemId) await changeTask(taskId, { LinkedItem: itemId });
        if (refs.length && (check.missing || back.missing)) await saveTaskCollaborators(from, taskId, refs);
    });
}

// ===== Saving =====

async function changeTask(taskId, fields) {
    const saved = await api.updateTask(taskId, fields);
    if (!saved) throw new Error('The task couldn’t be saved. Please try again.');
    if (saved.fields?.ProjectId?.includes(state.session.id)) {
        broadcastTaskUpdated(saved, fields);
        window.dispatchEvent(new CustomEvent('task-updated-in-chat', { detail: { taskId, task: saved } }));
    }
    return saved;
}

async function setParent(taskId, parentId, undo) {
    const before = parentTaskId(taskOf(taskId));
    if (before === (parentId || null)) return;
    await changeTask(taskId, { ParentTask: parentId || null });
    undo.push(() => changeTask(taskId, { ParentTask: before }));
}

async function saveOrders(orders, undo) {
    if (!orders.length) return;
    const before = orders.map(({ taskId }) => ({ taskId, order: taskOf(taskId)?.fields?.Order ?? null }));
    const save = async list => {
        if (!await api.updateTaskOrder(list)) throw new Error('The order couldn’t be saved. Please try again.');
        for (const { taskId, order } of list) { const task = taskOf(taskId); if (task) task.fields = { ...task.fields, Order: order }; }
        window.dispatchEvent(new CustomEvent('tasks-state-updated', { detail: { projectId: taskOf(list[0].taskId)?.fields?.ProjectId?.[0] } }));
    };
    await save(orders);
    undo.push(() => save(before));
}

async function taskFromChat(entry, planId, undo, { status = 'pending', parent = null, order } = {}) {
    const long = entry.text.length > 100 || entry.text.includes('\n');
    const task = await api.createTask(planId, { Name: taskNameFor(entry.text) || 'Photo from the chat', Description: long ? entry.text : '', Status: status,
        LinkedItem: entry.crossing ? null : entry.itemId, ParentTask: parent, ...(order !== undefined && { Order: order }) });
    if (!task) throw new Error('The task couldn’t be made. Please try again.');
    const remove = async () => {
        if (!await api.deleteTask(task.id)) throw new Error('The task could not be removed.');
        if (isOpen(planId)) broadcastTaskDeleted(task.id, task.fields?.Name);
    };
    try { await api.setChatTask(entry.messageId, task.id); } catch (error) { await remove().catch(() => {}); throw error; }
    if (isOpen(planId)) broadcastTaskCreated(task);
    undo.push(async () => { await api.setChatTask(entry.messageId, null); await remove(); });
    return task.id;
}

export async function setChatDone(planId, messageId, done, user, { quiet = false } = {}) {
    if (isOpen(planId)) setThreadResolved(messageId, done, user, { quiet });
    else await api.setChatsFinished(planId, [messageId], done);
}

async function moveChat(entry, to, user, undo) {
    await api.moveChatToPlan(entry.messageId, entry.planId, to);
    undo.push(async () => {
        await api.moveChatToPlan(entry.messageId, to, entry.planId);
        if (entry.itemId) await api.moveChatToItem(entry.messageId, entry.itemId);
    });
    // It stays finished in the plan it came from as well, for when it goes back.
    if (entry.done) await setChatDone(to, entry.messageId, true, user, { quiet: true });
}

/** Undo steps, last first. Every one is tried, so one that fails leaves the rest undone rather than stuck. */
async function runBack(steps) {
    let failed = 0;
    for (const step of steps.reverse()) await Promise.resolve().then(step).catch(error => { console.error('[Board] Could not undo:', error); failed += 1; });
    window.dispatchEvent(new CustomEvent('plan-messages-changed'));
    return failed;
}

/**
 * Save a drop, as worked out by planDrop().
 * @param {{ choice?: 'invite'|'remove', agreed?: string[] }} people what was answered about people who aren't on the other plan, and who they were
 * @param {(done: number, total: number) => void} [progress]
 * @returns {Promise<{ done: number, failed: { entry: object, error: Error }[], undo: () => Promise<number> }>} undo gives how many steps failed
 */
export async function saveDrop(op, user, people = {}, progress = () => {}) {
    const undo = [];
    const failed = [];
    let done = 0;
    const attempt = async (entry, work) => {
        try { await work(); return true; } catch (error) {
            console.error('[Board] Could not save:', error);
            failed.push({ entry, error });
            return false;
        }
    };
    let under = op.under?.taskId || null;
    try {
        if (op.merge?.becomeTasks.length) under = await taskFromChat(op.under, op.to, undo); // nothing else has changed yet
        for (const key of op.merge?.detach || []) { void key; await setParent(under, null, undo); }
        for (const key of op.merge?.reopen || []) { await setChatDone(op.to, key, false, user); undo.push(() => setChatDone(op.to, key, true, user, { quiet: true })); }
    } catch (error) {
        return { done: 0, failed: op.entries.map(entry => ({ entry, error })), undo: () => runBack(undo) };
    }
    let thread = op.under?.kind === 'chat' ? op.under.messageId : op.under?.rootId || null;
    const made = new Map();
    for (const [index, entry] of op.entries.entries()) {
        progress(index, op.entries.length);
        const ok = await attempt(entry, async () => {
            if (entry.replyOf && (entry.crossing || !op.merge)) {
                await api.setChatParent(entry.messageId, null);
                undo.push(() => api.setChatParent(entry.messageId, entry.replyOf));
            }
            if (entry.crossing && entry.kind === 'chat') await moveChat(entry, op.to, user, undo);
            else if (entry.crossing) for (const id of entry.takes) await moveTask(id, entry.planId, op.to, people, undo);
            if (!op.merge) {
                const order = id => op.orders.find(each => each.taskId === id)?.order;
                if (entry.taskId) await setParent(entry.taskId, op.place.parent, undo);
                else if (op.makeTasks) {
                    const id = `new:${entry.messageId}`;
                    made.set(id, await taskFromChat(entry, op.to, undo, { status: entry.done ? 'completed' : 'pending', parent: op.place.parent, order: order(id) }));
                }
            } else if (entry.kind === 'task') await setParent(entry.taskId, under, undo);
            else {
                if (!thread) {
                    const root = await createTaskRoot(api, taskOf(under), op.to, user);
                    if (isOpen(op.to)) addPlanMessage(root);
                    thread = root.id;
                }
                await api.setChatParent(entry.messageId, thread);
                undo.push(() => api.setChatParent(entry.messageId, entry.crossing ? null : entry.replyOf || null));
            }
        });
        if (ok) done += 1;
    }
    const left = new Set(failed.map(({ entry }) => entry.taskId).filter(Boolean)); // these may still be in the plan they came from
    const orders = op.orders.filter(({ taskId }) => !taskId.startsWith('new:') && !left.has(taskId));
    if (done) await saveOrders(orders, undo).catch(error => failed.push({ entry: op.entries[0], error }));
    progress(op.entries.length, op.entries.length);
    return { done, failed, undo: () => runBack(undo) };
}

/** Finish one card, or open it again. Returns how to undo it. */
export async function saveDone(card, done, user) {
    if (card.kind === 'chat') {
        await setChatDone(card.planId, card.messageId, done, user);
        return () => runBack([() => setChatDone(card.planId, card.messageId, !done, user, { quiet: true })]);
    }
    const before = card.task.fields?.Status || 'pending';
    await changeTask(card.taskId, { Status: done ? 'completed' : 'pending' });
    return () => runBack([() => changeTask(card.taskId, { Status: before })]);
}

/** Write in a card's conversation. Starts a task's conversation when it has none. */
export async function sendReply(card, text, user) {
    let root = card.rootId;
    if (!root) {
        const made = await createTaskRoot(api, card.task, card.planId, user);
        if (isOpen(card.planId)) addPlanMessage(made);
        root = made.id;
    }
    const record = await api.postReplyMessage(root, card.planId, null, user.id, user.name, text);
    if (!record) throw new Error('The reply couldn’t be sent. Please try again.');
}

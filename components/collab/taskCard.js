// The task part of a chat's card: "☑ Book the boats · To do ▾ · High ▾ · Due Jan 8 · Alex".
// It is the same wherever a task shows up: under the chat (or reply) it was made from,
// and in the Tasks view. The status and priority are also the controls that change them.
import { state } from '../../state.js';
import { planHtml, planText } from '../../utils/planWording.js';
import * as api from '../../api.js';
import { showToast } from '../../ui.js';
import { cannotEditPlan } from '../../utils/planAccess.js';
import { getTaskInProject } from '../../utils/projectTasks.js';
import { getTaskCollaboratorLabels } from '../../utils/taskCollaborators.js';
import { TASK_PRIORITIES, taskPriority } from '../../utils/taskPriority.js';
import { broadcastTaskUpdated } from '../../utils/realtimeUpdates.js';
import { TASK_WORDS } from '../../utils/statusWords.js';
import { parentTaskId, subTaskProgress, subTasksByParent } from '../../utils/chatOrganize.mjs';
import { openStatusMenu, returnStatusFocus, wireStatusControl } from './statusMenu.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const TASK_STATUSES = [
    { id: 'pending', label: TASK_WORDS.pending, icon: '⏳' },
    { id: 'in_progress', label: TASK_WORDS.in_progress, icon: '▶' },
    { id: 'blocked', label: TASK_WORDS.blocked, icon: '❗' },
    { id: 'completed', label: TASK_WORDS.completed, icon: '✅' },
    { id: 'archived', label: 'Archive', icon: '📦' }
];
const statusOf = (task) => TASK_STATUSES.find(s => s.id === task?.fields?.Status) || TASK_STATUSES[0];
export const taskStatusLabel = (task) => statusOf(task).label;
const taskById = (id) => getTaskInProject(id, state.session?.id);
const saving = new Set();

/** The same people who can edit a task in its window. */
export function canChangeTasks() {
    return !cannotEditPlan() && (state.session?.isOwned === true ||
        (state.permissions?.isLoading === false && api.canEdit(state.permissions.currentRole)));
}

function dueParts(task) {
    const [, y, m, d] = String(task.fields?.DueDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/) || [];
    if (!y) return null;
    const date = new Date(y, m - 1, d); // the day itself, whatever the time zone
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return {
        text: date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        overdue: date < today && !['completed', 'archived'].includes(statusOf(task).id)
    };
}

// Worked out once for each list of tasks: saving a task makes a new list.
const subTaskLists = new WeakMap();
function subTasksOf(taskId) {
    const tasks = state.tasks.byProject.get(state.session?.id);
    if (!tasks) return [];
    if (!subTaskLists.has(tasks)) subTaskLists.set(tasks, subTasksByParent(tasks));
    return subTaskLists.get(tasks).get(taskId) || [];
}

function lineHTML(taskId) {
    const task = taskById(taskId);
    if (!task) return `<button type="button" class="task-line-name" title="${planHtml('This task isn’t available in this {plan}')}">☑ <span>Task</span></button>`;
    const name = task.fields?.Name || 'Untitled task';
    const { id: status, label } = statusOf(task);
    const busy = saving.has(taskId);
    const change = `Status: ${label}. Change the status of ${name}`;
    const pill = canChangeTasks()
        ? `<button type="button" class="task-status is-${status}${busy ? ' is-saving' : ''}" data-task-status-id="${esc(taskId)}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(change)}" title="${esc(change)}">${label}<span class="plan-status-caret" aria-hidden="true">▾</span></button>`
        : `<span class="task-status is-${status}">${label}</span>`;
    const priority = taskPriority(task);
    const changePriority = `Priority: ${priority?.label || 'none'}. Change the priority of ${name}`;
    const priorityPill = canChangeTasks()
        ? `<button type="button" class="task-priority is-${priority?.id || 'none'}${busy ? ' is-saving' : ''}" data-task-priority-id="${esc(taskId)}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(changePriority)}" title="${esc(changePriority)}">${priority ? `${priority.label}<span class="plan-status-caret" aria-hidden="true">▾</span>` : '<span aria-hidden="true">⚑</span>'}</button>`
        : priority ? `<span class="task-priority is-${priority.id}" title="Priority: ${priority.label}">${priority.label}</span>` : '';
    const due = dueParts(task);
    const progress = subTaskProgress(subTasksOf(taskId));
    const parent = taskById(parentTaskId(task));
    const people = getTaskCollaboratorLabels(state.session.id, taskId);
    return `<button type="button" class="task-line-name" aria-label="Open task: ${esc(name)}" title="${esc(name)}">☑ <span>${esc(name)}</span></button>${pill}${priorityPill}`
        + (progress ? `<span class="task-line-progress${progress.done === progress.total ? ' is-all' : ''}" title="Sub-tasks done"><span class="task-line-meter" aria-hidden="true"><span style="width:${Math.round(progress.done / progress.total * 100)}%"></span></span>${progress.done} of ${progress.total} done</span>` : '')
        + (parent ? `<span class="task-line-parent">↳ Part of ${esc(parent.fields?.Name || 'another task')}</span>` : '')
        + (due ? `<span class="task-line-due${due.overdue ? ' is-overdue' : ''}">${due.overdue ? 'Overdue' : 'Due'} ${due.text}</span>` : '')
        + (people.length ? `<span class="task-line-people">${people.map(esc).join(', ')}</span>` : '');
}

function draw(line) {
    const html = lineHTML(line.dataset.taskId);
    if (line._html === html) return;
    const focused = line.contains(document.activeElement) ? document.activeElement.className.split(' ')[0] : null;
    line.innerHTML = line._html = html;
    line.className = `task-line is-${statusOf(taskById(line.dataset.taskId)).id}`;
    if (focused) line.querySelector(`button.${focused}`)?.focus({ preventScroll: true });
}

export function createTaskLine(taskId) {
    const line = document.createElement('div');
    line.dataset.taskId = taskId;
    draw(line);
    return line;
}

/** Bring every task line showing (for one task, or all of them) up to date. */
export function refreshTaskLines(taskId = null) {
    document.querySelectorAll('.task-line').forEach(line => {
        if (!taskId || line.dataset.taskId === taskId) draw(line);
    });
}

/** Open the task window; `replies` goes to its replies, and `write` to the box for a new one. */
export async function openTask(taskId, { replies = false, write = false } = {}) {
    const task = taskById(taskId);
    if (!task) { showToast(planText('This task is no longer in this {plan} or has not loaded yet.'), 3000); return; }
    const openNow = document.querySelector('#task-modal-overlay.active');
    if (openNow?.dataset.taskId !== taskId) (await import('../taskManager.js')).showTaskModal(task, state.session.id);
    if (!replies) return;
    document.querySelector('#task-modal-overlay .task-discussion')?.dispatchEvent(new CustomEvent('show-replies', { detail: { write } }));
}

/** Change a task's status straight away, as the task window does when it is saved. */
export async function setTaskStatus(taskId, status) {
    const task = taskById(taskId);
    const before = statusOf(task).id;
    if (!task || before === status || saving.has(taskId)) return null;
    if (!canChangeTasks()) { showToast(planText('You have view-only access to this {plan}’s tasks.'), 3000); return null; }
    if ((before === 'archived' || status === 'archived') && !state.session.user?.isAuthenticated) {
        showToast('Sign in to archive or restore tasks.', 3000);
        return null;
    }
    return saveTask(taskId, { Status: status }, 'The task’s status couldn’t be saved. Please try again.', result =>
        status === 'archived' ? 'Task archived.' : before === 'archived' ? 'Task restored.' : `Task marked ${statusOf(result).label}.`);
}

/** Change a task's priority straight away. `priority` is an id from TASK_PRIORITIES, or null for none. */
export async function setTaskPriority(taskId, priority) {
    const task = taskById(taskId);
    if (!task || (taskPriority(task)?.id || null) === priority || saving.has(taskId)) return null;
    if (!canChangeTasks()) { showToast(planText('You have view-only access to this {plan}’s tasks.'), 3000); return null; }
    return saveTask(taskId, { Priority: priority }, 'The task’s priority couldn’t be saved. Please try again.', result =>
        priority ? `${taskPriority(result)?.label || 'New'} priority set.` : 'Priority removed.');
}

async function saveTask(taskId, fields, failed, done) {
    const planId = state.session.id;
    saving.add(taskId);
    refreshTaskLines(taskId);
    let result = null;
    try { result = await api.updateTask(taskId, fields); } catch (error) { console.error('[Task] Could not save:', error); }
    saving.delete(taskId);
    refreshTaskLines(taskId);
    if (!result) { showToast(failed, 4000, 'error'); return null; }
    if (state.session?.id !== planId) return result;
    broadcastTaskUpdated(result, fields);
    window.dispatchEvent(new CustomEvent('task-updated-in-chat', { detail: { taskId, task: result } }));
    showToast(done(result), 2000);
    return result;
}

/** Finds a control again after it is redrawn. The same task can be on screen twice (under its chat, and in the task list). */
function findControl(control, selector) {
    const host = control.closest('[data-message-id], .ucp-task-card');
    const within = host?.dataset.messageId ? `[data-message-id="${CSS.escape(host.dataset.messageId)}"] > .task-line` : '.ucp-task-card';
    return () => document.querySelector(`${within} ${selector}`);
}

function openTaskPriorityMenu(control) {
    const taskId = control.dataset.taskPriorityId;
    if (saving.has(taskId)) return;
    const task = taskById(taskId);
    const current = taskPriority(task)?.id || null;
    openStatusMenu({
        control,
        find: findControl(control, `button.task-priority[data-task-priority-id="${CSS.escape(taskId)}"]`),
        label: `Priority of ${task?.fields?.Name || 'this task'}`,
        sections: [{ label: 'Priority', visibleLabel: true, entries: [...TASK_PRIORITIES, { id: null, label: 'No priority', icon: '⚪' }].map(p => ({
            icon: p.icon, text: p.label, checked: p.id === current, run: () => setTaskPriority(taskId, p.id)
        })) }]
    });
}

function openTaskStatusMenu(control) {
    const taskId = control.dataset.taskStatusId;
    if (saving.has(taskId)) return;
    const task = taskById(taskId);
    const current = statusOf(task).id;
    const signedIn = !!state.session?.user?.isAuthenticated;
    openStatusMenu({
        control,
        find: findControl(control, `button.task-status[data-task-status-id="${CSS.escape(taskId)}"]`),
        label: `Status of ${task?.fields?.Name || 'this task'}`,
        sections: [{ label: 'Status', entries: TASK_STATUSES.map(s => ({
            icon: s.icon, text: s.label, checked: s.id === current,
            note: !signedIn && s.id !== current && (s.id === 'archived' || current === 'archived') ? 'Sign in to do this' : '',
            run: () => setTaskStatus(taskId, s.id)
        })) }]
    });
}

let wired = false;
export function initTaskCards() {
    if (wired) return;
    wired = true;
    wireStatusControl('button.task-status', openTaskStatusMenu);
    wireStatusControl('button.task-priority', openTaskPriorityMenu);
    document.addEventListener('click', (e) => {
        const name = e.target.closest?.('.task-line-name');
        if (!name) return;
        e.preventDefault();
        e.stopPropagation();
        openTask(name.closest('.task-line').dataset.taskId);
    }, true);
    const refresh = () => { refreshTaskLines(); returnStatusFocus(); };
    ['tasks-state-updated', 'task-updated-in-chat'].forEach(name => window.addEventListener(name, refresh));
    document.addEventListener('task-collaborators-changed', refresh);
}

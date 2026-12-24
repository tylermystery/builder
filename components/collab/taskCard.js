// The task part of a chat's card: "☑ Book the boats · Pending ▾ · Due Jan 8 · Alex".
// It is the same wherever a task shows up: under the chat (or reply) it was made from,
// and in the Tasks view. The status is also the control that changes it.
import { state } from '../../state.js';
import { planHtml, planText } from '../../utils/planWording.js';
import * as api from '../../api.js';
import { showToast } from '../../ui.js';
import { isPlanReadOnly } from '../../utils/planAccess.js';
import { getTaskInProject } from '../../utils/projectTasks.js';
import { getTaskCollaboratorLabels } from '../../utils/taskCollaborators.js';
import { broadcastTaskUpdated } from '../../utils/realtimeUpdates.js';
import { openStatusMenu, returnStatusFocus, wireStatusControl } from './statusMenu.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const TASK_STATUSES = [
    { id: 'pending', label: 'Pending', icon: '⏳' },
    { id: 'in_progress', label: 'In Progress', icon: '▶' },
    { id: 'blocked', label: 'Blocked', icon: '⛔' },
    { id: 'completed', label: 'Completed', icon: '✅' },
    { id: 'archived', label: 'Archived', icon: '📦' }
];
const statusOf = (task) => TASK_STATUSES.find(s => s.id === task?.fields?.Status) || TASK_STATUSES[0];
export const taskStatusLabel = (task) => statusOf(task).label;
const taskById = (id) => getTaskInProject(id, state.session?.id);
const saving = new Set();

/** The same people who can edit a task in its window. */
export function canChangeTasks() {
    return !isPlanReadOnly() && (state.session?.isOwned === true ||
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
    const due = dueParts(task);
    const people = getTaskCollaboratorLabels(state.session.id, taskId);
    return `<button type="button" class="task-line-name" aria-label="Open task: ${esc(name)}" title="${esc(name)}">☑ <span>${esc(name)}</span></button>${pill}`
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
    const planId = state.session.id;
    saving.add(taskId);
    refreshTaskLines(taskId);
    let result = null;
    try { result = await api.updateTask(taskId, { Status: status }); } catch (error) { console.error('[Task status] Could not save:', error); }
    saving.delete(taskId);
    refreshTaskLines(taskId);
    if (!result) { showToast('The task’s status couldn’t be saved. Please try again.', 4000, 'error'); return null; }
    if (state.session?.id !== planId) return result;
    broadcastTaskUpdated(result, { Status: status });
    window.dispatchEvent(new CustomEvent('task-updated-in-chat', { detail: { taskId, task: result } }));
    showToast(status === 'archived' ? 'Task archived.' : before === 'archived' ? 'Task restored.' : `Task marked ${statusOf(result).label}.`, 2000);
    return result;
}

function openTaskStatusMenu(control) {
    const taskId = control.dataset.taskStatusId;
    if (saving.has(taskId)) return;
    const task = taskById(taskId);
    const current = statusOf(task).id;
    const signedIn = !!state.session?.user?.isAuthenticated;
    // The same task can be on screen twice (under its chat, and in the task list).
    const host = control.closest('[data-message-id], .ucp-task-card');
    const within = host?.dataset.messageId ? `[data-message-id="${CSS.escape(host.dataset.messageId)}"] > .task-line` : '.ucp-task-card';
    openStatusMenu({
        control,
        find: () => document.querySelector(`${within} button.task-status[data-task-status-id="${CSS.escape(taskId)}"]`),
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

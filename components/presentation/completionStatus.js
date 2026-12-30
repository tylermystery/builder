import { state } from '../../state.js';
import { getPlanConversationStatuses } from '../../utils/openConversations.js';
import { isPlanGuest } from '../../utils/planAccess.js';
import { calculatePlanCompletion, planDetailTasks, planStatusText } from '../../utils/planCompletion.js';
import { TASK_STATUS_CONFIG, showTaskDetailPopup } from './taskStatusManagement.js';

const labels = { open: 'Open', 'in-progress': 'In progress', complete: 'Complete' };

// The date and description, listed under the plan status for collaborators. Each opens its task.
function showDetailTasks(tasks) {
    const list = document.getElementById('plan-detail-tasks');
    if (!list) return;
    list.hidden = !tasks.length;
    const drawn = JSON.stringify(tasks);
    if (list.dataset.drawn === drawn) return;
    list.dataset.drawn = drawn;
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.detailTask : null;
    list.replaceChildren(...tasks.map(task => {
        const { icon, label } = TASK_STATUS_CONFIG[task.status] || TASK_STATUS_CONFIG.none;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `plan-detail-task${task.done ? ' is-done' : ''}`;
        button.dataset.detailTask = task.id;
        const status = document.createElement('span');
        status.className = 'plan-detail-task-status';
        status.textContent = `${icon} ${task.status === 'none' ? 'TBD' : label}`;
        button.append(task.name, status);
        button.addEventListener('click', () => showTaskDetailPopup('detail', task.id, task.name));
        const item = document.createElement('li');
        item.append(button);
        return item;
    }));
    if (focused) list.querySelector(`[data-detail-task="${focused}"]`)?.focus();
}

export function updateCompletionStatus() {
    const summaryEl = document.getElementById('plan-completion-summary');
    if (!summaryEl) return;

    const { entries, ready, error } = getPlanConversationStatuses();
    const { completedItems, archivedItems } = state.session;
    const itemIds = [...state.cart.items.keys(), ...state.cart.lockedItems.keys()];
    const details = isPlanGuest() ? [] : planDetailTasks(state.eventDetails.combined, itemIds.length > 0 || entries.length > 0);
    showDetailTasks(details);
    const completion = !ready ? null : calculatePlanCompletion(itemIds, completedItems, archivedItems, [...entries, ...details]);
    const pendingLabel = error ? 'Status unavailable' : 'Checking status…';

    const statusEl = summaryEl.querySelector('.plan-completion-status');
    const detailEl = summaryEl.querySelector('.plan-completion-detail');
    const progressEl = summaryEl.querySelector('progress');
    const statusText = !completion ? pendingLabel : planStatusText(completion);
    const guest = isPlanGuest();
    const work = guest ? 'chats' : 'chats and tasks';
    let detail = error ? `Could not load all ${work}.` : `Loading ${work}…`;
    // The line above says it all once something is on the plan.
    if (completion) detail = completion.total || guest ? '' : 'Add an item, task, or chat to track progress.';
    summaryEl.dataset.status = completion ? completion.status : 'pending';
    if (statusEl.textContent !== statusText) statusEl.textContent = statusText;
    if (detailEl.textContent !== detail) detailEl.textContent = detail;
    detailEl.hidden = !detail;
    progressEl.hidden = !completion?.total;
    if (completion?.total) {
        progressEl.max = completion.total;
        progressEl.value = completion.done;
    }

    document.querySelectorAll('[data-completion-item-id]').forEach(badge => {
        const itemId = badge.dataset.completionItemId;
        const item = completion?.byItem.get(itemId);
        const status = archivedItems?.has(itemId) ? 'archived' : item?.status || 'pending';
        badge.dataset.status = status;
        badge.textContent = status === 'archived' ? 'Archived' : item ? labels[status] : pendingLabel;
        if (item?.total > 1 && !badge.classList.contains('item-completion-inline')) {
            badge.textContent += ` · ${item.done} of ${item.total} done`;
        }
        badge.hidden = ready && !item && status !== 'archived';
    });
}

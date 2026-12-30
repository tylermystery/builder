import { state } from '../../state.js';
import { getPlanConversationStatuses } from '../../utils/openConversations.js';
import { getGuestPage } from '../../utils/guestPage.js';
import { isPlanGuest } from '../../utils/planAccess.js';
import { calculatePlanCompletion, planDetailTasks, planStatusText } from '../../utils/planCompletion.js';

const labels = { open: 'Open', 'in-progress': 'In progress', complete: 'Complete' };

export function updateCompletionStatus() {
    const summaryEl = document.getElementById('plan-completion-summary');
    if (!summaryEl) return;

    const { entries, ready, error } = getPlanConversationStatuses();
    const { completedItems, archivedItems } = state.session;
    const itemIds = [...state.cart.items.keys(), ...state.cart.lockedItems.keys()];
    const details = isPlanGuest() ? [] : planDetailTasks(state.eventDetails.combined, itemIds.length > 0 || entries.length > 0);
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
        // To an event's guests an item is "Included" or the "Location" (planStatusControl.js), not something to get done.
        badge.hidden = status !== 'archived' && ((ready && !item) || (guest && !!getGuestPage()));
    });
}

import { state } from '../../state.js';
import { getPlanConversationStatuses } from '../../utils/openConversations.js';
import { isPlanGuest } from '../../utils/planAccess.js';
import { loadPlanGames, planGameCount } from '../../utils/planGames.js';
import { getPlanRsvpTasks } from '../../utils/planRsvps.js';
import { DONE, IN_PROGRESS, TO_DO } from '../../utils/statusWords.js';
import { setGlance } from './headerGlance.js';
import { updateWhatsNext } from './whatsNext.js';
import { calculatePlanCompletion, planDetailTasks, planStatusText } from '../../utils/planCompletion.js';

const labels = { open: TO_DO, 'in-progress': IN_PROGRESS, complete: DONE };

/** How much of the open plan is done. `completion` is null until its chats and tasks are here;
    RSVPs join in once they are read (rsvpsKnown in utils/planRsvps.js). */
export function getPlanCompletion() {
    const { entries, ready, error } = getPlanConversationStatuses();
    const { completedItems, archivedItems } = state.session;
    const itemIds = [...state.cart.items.keys(), ...state.cart.lockedItems.keys()];
    const details = isPlanGuest() ? [] : planDetailTasks(state.eventDetails.combined, itemIds.length > 0 || entries.length > 0);
    const work = [...entries, ...details, ...getPlanRsvpTasks()];
    const completion = !ready ? null : calculatePlanCompletion(itemIds, completedItems, archivedItems, work, planGameCount());
    return { completion, ready, error, itemIds, work };
}

export function updateCompletionStatus() {
    const summaryEl = document.getElementById('plan-completion-summary');
    if (!summaryEl) return;
    void loadPlanGames(); // the first time for this plan; it comes back here

    const { completion, ready, error, itemIds, work: entries } = getPlanCompletion();
    const { archivedItems } = state.session;
    const pendingLabel = error ? 'Status unavailable' : 'Checking status…';

    const statusEl = summaryEl.querySelector('.plan-completion-status');
    const detailEl = summaryEl.querySelector('.plan-completion-detail');
    const progressEl = summaryEl.querySelector('progress');
    const statusText = !completion ? pendingLabel : planStatusText(completion);
    const guest = isPlanGuest();
    const work = guest ? 'chats' : 'chats and tasks';
    let detail = error ? `Could not load all ${work}.` : `Loading ${work}…`;
    // The line above says it all once something is on the plan, except where the extra ones done came from.
    if (completion) detail = completion.counts.games.done ? `Includes ${completion.counts.games.done} from games and challenges` : completion.total || guest ? '' : 'Add an item, task, or chat to track progress.';
    summaryEl.dataset.status = completion ? completion.status : 'pending';
    if (statusEl.textContent !== statusText) statusEl.textContent = statusText;
    if (detailEl.textContent !== detail) detailEl.textContent = detail;
    detailEl.hidden = !detail;
    progressEl.hidden = !completion?.total;
    if (completion?.total) {
        progressEl.max = completion.total;
        progressEl.value = completion.done;
    }

    const left = completion ? completion.total - completion.done : 0;
    setGlance('status', `${completion?.total ? `<progress max="${completion.total}" value="${completion.done}" aria-hidden="true"></progress>` : ''}<span>${!completion ? pendingLabel : !completion.total ? 'Nothing to do yet' : left ? `${left} to do` : 'All done'}</span>`);

    if (completion?.status === 'complete' && !guest) window.dispatchEvent?.(new CustomEvent('plan-complete')); // the garden blooms (components/garden/)
    updateWhatsNext(completion && !guest ? { itemIds, entries } : null);

    document.querySelectorAll('[data-completion-item-id]').forEach(badge => {
        const itemId = badge.dataset.completionItemId;
        const item = completion?.byItem.get(itemId);
        const status = archivedItems?.has(itemId) ? 'archived' : item?.status || 'pending';
        badge.dataset.status = status;
        badge.textContent = status === 'archived' ? 'Archived' : item ? labels[status] : pendingLabel;
        if (item?.total > 1 && !badge.classList.contains('item-completion-inline')) {
            badge.textContent += ` · ${item.done} of ${item.total} done`;
        }
        // To guests an item is part of the event (planStatusControl.js), not something to get done.
        badge.hidden = status !== 'archived' && ((ready && !item) || guest);
    });
}

if (typeof window !== 'undefined') window.addEventListener?.('plan-games-changed', updateCompletionStatus);

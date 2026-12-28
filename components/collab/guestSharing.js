// Who can see a chat or task: private to the plan's collaborators, or shared with its guests.
// A chat and the task made from it are shared together. Replies follow their chat. What a
// guest writes is always visible to everyone on the plan.
import { state } from '../../state.js';
import { planText } from '../../utils/planWording.js';
import { showToast } from '../../ui.js';
import { isPlanGuest, knownPlanAccess } from '../../utils/planAccess.js';
import { isSharedWithGuests, setSharedWithGuests } from '../../utils/planRole.js';
import { getMessageTask, getPlanMessage, getTaskThread } from '../../utils/openConversations.js';
import { getTaskInProject } from '../../utils/projectTasks.js';

/** Whether this person decides what guests see. */
export function canShareWithGuests() {
    const access = knownPlanAccess();
    return !!access && access.role !== 'guest';
}

/** The chat and task that are one conversation, whichever of the two is given. */
function conversationIds(kind, id) {
    if (kind === 'task') {
        const task = getTaskInProject(id, state.session.id);
        const root = task && getTaskThread(task)?.root?.id;
        return [id, root].filter(Boolean);
    }
    const root = getPlanMessage(id)?.fields?.ParentMessageID || id;
    return [root, getMessageTask(root)?.id].filter(Boolean);
}

export const isVisibleToGuests = (kind, id) => conversationIds(kind, id).some(isSharedWithGuests);

/** The menu item for a chat's ⋯ menu, or null when there is nothing to decide. */
export function guestSharingAction(kind, id) {
    if (!canShareWithGuests()) return null;
    const shared = isVisibleToGuests(kind, id);
    return {
        label: shared ? '🔒 Make private to collaborators' : '👥 Share with guests',
        run: () => toggleGuestSharing(kind, id)
    };
}

export async function toggleGuestSharing(kind, id) {
    const share = !isVisibleToGuests(kind, id);
    try {
        await setSharedWithGuests(conversationIds(kind, id), share);
        showToast(planText(share
            ? `This {plan}’s guests can now see this ${kind === 'task' ? 'task' : 'chat'} and its replies.`
            : `Only collaborators can see this ${kind === 'task' ? 'task' : 'chat'} now.`), 3000, 'success');
    } catch (error) {
        showToast(error.message, 4000, 'error');
    }
}

/** Small label on a chat that guests can see. Collaborators only; guests see nothing else. */
export function guestVisibilityBadge(kind, id) {
    if (!canShareWithGuests() || !isVisibleToGuests(kind, id)) return null;
    const badge = document.createElement('div');
    badge.className = 'ucp-guest-badge';
    badge.textContent = '👥 Guests can see this';
    return badge;
}

/** The control in a task's window. Null for guests and signed-out visitors. */
export function guestSharingButton(kind, id) {
    if (!canShareWithGuests()) return null;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'guest-share-btn';
    const draw = () => {
        const shared = isVisibleToGuests(kind, id);
        button.textContent = shared ? '👥 Guests can see this' : '🔒 Collaborators only';
        button.title = shared ? 'Make private to collaborators' : 'Share with guests';
        button.setAttribute('aria-label', `${button.textContent}. ${button.title}`);
        button.setAttribute('aria-pressed', String(shared));
    };
    draw();
    button.addEventListener('click', async () => {
        button.disabled = true;
        await toggleGuestSharing(kind, id);
        button.disabled = false;
        draw();
    });
    return button;
}

/** One line above the chat box: who will see what is written. */
export function audienceNote() {
    if (isPlanGuest()) return planText('Everyone on this {plan} can see what you write.');
    if (!canShareWithGuests()) return '';
    return knownPlanAccess().guests.length ? 'New chats are private to collaborators. Use ⋯ to share one with guests.' : '';
}

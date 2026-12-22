// Who may change the open plan.
//
// Possession of a plan session ID (or working in an active plan) acts as a capability
// token granting full content collaboration: guests and signed-in collaborators can
// chat, add/remove items, comment, and react across catalog and presentation views.
// Destructive administrative actions (e.g. permanently deleting the plan) remain
// restricted to authenticated plan owners (canManagePlan).
import { state } from '../state.js';

export function planHasSignedInMembers() {
    const s = state.session || {};
    const isAccount = id => typeof id === 'string' && id.startsWith('rec');
    if ((s.loadedCollaborators || []).some(isAccount)) return true;
    const activity = s.planActivity || {};
    if (isAccount(activity.createdBy)) return true;
    return (activity.editors || []).some(isAccount);
}

/**
 * Checks if the plan is strictly read-only for content changes.
 * Under the capability access model (Option 1B), holding a valid session ID
 * permits content collaboration (chat, items, reactions, comments).
 * Only explicitly archived or locked plans are read-only.
 */
export function isPlanReadOnly() {
    const s = state.session || {};
    if (s.isReadOnly || s.isArchived) return true;
    return false;
}

/**
 * Checks if the current user has administrative permissions on the plan
 * (e.g. permanently deleting the plan, managing ownership).
 */
export function canManagePlan() {
    const s = state.session || {};
    return !!s.user?.isAuthenticated;
}

let lastPromptAt = 0;

/**
 * Call before any change to the open plan. Returns true (and prompts the visitor
 * to sign in, at most every few seconds) when the change must not happen.
 */
export function blockIfReadOnly(action = 'make changes') {
    if (!isPlanReadOnly()) return false;
    const now = Date.now();
    if (now - lastPromptAt > 4000) {
        lastPromptAt = now;
        try {
            window.dispatchEvent(new CustomEvent('plan-readonly-blocked', { detail: { action } }));
        } catch { /* non-browser */ }
    }
    return true;
}

/**
 * Call before destructive administrative actions (e.g. deleting the plan).
 */
export function blockIfCannotManagePlan(action = 'manage this plan') {
    if (canManagePlan()) return false;
    const now = Date.now();
    if (now - lastPromptAt > 4000) {
        lastPromptAt = now;
        try {
            window.dispatchEvent(new CustomEvent('plan-readonly-blocked', { detail: { action, requireAuth: true } }));
        } catch { /* non-browser */ }
    }
    return true;
}

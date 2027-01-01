// Who may change the open plan.
//
// Everyone with a plan's link can view it, chat, comment, react and RSVP. Changing its
// items, details and tasks is for its collaborators: guests (invited as one, or anyone who
// opened the link) can't. A plan nobody has signed in to yet is worked on by whoever has it.
// The server decides (netlify/functions/utils/plan-guests.mjs); this keeps the screen in step.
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

/** What the server said about this person on this plan (see utils/planRole.js), or null. */
export function knownPlanAccess() {
    const access = state.planAccess;
    const s = state.session || {};
    return access && s.id && access.planId === s.id && access.userId === (s.user?.isAuthenticated ? s.user.id : null) ? access : null;
}

/** Whether the current visitor is a guest on the open plan rather than a collaborator. */
export function isPlanGuest() {
    const s = state.session || {};
    if (!s.id) return false;
    if (!s.user?.isAuthenticated) return planHasSignedInMembers();
    return knownPlanAccess()?.role === 'guest';
}

/**
 * Checks if the plan is strictly read-only: not even chat and reactions are open.
 * Only explicitly archived or locked plans are.
 */
export function isPlanReadOnly() {
    const s = state.session || {};
    if (s.isReadOnly || s.isArchived) return true;
    return false;
}

/**
 * Whether there is a plan to work on: a saved one, or the unsaved draft that a visitor starts with.
 * The draft is saved by the first thing worth keeping (planHasContent and ensurePlan in api.js).
 */
export const hasPlan = () => !!(state.session?.id || state.session?.draft);

/** Whether the plan's items, details and tasks are off limits to the current visitor. */
export function cannotEditPlan() {
    return isPlanReadOnly() || isPlanGuest();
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

// Tells the visitor why nothing happened, at most every few seconds.
function announceBlocked(detail) {
    const now = Date.now();
    if (now - lastPromptAt <= 4000) return;
    lastPromptAt = now;
    try {
        window.dispatchEvent(new CustomEvent('plan-readonly-blocked', { detail }));
    } catch { /* non-browser */ }
}

/** Call before chatting, commenting or reacting. Returns true when it must not happen. */
export function blockIfReadOnly(action = 'make changes') {
    if (!isPlanReadOnly()) return false;
    announceBlocked({ action });
    return true;
}

/** Call before changing the plan's items, details or tasks. Returns true when it must not happen. */
export function blockIfCannotEditPlan(action = 'make changes') {
    if (!cannotEditPlan()) return false;
    announceBlocked({ action, guest: isPlanGuest() });
    return true;
}

/**
 * Call before destructive administrative actions (e.g. deleting the plan).
 */
export function blockIfCannotManagePlan(action = 'manage this plan') {
    if (canManagePlan()) return false;
    announceBlocked({ action, requireAuth: true });
    return true;
}

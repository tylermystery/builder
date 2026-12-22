// Where an item stands in the plan: Idea, Confirmed, Done or Archived.
// Only the plan's own data changes here. The screens, the save and collaborators
// are handled by components/planItemActions.js.
import { isPlanItemInstanceId } from './planItemInstances.js';

export const PLAN_ITEM_STATUSES = [
    { id: 'idea', icon: '💡', label: 'Idea', badgeClass: 'lifecycle-idea' },
    { id: 'confirmed', icon: '🔒', label: 'Confirmed', badgeClass: 'lifecycle-locked' },
    { id: 'done', icon: '✓', label: 'Done', badgeClass: 'lifecycle-completed' },
    { id: 'archived', icon: '📦', label: 'Archived', badgeClass: 'lifecycle-archived' }
];

/** 'idea' | 'confirmed' | 'done' | 'archived', or null when the item isn't in the plan. */
export function getPlanItemStatus(state, id) {
    const confirmed = !!state.cart?.lockedItems?.has(id);
    if (!confirmed && !state.cart?.items?.has(id)) return null;
    if (state.session?.archivedItems?.has(id)) return 'archived';
    if (state.session?.completedItems?.has(id)) return 'done';
    return confirmed ? 'confirmed' : 'idea';
}

/** An additional instance of an item only exists as a confirmed entry. */
export function isAdditionalInstance(id, record = null) {
    return isPlanItemInstanceId(id) || !!record?.planSourceId;
}

/**
 * Give an item a status. Choosing Idea or Confirmed also brings back an item that was
 * done or archived. Returns what happened to its place in the plan:
 * 'confirmed' | 'unconfirmed' | null (it stayed where it was).
 */
export function applyPlanItemStatus(state, id, status) {
    const { items, lockedItems } = state.cart;
    const { session } = state;
    if (status === 'done') {
        (session.completedItems ||= new Set()).add(id);
        session.archivedItems?.delete(id);
        return null;
    }
    if (status === 'archived') {
        (session.archivedItems ||= new Set()).add(id);
        return null;
    }
    session.completedItems?.delete(id);
    session.archivedItems?.delete(id);
    if (status === 'confirmed') {
        if (lockedItems.has(id)) return null;
        lockedItems.set(id, items.get(id) || { quantity: 1, selections: {} });
        items.delete(id);
        return 'confirmed';
    }
    if (!lockedItems.has(id)) return null;
    const info = lockedItems.get(id) || { quantity: 1, selections: {} };
    // Lowered to 0 before moving: go back to the last real quantity.
    if (!info.quantity || info.quantity <= 0) info.quantity = info.lastAttemptedQuantity || 1;
    lockedItems.delete(id);
    items.set(id, info);
    return 'unconfirmed';
}

/** Take an item out of the plan entirely, including its saved place in the order. */
export function applyPlanItemRemoval(state, id) {
    const wasConfirmed = state.cart.lockedItems.has(id);
    state.cart.lockedItems.delete(id);
    state.cart.items.delete(id);
    state.session.archivedItems?.delete(id);
    state.session.completedItems?.delete(id);
    state.session.goalItems?.delete(id);
    const at = state.session.planItemOrder?.indexOf(id) ?? -1;
    if (at !== -1) state.session.planItemOrder.splice(at, 1);
    return wasConfirmed;
}

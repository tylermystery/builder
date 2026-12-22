/**
 * Item Actions
 * Item actions in the plan view: goal, reactions, comments. Status changes and Remove
 * are the shared ones in components/planItemActions.js.
 * Extracted from presentation.js — Phase 4A modularization.
 */

import { log } from '../../utils/debug.js';
import { movePlanItemToIdeas, removePlanItem, setPlanItemStatus } from '../planItemActions.js';

// Dependencies injected via init()
let _deps = null;

/**
 * Initialize the item actions module.
 * @param {Object} deps - All required dependencies
 */
export function init(deps) {
    _deps = deps;
}

/**
 * Cleanup the module.
 */
export function cleanup() {
    _deps = null;
}

/**
 * Draw the plan view again after an item's status changed or it was removed.
 */
export async function refreshPlanView() {
    if (!_deps) return;
    await _deps.renderAllItems();
    _deps.generateItemsSummary();
    _deps.updatePresentationHeaderTotal();
    _deps.updatePlanSummaryDashboard();
    _deps.planFocus?.renderGoalChips();
}

// Status changes and Remove are shared with the detail view and the conversations panel.
export const archiveItem = (recordId) => setPlanItemStatus(recordId, 'archived');
export const completeItem = (recordId) => setPlanItemStatus(recordId, 'done');
export const moveToIdeas = (recordId) => movePlanItemToIdeas(recordId);
export const lockItem = (recordId) => setPlanItemStatus(recordId, 'confirmed', { add: true });
export const deleteItem = (recordId) => removePlanItem(recordId);

/**
 * Set item as a goal/inspiration (toggle).
 */
export async function setItemAsGoal(recordId) {
    if (!recordId) return;

    const state = _deps.getState();

    // Initialize goalItems if not exists
    if (!state.session.goalItems) {
        state.session.goalItems = new Set();
    }

    // Toggle goal status
    if (state.session.goalItems.has(recordId)) {
        state.session.goalItems.delete(recordId);
        _deps.showToast('Removed from goals', 'info');
    } else {
        state.session.goalItems.add(recordId);
        const record = _deps.getRecordById(recordId);
        const itemName = record?.fields?.Name || 'Item';
        _deps.showToast(`"${itemName}" set as goal`, 'success');
    }

    // Re-render items
    await _deps.renderAllItems();
    _deps.generateItemsSummary();
    _deps.updatePresentationHeaderTotal();

    // Update goal chips and trigger plan focus generation
    _deps.planFocus.renderGoalChips();
    _deps.planFocus.triggerPlanFocusGeneration();

    // Save session
    _deps.triggerSave();

    log('Presentation', `Item ${recordId} goal status toggled`);
}

/**
 * Add a reaction to an item.
 */
export async function addReactionToItem(recordId, emoji) {
    if (!recordId || !emoji) return;

    const state = _deps.getState();

    // Initialize reactions map if not exists
    if (!state.session.reactions) {
        state.session.reactions = new Map();
    }

    // Get or create the reactions for this item
    let itemReactions = state.session.reactions.get(recordId);
    if (!itemReactions || !(itemReactions instanceof Map)) {
        itemReactions = new Map();
        state.session.reactions.set(recordId, itemReactions);
    }

    // Use current user ID or generate anonymous ID
    const userId = state.session.user?.id || `anon-${Date.now()}`;

    // Multi-emoji model: add emoji to user's set
    let userEmojiSet = itemReactions.get(userId);
    if (!(userEmojiSet instanceof Set)) {
        userEmojiSet = userEmojiSet ? new Set([userEmojiSet]) : new Set();
    }
    userEmojiSet.add(emoji);
    itemReactions.set(userId, userEmojiSet);

    // Get item name for toast
    const record = _deps.getRecordById(recordId);
    const itemName = record?.fields?.Name || 'Item';
    _deps.showToast(`${emoji} added to "${itemName}"`, 'success');

    // Re-render items to show updated reactions
    await _deps.renderAllItems();

    // Save session
    _deps.triggerSave();

    // Recalculate vitality (sentiment changed, so goodness scores need updating)
    _deps.requestVitalityRecalc();

    log('Presentation', `Reaction ${emoji} added to item ${recordId}`);
}

/**
 * Add a quick comment to an item.
 */
export async function addQuickCommentToItem(recordId, comment) {
    if (!recordId || !comment) return;

    const state = _deps.getState();

    // Use the existing comment system if available, otherwise add to notes
    const itemInfo = state.cart.lockedItems.get(recordId) || state.cart.items.get(recordId);
    if (itemInfo) {
        // Append to item notes
        const existingNote = itemInfo.note || '';
        const newNote = existingNote ? `${existingNote}\n• ${comment}` : `• ${comment}`;
        itemInfo.note = newNote;
    }

    const record = _deps.getRecordById(recordId);
    const itemName = record?.fields?.Name || 'Item';
    _deps.showToast(`Comment added to "${itemName}"`, 'success');

    // Re-render items
    await _deps.renderAllItems();

    // Save session
    _deps.triggerSave();

    log('Presentation', `Quick comment added to item ${recordId}: ${comment}`);
}

/**
 * Open custom comment dialog for an item.
 */
export async function openCustomCommentDialog(recordId) {
    if (!recordId) return;

    const record = _deps.getRecordById(recordId);
    const itemName = record?.fields?.Name || 'Item';

    // Use prompt for simple implementation (can be enhanced with modal later)
    const comment = prompt(`Add a comment to "${itemName}":`);
    if (comment && comment.trim()) {
        await addQuickCommentToItem(recordId, comment.trim());
    }
}

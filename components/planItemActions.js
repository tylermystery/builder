// The one Move to Ideas, the one Remove, and every other status change for a plan item.
// Used by the status dropdown (tiles, conversations panel, detail view), the detail view's
// "…" menu, its "Quantity is 0" prompt and the action menu, so all of them do the same things.
import { state, getRecordById, invalidateRecordsIndex } from '../state.js';
import { planText } from '../utils/planWording.js';
import { blockIfCannotEditPlan } from '../utils/planAccess.js';
import { ensureGuestNameConfirmed } from './guestNamePrompt.js';
import { applyPlanItemRemoval, applyPlanItemStatus, getPlanItemStatus, isAdditionalInstance } from '../utils/planItemStatus.js';
import { log } from '../utils/debug.js';
import { workDone } from '../utils/workDone.js';
import { packageOfItem } from './packages/packageActions.js';

const VERBS = { idea: 'move an item to ideas', confirmed: 'confirm an item', done: 'mark an item done', archived: 'archive an item' };
const RESULTS = {
    idea: name => [`"${name}" moved to Ideas`, 'info'],
    confirmed: name => [`"${name}" confirmed in ${planText('{plan}')}`, 'success'],
    done: name => [`"${name}" marked done`, 'success'],
    archived: name => [`"${name}" archived`, 'info']
};
const ALREADY = { idea: 'already in Ideas', confirmed: 'already confirmed', done: 'already done', archived: 'already archived' };

// Loaded before anything changes, so a change is never left half applied.
// (Imported here rather than at the top because these modules lead back to this one.)
async function loadEffects() {
    const [ui, events, realtime, sync, background, planView] = await Promise.all([
        import('../ui.js'), import('../events.js'), import('../utils/realtimeUpdates.js'),
        import('../utils/planStateSync.js'), import('./backgroundEngine.js'), import('./presentation/itemActions.js')
    ]);
    return { ui, events, realtime, sync, background, planView };
}

// One screen failing to update must not stop the others, or the save.
async function attempt(label, fn) {
    try { await fn(); } catch (error) { console.warn(`[Plan item] ${label} did not update:`, error); }
}

/** What a package contains can't change while it is a package. */
export const packageBlock = (itemId) => `This item is part of “${packageOfItem(itemId)?.name || 'a package'}”. Break the package apart first.`;

const inPlanView = () => !!globalThis.document?.body?.classList.contains('presentation-active');

/**
 * Everything that follows a change.
 * @param {'confirmed'|'unconfirmed'|null} moved whether the item joined or left the confirmed list
 */
async function finish(effects, recordId, record, { moved, removed = false, toast }) {
    const { ui, events, realtime, sync, background, planView } = effects;
    const name = record?.fields?.Name || 'Item';
    const quantity = (state.cart.lockedItems.get(recordId) || state.cart.items.get(recordId))?.quantity || 1;

    if (moved) {
        await attempt('Background', () => background.updateProgress((moved === 'confirmed' ? 0.0002 : -0.0002) * quantity));
        // This venue lowers other items' minimum headcount while it is confirmed.
        if (record?.fields?.Name?.includes('Union Machine Works')) {
            await attempt('Headcounts', () => (moved === 'confirmed' ? events.handleUmwAddition() : events.handleUmwRemoval()));
        }
    }
    const planViewShown = inPlanView();
    if (planViewShown) await attempt('Plan view', () => planView.refreshPlanView());
    events.triggerSave();
    ui.showToast(toast[0], 3000, toast[1]);

    if (moved || removed) {
        await attempt('Catalog card', () => {
            ui.updateCardIcon(recordId);
            ui.updateCardButtonText(recordId, moved === 'confirmed');
        });
        await attempt('Plan list', () => ui.updateEventPlanSection());
        await attempt('Ideas', () => ui.updateIdeasCarousel());
        await attempt('Total', () => ui.updateTotalCost());
        await attempt('Card availability', () => events.updateAllCardAvailabilityIcons());
        await attempt('Status icons', () => ui.updateLockedItemStatusIcons());
        await attempt('Mobile bar', () => ui.updateMobileBarAvailability());
    }
    if (moved === 'confirmed') await attempt('Collaborators', () => realtime.broadcastItemAdded(recordId, name));
    else if (moved || removed) await attempt('Collaborators', () => realtime.broadcastItemRemoved(recordId, name));

    const change = moved === 'confirmed' ? 'itemAdded' : (moved || removed) ? 'itemRemoved' : 'itemUpdated';
    // The plan view was drawn above, so it doesn't need drawing again.
    await attempt('Other views', () => sync.syncPlanState(planViewShown ? 'presentation' : 'catalog', change, { recordId, itemName: name }));
    await attempt('Detail view', async () => {
        if (!document.getElementById('detail-modal-overlay')?.classList.contains('active')) return;
        (await import('./modal.js')).refreshModalInPlanState(record || { id: recordId, fields: {} });
    });
    await attempt('Status', async () => (await import('./collab/planStatusControl.js')).refreshPlanStatuses(recordId));
}

/**
 * Make an item an Idea, Confirmed, Done or Archived. Resolves to true when it changed.
 * `add` lets Confirmed also bring in an item that isn't in the plan yet.
 */
export async function setPlanItemStatus(recordId, status, { add = false } = {}) {
    if (!recordId || !VERBS[status] || blockIfCannotEditPlan(VERBS[status])) return false;
    const effects = await loadEffects();
    await ensureGuestNameConfirmed({ action: VERBS[status] });
    if (blockIfCannotEditPlan(VERBS[status])) return false;
    const record = getRecordById(recordId);
    const current = getPlanItemStatus(state, recordId);
    const say = (message) => { effects.ui.showToast(message, 3000, 'info'); return false; };
    if (!current && !(add && status === 'confirmed')) return say(planText('This item isn’t in the {plan}'));
    if (current === status) return say(`Item is ${ALREADY[status]}`);
    if (status === 'idea' && packageOfItem(recordId)) return say(packageBlock(recordId));
    if (status === 'idea' && isAdditionalInstance(recordId, record)) return say('An additional instance can’t be moved to Ideas');

    const moved = applyPlanItemStatus(state, recordId, status);
    await finish(effects, recordId, record, { moved, toast: RESULTS[status](record?.fields?.Name || 'Item') });
    if (status === 'done' || status === 'archived') workDone({ kind: 'item', how: status, name: record?.fields?.Name || 'Item' });
    log('PlanItem', `${recordId} is now ${status}`);
    return true;
}

export const movePlanItemToIdeas = (recordId) => setPlanItemStatus(recordId, 'idea');

/**
 * Take an item out of the plan. Asks first, unless `confirmed` says the person has
 * just been asked. Resolves to true when it was removed.
 */
export async function removePlanItem(recordId, { confirmed = false } = {}) {
    if (!recordId || blockIfCannotEditPlan('remove an item')) return false;
    if (packageOfItem(recordId)) {
        (await import('../ui.js')).showToast(packageBlock(recordId), 4500, 'info');
        return false;
    }
    let record = getRecordById(recordId);
    const name = record?.fields?.Name || 'Item';
    if (!confirmed && !window.confirm(`Are you sure you want to remove "${name}" from the ${planText('{plan}')}?`)) return false;
    const effects = await loadEffects();
    await ensureGuestNameConfirmed({ action: 'remove an item' });
    if (blockIfCannotEditPlan('remove an item') || !getPlanItemStatus(state, recordId)) return false;
    record = getRecordById(recordId) || record;

    const wasConfirmed = applyPlanItemRemoval(state, recordId);
    if (isAdditionalInstance(recordId)) { // its record exists only for this plan entry
        state.records.all = state.records.all.filter(r => r.id !== recordId);
        invalidateRecordsIndex();
    }
    await finish(effects, recordId, record, { moved: wasConfirmed ? 'unconfirmed' : null, removed: true, toast: [`"${name}" removed from ${planText('{plan}')}`, 'info'] });
    log('PlanItem', `${recordId} removed from ${planText('{plan}')}`);
    return true;
}

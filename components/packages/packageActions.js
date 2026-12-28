// Adding, breaking apart and removing new instances of packages in the open plan.
import { state, getRecordById, getAggregateReactions, invalidateRecordsIndex } from '../../state.js';
import { planText } from '../../utils/planWording.js';
import { requestPlanPackages } from '../../utils/planPackagesApi.js';
import { listPackageInstances, packageKey, PACKAGE_KEY_PREFIX } from '../../utils/packageInstances.mjs';
import { getPlanLineTotal } from '../../utils/planPackageTotals.mjs';
import { getOpenConversationCounts } from '../../utils/openConversations.js';
import { blockIfCannotEditPlan } from '../../utils/planAccess.js';
import { getEffectiveMinQuantity } from '../../utils.js';
import { ensureGuestNameConfirmed } from '../guestNamePrompt.js';

const CACHE_MS = 60000;
const catalog = new Map();

/** What a catalog package contains. Shared by its tile, its detail view and adding it. */
export function loadCatalogPackage(itemId, { fresh = false } = {}) {
    const saved = catalog.get(itemId);
    if (!fresh && saved && Date.now() - saved.at < CACHE_MS) return saved.request;
    const request = requestPlanPackages(new URLSearchParams({ item: itemId }));
    catalog.set(itemId, { at: Date.now(), request });
    request.catch(() => { if (catalog.get(itemId)?.request === request) catalog.delete(itemId); });
    return request;
}

export function forgetCatalogPackage(itemId) {
    catalog.delete(itemId);
}

/** The package's items as records, so prices and pictures work the same as for any item. */
export function packageRecords(contents) {
    return [...contents.includedItems, ...contents.addOnItems].map(ref => {
        const source = ref.itemId ? getRecordById(ref.itemId) : null;
        const fields = { ...source?.fields, ...ref.fields };
        if (ref.overridePrice != null && !fields.Options) fields.Price = ref.overridePrice;
        return { id: ref.id, fields };
    });
}

const isPerGuest = record => String(record.fields['Pricing Type'] || '').toLowerCase().includes('per guest');

async function refreshPlan(change, name) {
    const [ui, events, sync, planView] = await Promise.all([
        import('../../ui.js'), import('../../events.js'), import('../../utils/planStateSync.js'), import('../presentation/itemActions.js')
    ]);
    const inPlanView = document.body.classList.contains('presentation-active');
    events.triggerSave();
    const steps = [
        () => inPlanView && planView.refreshPlanView(), () => ui.updateEventPlanSection(), () => ui.updateIdeasCarousel(),
        () => ui.updateTotalCost(), () => events.updateAllCardAvailabilityIcons(), () => ui.updateLockedItemStatusIcons(),
        () => ui.updateMobileBarAvailability(), () => sync.syncPlanState(inPlanView ? 'presentation' : 'catalog', change, { itemName: name })
    ];
    for (const step of steps) {
        // One screen failing to update must not stop the others.
        try { await step(); } catch (error) { console.warn('[Packages] A view did not update:', error); }
    }
    return ui;
}

/** Add a catalog package to the open plan as its own copy. */
export async function addPackageInstance(packageId, { headcount = 1 } = {}) {
    if (blockIfCannotEditPlan('add a package')) return false;
    const contents = await loadCatalogPackage(packageId, { fresh: true });
    if (!contents.available || !contents.includedItems.length) throw new Error('This package can’t be added right now because some of its items are unavailable.');
    await ensureGuestNameConfirmed({ action: 'add a package' });
    if (blockIfCannotEditPlan('add a package')) return false;

    const records = packageRecords(contents);
    const id = crypto.randomUUID();
    const tag = { id, packageId, name: contents.name, discount: contents.discount, size: contents.includedItems.length };
    contents.includedItems.forEach((ref, index) => {
        const record = { id: `plan-instance-${crypto.randomUUID()}`, planSourceId: ref.itemId || `package-item-${ref.id}`, fields: structuredClone(records[index].fields) };
        state.records.all.push(record);
        const quantity = isPerGuest(record) ? Math.max(headcount, ref.quantity || 1) : ref.quantity || 1;
        state.cart.lockedItems.set(record.id, {
            quantity: isPerGuest(record) ? Math.max(quantity, getEffectiveMinQuantity(record)) : quantity,
            selections: structuredClone(ref.options || {}), selectedOptionIndex: ref.selectedOptionIndex || 0, note: '',
            ...(ref.overridePrice != null ? { overridePrice: ref.overridePrice } : {}),
            packageInstance: { ...tag }
        });
    });
    invalidateRecordsIndex();
    let addOns = 0;
    for (const ref of contents.addOnItems) {
        if (!getRecordById(ref.id) || state.cart.items.has(ref.id) || state.cart.lockedItems.has(ref.id)) continue;
        state.cart.items.set(ref.id, { quantity: ref.quantity || 1, selections: ref.options || {}, selectedOptionIndex: 0, note: `Add-on from package: ${contents.name}` });
        addOns++;
    }
    const ui = await refreshPlan('itemAdded', contents.name);
    ui.showToast(`Added “${contents.name}”${addOns ? `, with ${addOns} optional add-on${addOns === 1 ? '' : 's'} in Ideas` : ''}`, 3500, 'success');
    return true;
}

/** The new instances in the open plan, described the same way as linked packages. */
export function getPackageInstances() {
    const conversations = getOpenConversationCounts().byItem;
    return [...listPackageInstances(state.cart.lockedItems).values()].map(instance => {
        let total = 0;
        let reactions = 0;
        let comments = 0;
        const emojis = new Map();
        const discount = instance.intact ? instance.discount : 0;
        for (const id of [...instance.itemIds, instance.key]) {
            for (const people of getAggregateReactions(id).values()) {
                for (const emoji of people) { reactions++; emojis.set(emoji, (emojis.get(emoji) || 0) + 1); }
            }
            comments += conversations.get(id)?.comments || 0;
        }
        const items = instance.itemIds.map(itemId => {
            const record = getRecordById(itemId);
            const info = state.cart.lockedItems.get(itemId);
            const amount = record ? getPlanLineTotal(record, info, discount) : NaN;
            total += amount;
            return { name: record?.fields?.Name || 'Unavailable item', quantity: parseFloat(info.quantity) || 1, planItemId: itemId };
        });
        return {
            ...instance, instance: true, items, reactions, comments,
            topEmojis: [...emojis].sort((first, second) => second[1] - first[1]).slice(0, 3).map(([emoji]) => emoji),
            totalCents: Number.isFinite(total) ? Math.round(total * 100) : null
        };
    });
}

export function getPackageInstance(id) {
    return getPackageInstances().find(instance => instance.id === id) || null;
}

/** The package an item in the open plan belongs to, if any. */
export function packageOfItem(itemId) {
    return state.cart.lockedItems.get(itemId)?.packageInstance || state.cart.items.get(itemId)?.packageInstance || null;
}

function dropPackageActivity(id) {
    const key = packageKey(id);
    // An empty entry (rather than none) records the removal when this save merges with other people's changes.
    if (state.session.reactions?.has(key)) state.session.reactions.set(key, new Map());
}

/** Turn a package into separate items. Its discount and its own reactions and comments don't carry over. */
export async function breakApartPackage(id) {
    if (blockIfCannotEditPlan('break a package apart')) return false;
    const instance = getPackageInstance(id);
    if (!instance) return false;
    for (const itemId of instance.itemIds) {
        const { packageInstance, ...info } = state.cart.lockedItems.get(itemId);
        state.cart.lockedItems.set(itemId, info);
    }
    dropPackageActivity(id);
    const ui = await refreshPlan('itemUpdated', instance.name);
    ui.showToast(`“${instance.name}” is now ${instance.itemIds.length} separate item${instance.itemIds.length === 1 ? '' : 's'}`, 3000, 'info');
    return true;
}

export async function removePackageInstance(id) {
    if (blockIfCannotEditPlan('remove a package')) return false;
    const instance = getPackageInstance(id);
    if (!instance) return false;
    const { applyPlanItemRemoval } = await import('../../utils/planItemStatus.js');
    instance.itemIds.forEach(itemId => applyPlanItemRemoval(state, itemId));
    const removed = new Set(instance.itemIds);
    state.records.all = state.records.all.filter(record => !removed.has(record.id));
    invalidateRecordsIndex();
    dropPackageActivity(id);
    const ui = await refreshPlan('itemRemoved', instance.name);
    ui.showToast(`“${instance.name}” removed from ${planText('{plan}')}`, 3000, 'info');
    return true;
}

export const isPackageKey = id => typeof id === 'string' && id.startsWith(PACKAGE_KEY_PREFIX);
export const packageNameForKey = id => isPackageKey(id)
    ? listPackageInstances(state.cart.lockedItems).get(id.slice(PACKAGE_KEY_PREFIX.length))?.name || null : null;

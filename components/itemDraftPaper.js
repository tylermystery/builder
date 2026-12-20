import { getSharedItemMaturities, saveSharedItemMaturity } from '../api.js';
import { CONFIDENCE_TIERS, MATURITY_BATCH_SIZE, confidenceTier, getAiAccuracy, isDraftMaturity, sharedMaturityItemId } from '../utils/itemMaturity.mjs';
import { getMaturityScore } from './refinementHandler.js';

const bindings = new WeakMap();
const scores = new Map();
const pending = new Map();
let timer;
let revision = 0;

const tierClasses = CONFIDENCE_TIERS.map(tier => `confidence-${tier}`);

function paint(element, binding, shared) {
    if (bindings.get(element) !== binding) return;
    const automatic = Math.round(100 * getMaturityScore(binding.recordId));
    const known = shared ?? binding.ai;
    element.classList.toggle('item-draft-paper', isDraftMaturity(known, automatic));
    // Cards that already show an accuracy tier follow the same combined value.
    const card = known == null ? null : element.closest?.('.event-card');
    if (card && tierClasses.some(name => card.classList.contains(name))) {
        card.classList.remove(...tierClasses);
        card.classList.add(`confidence-${confidenceTier(known)}`);
    }
}

// Accuracy badges mark their number with data-accuracy-item-id so a shared value
// (set by hand or saved from Dig Info) shows the same everywhere.
function syncAccuracyBadges(itemId, maturity) {
    if (maturity == null || typeof document === 'undefined') return;
    for (const element of document.querySelectorAll('[data-accuracy-item-id]')) {
        if (element.dataset?.accuracyItemId === itemId) element.textContent = `${maturity}%`;
    }
}

export function getKnownItemMaturity(record) {
    const itemId = record?.planSourceId || record?.id;
    const stored = itemId ? scores.get(itemId) : null;
    return stored?.shared ?? getAiAccuracy(record);
}

function flush() {
    timer = undefined;
    const now = Date.now();
    for (const [itemId, stored] of scores) {
        if (stored.expires <= now) scores.delete(itemId);
    }
    const queued = [...pending];
    pending.clear();
    const startedAt = revision;
    for (let offset = 0; offset < queued.length; offset += MATURITY_BATCH_SIZE) {
        const batch = queued.slice(offset, offset + MATURITY_BATCH_SIZE);
        getSharedItemMaturities(batch.map(([itemId]) => itemId)).then(result => {
            if (startedAt !== revision) return;
            for (const [itemId, targets] of batch) {
                const shared = result[itemId] ?? null;
                scores.set(itemId, { shared, expires: Date.now() + 30_000 });
                for (const [element, binding] of targets) paint(element, binding, shared);
                syncAccuracyBadges(itemId, shared);
            }
        }).catch(() => {
            if (startedAt !== revision) return;
            for (const [, targets] of batch) {
                for (const [element, binding] of targets) paint(element, binding, null);
            }
        });
    }
}

export function applyItemDraftPaper(element, record, ai = getAiAccuracy(record)) {
    if (!element || !record?.id) return;
    const itemId = record.planSourceId || record.id;
    const binding = { recordId: record.id, itemId, ai };
    bindings.set(element, binding);
    element.setAttribute('data-item-draft-paper', '');
    if (!sharedMaturityItemId.test(itemId)) {
        paint(element, binding, null);
        return;
    }
    const stored = scores.get(itemId);
    if (stored?.expires > Date.now()) {
        paint(element, binding, stored.shared);
        return;
    }
    if (!pending.has(itemId)) pending.set(itemId, new Map());
    pending.get(itemId).set(element, binding);
    timer ??= setTimeout(flush, 35);
}

export function clearItemDraftPaper(element) {
    if (!element) return;
    bindings.delete(element);
    element.removeAttribute('data-item-draft-paper');
    element.classList.remove('item-draft-paper');
}

export function refreshItemDraftPaper(itemId, maturity) {
    revision += 1;
    scores.clear();
    scores.set(itemId, { shared: maturity, expires: Date.now() + 30_000 });
    for (const element of document.querySelectorAll('[data-item-draft-paper]')) {
        const binding = bindings.get(element);
        if (binding) applyItemDraftPaper(element, { id: binding.recordId, planSourceId: binding.itemId }, binding.ai);
    }
    syncAccuracyBadges(itemId, maturity);
}

// Dig Info's estimate is the latest word on the item's maturity, so it replaces a
// hand-set value when the user is allowed to change the shared value. Without that
// permission (or signed out) the research still updates the item locally.
export async function adoptResearchAccuracy(record, confidence, planId) {
    const itemId = record?.planSourceId || record?.id;
    const maturity = Math.round(Math.min(1, Math.max(0, Number(confidence))) * 100);
    if (!itemId || !sharedMaturityItemId.test(itemId) || !Number.isFinite(maturity)) return null;
    try {
        const saved = await saveSharedItemMaturity(itemId, maturity, planId);
        refreshItemDraftPaper(itemId, saved);
        return saved;
    } catch {
        return null;
    }
}

if (typeof document !== 'undefined') {
    document.addEventListener('iterationAdded', ({ detail }) => {
        for (const element of document.querySelectorAll('[data-item-draft-paper]')) {
            const binding = bindings.get(element);
            if (binding?.recordId === detail.recordId) {
                applyItemDraftPaper(element, { id: binding.recordId, planSourceId: binding.itemId }, binding.ai);
            }
        }
    });
}

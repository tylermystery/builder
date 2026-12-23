export const MATURITY_BATCH_SIZE = 30;
export const sharedMaturityItemId = /^(?:rec[A-Za-z0-9]{10,20}|public-[1-9]\d{0,9}|(?:manual|ai|solution)-[\w-]{1,140})$/;

export function isDraftMaturity(shared, automatic) {
    return (shared ?? automatic) < 80;
}

// Maturity and AI accuracy are one value. A shared value (set by hand in Edit Item,
// or saved from the latest Dig Info) wins; otherwise the AI estimate is used; and
// items without an AI estimate fall back to their refinement history.
const WORD_ACCURACY = { high: 85, medium: 60, low: 35 };

function toPercent(value) {
    if (typeof value === 'string') return WORD_ACCURACY[value.toLowerCase()] ?? null;
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.round(Math.min(1, Math.max(0, value)) * 100);
}

export function hasAiAccuracy(record) {
    const id = String(record?.id || '');
    return record?.isAI === true || record?.isSolution === true || record?.isManual === true ||
        /^(?:ai-|custom-|solution-|manual-add-|manual-presentation-)/.test(id);
}

// AI-estimated accuracy as a whole percentage, or null when the item has none.
export function getAiAccuracy(record) {
    if (!hasAiAccuracy(record)) return null;
    const id = String(record.id || '');
    const research = toPercent(record._researchData?.confidence);
    if (research !== null) return research;
    const isSolution = record.isSolution === true || id.startsWith('solution-');
    const isManual = record.isManual === true || /^manual-(?:add|presentation)-/.test(id);
    const isAI = !isSolution && !isManual;
    if (isAI) return toPercent(record._aiConfidence ?? record.fields?._aiConfidence);
    if (isSolution && record.solutionData?.confidence) return toPercent(record.solutionData.confidence) ?? 60;
    if (isManual) return 50;
    return null;
}

// At this point an idea is finished enough to become a store catalog item.
export const CATALOG_READY_MATURITY = 90;

// Store catalog items: everything curated in Airtable, and every idea a publisher
// has added to the store's catalog.
export function isInStoreCatalog(record) {
    const id = String(record?.planSourceId || record?.id || '');
    return /^rec[A-Za-z0-9]{10,20}$/.test(id) || record?.catalogStatus === 'published';
}

// What an item's maturity is until somebody sets it: catalog items are finished
// (100%), ideas start from their AI estimate, and null means nothing is known.
export function getDefaultMaturity(record) {
    return isInStoreCatalog(record) ? 100 : getAiAccuracy(record);
}

// The id an item's shared maturity is stored under. An idea that has joined the
// catalog uses its catalog identity, so a value from its draft days no longer applies.
export function maturityItemId(record) {
    if (!record) return null;
    if (record.catalogStatus === 'published' && record.publicItemId != null && !record.planSourceId) {
        return `public-${record.publicItemId}`;
    }
    return record.planSourceId || record.id || null;
}

export function resolveItemMaturity(shared, aiAccuracy, automatic = null) {
    return shared ?? aiAccuracy ?? automatic;
}

export const CONFIDENCE_TIERS = ['pencil', 'pen', 'typed', 'premium'];

export function confidenceTier(percent) {
    if (percent == null || percent < 50) return 'pencil';
    if (percent < 75) return 'pen';
    if (percent < 95) return 'typed';
    return 'premium';
}

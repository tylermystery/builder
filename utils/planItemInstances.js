import { CONSTANTS } from '../config.js';

const INSTANCE_PREFIX = 'plan-instance-';
const OPTIONS = CONSTANTS.FIELD_NAMES.OPTIONS;
const catalogOptionsBeforeOverride = new WeakMap();

export function isPlanItemInstanceId(id) {
    return typeof id === 'string' && id.startsWith(INSTANCE_PREFIX);
}

export function canAddPlanItemInstance(record) {
    return record?.fields?.['Item Type'] === 'Bookable Item';
}

export function setPlanOnlyOptions(record, options) {
    if (!catalogOptionsBeforeOverride.has(record)) {
        catalogOptionsBeforeOverride.set(record, record.fields[OPTIONS]);
    }
    record.fields[OPTIONS] = options;
}

export function setCatalogOptions(record, options) {
    catalogOptionsBeforeOverride.delete(record);
    if (options === undefined) delete record.fields[OPTIONS];
    else record.fields[OPTIONS] = options;
}

export function refreshPlanItemInstanceOptions(record, source, itemInfo) {
    if (itemInfo?.generatedOptions || !source?.fields || source.id !== record.planSourceId || !source.id?.startsWith('rec')) return;
    const options = catalogOptionsBeforeOverride.has(source) ? catalogOptionsBeforeOverride.get(source) : source.fields[OPTIONS];
    setCatalogOptions(record, options);
}

export function createPlanItemInstanceDraft(record, itemInfo) {
    const quantity = Number(itemInfo.quantity);
    const generatedOptions = itemInfo.generatedOptions;
    return {
        record: {
            id: `${INSTANCE_PREFIX}${globalThis.crypto.randomUUID()}`,
            planSourceId: record.planSourceId || record.id,
            fields: structuredClone(record.fields),
            ...(generatedOptions && record.fields[OPTIONS] === generatedOptions ? { _locallyGeneratedOptions: generatedOptions } : {}),
        },
        itemState: {
            quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1,
            selectedOptionIndex: itemInfo.selectedOptionIndex || 0,
            selections: structuredClone(itemInfo.selections || {}),
            note: '',
        },
    };
}

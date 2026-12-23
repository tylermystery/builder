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
    if (record._planCopyFields) record._planCopyFields[OPTIONS] = options;
}

export function setCatalogOptions(record, options) {
    catalogOptionsBeforeOverride.delete(record);
    if (options === undefined) delete record.fields[OPTIONS];
    else record.fields[OPTIONS] = options;
}

export function refreshPlanItemInstanceOptions(record, source, itemInfo) {
    if (typeof itemInfo?.generatedOptions === 'string' || !source?.fields || source.id !== record.planSourceId || !source.id?.startsWith('rec')) return;
    const options = catalogOptionsBeforeOverride.has(source) ? catalogOptionsBeforeOverride.get(source) : source.fields[OPTIONS];
    setCatalogOptions(record, options);
}

function findUniqueNameIndex(entries, name) {
    const index = entries.findIndex(entry => entry.name === name);
    return index === entries.findLastIndex(entry => entry.name === name) ? index : -1;
}

export function remapOptionSelections(previousGroups, editedGroups, itemInfo) {
    const savedSelections = itemInfo.selections || {};
    const usesLegacyIndex = Object.keys(savedSelections).length === 0;
    let offset = 0;
    const selections = {};

    for (const [groupIndex, group] of previousGroups.entries()) {
        const saved = usesLegacyIndex && Number.isInteger(itemInfo.selectedOptionIndex)
            ? itemInfo.selectedOptionIndex - offset : savedSelections[`group${groupIndex}`];
        offset += group.options.length;
        if (saved == null || findUniqueNameIndex(previousGroups, group.name) !== groupIndex) continue;
        const nextGroupIndex = findUniqueNameIndex(editedGroups, group.name);
        if (nextGroupIndex === -1) continue;
        const nextGroup = editedGroups[nextGroupIndex];
        const nextIndices = (Array.isArray(saved) ? saved : [saved]).flatMap(optionIndex => {
            const option = group.options[optionIndex];
            if (!option || findUniqueNameIndex(group.options, option.name) !== optionIndex) return [];
            const nextIndex = findUniqueNameIndex(nextGroup.options, option.name);
            return nextIndex === -1 ? [] : [nextIndex];
        });
        const isRequired = nextGroup.modifier?.toLowerCase() === 'required';
        if (nextIndices.length && (!isRequired || nextIndices.length === 1)) {
            selections[`group${nextGroupIndex}`] = isRequired ? nextIndices[0] : nextIndices.sort((first, second) => first - second);
        }
    }

    return selections;
}

export function createPlanItemInstanceDraft(record, itemInfo) {
    const quantity = Number(itemInfo.quantity);
    const generatedOptions = itemInfo.generatedOptions;
    return {
        record: {
            id: `${INSTANCE_PREFIX}${globalThis.crypto.randomUUID()}`,
            planSourceId: record.planSourceId || record.id,
            fields: structuredClone(record.fields),
            ...(typeof generatedOptions === 'string' && record.fields[OPTIONS] === generatedOptions ? { _locallyGeneratedOptions: generatedOptions } : {}),
        },
        itemState: {
            quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1,
            selectedOptionIndex: itemInfo.selectedOptionIndex || 0,
            selections: structuredClone(itemInfo.selections || {}),
            note: '',
        },
    };
}

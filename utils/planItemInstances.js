const INSTANCE_PREFIX = 'plan-instance-';

export function isPlanItemInstanceId(id) {
    return typeof id === 'string' && id.startsWith(INSTANCE_PREFIX);
}

export function canAddPlanItemInstance(record) {
    return record?.fields?.['Item Type'] === 'Bookable Item';
}

export function createPlanItemInstanceDraft(record, itemInfo) {
    const quantity = Number(itemInfo.quantity);
    return {
        record: {
            id: `${INSTANCE_PREFIX}${globalThis.crypto.randomUUID()}`,
            planSourceId: record.planSourceId || record.id,
            fields: structuredClone(record.fields),
        },
        itemState: {
            quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1,
            selectedOptionIndex: itemInfo.selectedOptionIndex || 0,
            selections: structuredClone(itemInfo.selections || {}),
            note: '',
        },
    };
}

import { getRecordPrice } from '../utils.js';

export function getPlanLineTotal(record, itemInfo, discount = 0) {
    const selections = itemInfo.selections && Object.keys(itemInfo.selections).length > 0
        ? itemInfo.selections : itemInfo.selectedOptionIndex;
    const unitPrice = itemInfo.overridePrice ?? getRecordPrice(record, selections);
    if (!Number.isFinite(Number(unitPrice))) return NaN;
    const quantity = parseFloat(itemInfo.quantity) || 1;
    return unitPrice * (discount > 0 ? 1 - discount / 100 : 1) * quantity;
}

export function remainingCents(subtotal, payments = 0) {
    return Math.max(0, Math.round((subtotal - payments) * 100));
}

export function combinedPackageCents(parentCents, packages) {
    if (!Number.isSafeInteger(parentCents) || packages.some(pack => !Number.isSafeInteger(pack.dueCents))) return null;
    return packages.reduce((total, pack) => total + pack.dueCents, parentCents);
}

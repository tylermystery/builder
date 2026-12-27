import { getRecordPrice } from '../utils.js';

export function getPlanLineTotal(record, itemInfo, discount = 0) {
    const selections = itemInfo.selections && Object.keys(itemInfo.selections).length > 0
        ? itemInfo.selections : itemInfo.selectedOptionIndex;
    const unitPrice = itemInfo.overridePrice ?? getRecordPrice(record, selections);
    if (!Number.isFinite(Number(unitPrice))) return NaN;
    const quantity = parseFloat(itemInfo.quantity) || 1;
    return unitPrice * (discount > 0 ? 1 - discount / 100 : 1) * quantity;
}

/** What is still due in cents. Below zero, the plan has that much credit. */
export function remainingCents(subtotal, payments = 0) {
    return Math.round((subtotal - payments) * 100) + 0; // + 0 turns -0 into 0
}

/**
 * A plan's balance in dollars: "$50.00", or "$50.00 credit" when more was paid than it costs.
 * While some prices are unknown, what looks like a credit may not be one.
 */
export function balanceText(due, complete = true) {
    const cents = remainingCents(due);
    if (cents < 0) return complete ? `$${(-cents / 100).toFixed(2)} credit` : '—';
    return `$${(cents / 100).toFixed(2)}`;
}

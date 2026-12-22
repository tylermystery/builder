import { state } from '../state.js';
import { packageDiscounts } from './packageInstances.mjs';

/** Look up the package discount (percent) for items in the open plan. */
export function openPlanDiscounts() {
    return packageDiscounts(state.cart.lockedItems);
}

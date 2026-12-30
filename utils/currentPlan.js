// On a brand's own domain, moving between the website's pages and the shop loads each page
// afresh. This remembers which plan the visitor is working on so the shop reopens it.
// It is the plan they last started, changed or picked from their list, not one they only
// looked at (such as a plan shared by link). On whatthefun.wtf these all do nothing.
import { homeStoreId } from './appRoot.js';

const KEY = 'currentPlanId';

export function currentPlanId() {
    if (!homeStoreId()) return null;
    try { return localStorage.getItem(KEY) || null; } catch { return null; }
}

/** Plans being built in another store are left out, so they don't replace the brand's own. */
export function rememberCurrentPlan(planId, storeId = homeStoreId()) {
    if (!planId || !homeStoreId() || storeId !== homeStoreId()) return;
    try { localStorage.setItem(KEY, planId); } catch { /* storage unavailable */ }
}

/** Whether coming back may reopen a plan. One from another shop would open that shop on the brand's website. */
export const belongsHere = (storeIds, home = homeStoreId()) => !Array.isArray(storeIds) || !storeIds.length || storeIds.includes(home);

/** With no id, the next visit starts blank. With one, only if that is the remembered plan. */
export function forgetCurrentPlan(planId = currentPlanId()) {
    if (!planId || planId !== currentPlanId()) return;
    try { localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
}

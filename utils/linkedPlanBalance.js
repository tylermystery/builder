// What linked plans add to the open plan's total, for every screen that shows it.
// components/presentation/planPackages.js keeps it up to date.
import { state } from '../state.js';

const NONE = { cents: 0, count: 0, known: true };
let saved = null;

export function setLinkedPlanBalance(planId, balance) {
    saved = planId ? { planId, ...balance } : null;
}

/** Confirmed linked plans paid with the open plan: their balance (below zero is credit), how many, and whether it is certain. */
export function getLinkedPlanBalance() {
    return saved && saved.planId === state.session.id ? saved : NONE;
}

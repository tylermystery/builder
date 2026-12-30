// Plans this device opened lately, and plan choices listed the way the plans menu lists them.
import { planText } from './planWording.js';

export const RECENT_PLANS_KEY = 'wtf_recent_plan_ids';

/** Session IDs of recently opened plans, most recent first. */
export function getRecentPlanIds() {
    try {
        const ids = JSON.parse(localStorage.getItem(RECENT_PLANS_KEY) || '[]');
        return Array.isArray(ids) ? ids : [];
    } catch {
        return [];
    }
}

/**
 * Plans to choose from, latest first: the ones opened on this device in the order they were
 * opened, then the rest by their last edit. Archived plans come last.
 * @param {{ id: string, name: string, activeAt?: string, archived?: boolean }[]} plans
 */
export function groupPlansByRecency(plans, recentIds = getRecentPlanIds()) {
    const opened = new Map(recentIds.map((id, index) => [id, index]));
    const time = plan => Date.parse(plan.activeAt || '') || 0;
    const byEdit = (a, b) => time(b) - time(a) || a.name.localeCompare(b.name);
    const current = plans.filter(plan => !plan.archived);
    return {
        recent: current.filter(plan => opened.has(plan.id)).sort((a, b) => opened.get(a.id) - opened.get(b.id)),
        other: current.filter(plan => !opened.has(plan.id)).sort(byEdit),
        archived: plans.filter(plan => plan.archived).sort(byEdit)
    };
}

/** Fill a select with plans to move something to, latest first. */
export function fillPlanChoices(select, plans, placeholder) {
    const { recent, other, archived } = groupPlansByRecency(plans);
    const groups = [['Recently opened', recent], [recent.length ? 'Other {plans}' : 'Your {plans}', other], ['Archive', archived]];
    select.replaceChildren(new Option(placeholder, ''), ...groups.filter(([, list]) => list.length).map(([label, list]) => {
        const group = document.createElement('optgroup');
        group.label = planText(label);
        group.append(...list.map(plan => new Option(plan.name, plan.id)));
        return group;
    }));
}

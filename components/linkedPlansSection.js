// Linked plans in the plan panel: each one is a line priced at what is still owed on it,
// and opens to its items, cost and payments.
import { state } from '../state.js';
import { planHtml, planText } from '../utils/planWording.js';
import { buildPlanShareUrl } from '../utils/planShareLinks.js';
import { element, formatCents } from './packages/packageView.js';
import { getPlanPackages, linkedPlanPrice, linkedStatusControl, openLinked, paidNote } from './presentation/planPackages.js';

function line(pack, wasOpen) {
    const group = element('details', '', 'plan-package-group linked-plan-group');
    group.dataset.linkedPlan = pack.id;
    group.open = wasOpen;
    const summary = document.createElement('summary');
    const count = pack.items.length + (pack.packages?.length || 0);
    const contents = pack.unavailable ? 'Can’t be loaded' : pack.private ? planText('Private {plan}') : `${count} item${count === 1 ? '' : 's'}`;
    summary.append(element('strong', pack.name || planText('Unavailable {plan}')), element('span', linkedPlanPrice(pack), 'plan-package-group-price'),
        element('small', [planText('Linked {plan}'), contents, paidNote(pack)].filter(Boolean).join(' · ')));
    const inside = element('div', '', 'plan-package-group-items');
    const list = element('ul', '', 'linked-plan-contents');
    list.append(...pack.items.map(item => element('li', item.quantity > 1 ? `${item.name} ×${item.quantity}` : item.name)),
        ...(pack.packages || []).map(entry => element('li', `📦 ${entry.name || 'Unavailable package'}`)));
    if (Number.isSafeInteger(pack.totalCents) && Number.isSafeInteger(pack.dueCents)) {
        list.append(element('li', `Cost ${formatCents(pack.totalCents)} · Paid ${formatCents(pack.totalCents - pack.dueCents)}`));
    }
    const actions = element('div', '', 'linked-plan-actions');
    const details = element('button', 'Details', 'plan-package-group-open');
    details.type = 'button';
    details.addEventListener('click', () => openLinked(pack.id));
    actions.append(linkedStatusControl(pack, 'panel'), details);
    if (pack.sourcePlanId) {
        const original = element('a', planText('Open original {plan}'), 'plan-package-group-open');
        original.href = buildPlanShareUrl(window.location.origin, pack.sourcePlanId, 'present');
        actions.append(original);
    }
    if (list.children.length) inside.append(list);
    inside.append(actions);
    group.append(summary, inside);
    return group;
}

/** Draw the open plan's linked plans at the end of the panel's items. */
export function renderLinkedPlans(container = document.getElementById('cart-items-container')) {
    if (!container) return;
    const before = container.querySelector('.linked-plans-section');
    const open = new Set([...document.querySelectorAll('.linked-plan-group[open]')].map(group => group.dataset.linkedPlan));
    const packages = getPlanPackages(state.session.id);
    if (!packages.length) return before?.remove();
    const section = element('section', '', 'linked-plans-section');
    for (const [title, note, rows] of [
        ['Linked {plans}', '', packages.filter(pack => pack.counts !== false)],
        ['Linked {plan} ideas', 'Not in total', packages.filter(pack => pack.counts === false)]
    ]) {
        if (!rows.length) continue;
        const heading = document.createElement('h4');
        heading.innerHTML = planHtml(title);
        if (note) heading.append(element('small', note));
        section.append(heading, ...rows.map(pack => line(pack, open.has(pack.id))));
    }
    if (before) before.replaceWith(section); else container.append(section);
}

window.addEventListener('linked-plans-changed', () => renderLinkedPlans());

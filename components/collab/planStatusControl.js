// An item's plan status, which is also the control that changes it: "🔒 Confirmed ▾".
// The same control is on plan tiles, in the conversations panel and in the detail view.
// People who can only view the plan see the status as a plain label.
import { state, getRecordById } from '../../state.js';
import { planText } from '../../utils/planWording.js';
import { cannotEditPlan, isPlanGuest } from '../../utils/planAccess.js';
import { getGuestPage, guestRole } from '../../utils/guestPage.js';
import { GUEST_ROLES } from '../../utils/guestPageData.mjs';
import { PLAN_ITEM_STATUSES, getPlanItemStatus, isAdditionalInstance } from '../../utils/planItemStatus.js';
import { collabIdeaStageActions, collabStageOf, COLLAB_STAGE_LABELS, isPublicIdeaRecord } from '../publicCatalog.js';
import { openStatusMenu, returnStatusFocus, wireStatusControl } from './statusMenu.js';
import { removePlanItem, setPlanItemStatus } from '../planItemActions.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const itemName = (id) => getRecordById(id)?.fields?.Name || 'this item';

function stageActions(id) {
    const record = getRecordById(id);
    return record && isPublicIdeaRecord(record) ? collabIdeaStageActions(record) : [];
}

function stageLabel(id) {
    const record = getRecordById(id);
    return (record && COLLAB_STAGE_LABELS[collabStageOf(record)]) || 'Community idea';
}

/**
 * The status of an item, to place in a tile, the panel or the detail view.
 * @param {'tile'|'panel'|'detail'} place
 * An item that isn't in the plan has no plan status, so this is empty for it. The panel
 * still offers store admins the steps for a community idea.
 */
export function planStatusHTML(id, place) {
    const status = PLAN_ITEM_STATUSES.find(s => s.id === getPlanItemStatus(state, id));
    const canChange = !!status && !cannotEditPlan();
    const onPhoto = place === 'tile' ? 'compact-card-lifecycle-badge ' : '';
    const control = (part, badge, text, label) => `<button type="button" class="${onPhoto}plan-status ${badge}" data-plan-status-id="${esc(id)}" data-place="${place}" data-part="${part}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(label)}" title="${esc(label)}">${text}<span class="plan-status-caret" aria-hidden="true">▾</span></button>`;
    let html = '';
    // Guests of an event see what an item is to them, instead of that it is confirmed.
    const role = status?.id === 'confirmed' && isPlanGuest() && getGuestPage() ? GUEST_ROLES.find(each => each.id === guestRole(id)) : null;
    if (role) {
        html = `<span class="${onPhoto}plan-status is-static ${status.badgeClass} guest-role-${role.id}" data-plan-status-id="${esc(id)}" data-place="${place}" data-part="plan"><span aria-hidden="true">${role.icon}</span> ${role.label}</span>`;
    } else if (status) {
        const text = `<span aria-hidden="true">${status.icon}</span> ${status.label}`;
        html = canChange
            ? control('plan', status.badgeClass, text, `Status: ${status.label}. Change the status of ${itemName(id)}`)
            : `<span class="${onPhoto}plan-status is-static ${status.badgeClass}" data-plan-status-id="${esc(id)}" data-place="${place}" data-part="plan">${text}</span>`;
    }
    if (place === 'panel' && !canChange && stageActions(id).length) {
        const label = stageLabel(id);
        html += control('stage', 'lifecycle-idea', esc(label), `${label}. Choose the next step for ${itemName(id)}`);
    }
    return html;
}

/** Re-draw the status wherever it is showing (for one item, or all of them). */
export function refreshPlanStatuses(id = null) {
    document.querySelectorAll('.plan-status[data-plan-status-id]').forEach(el => {
        if (id && el.dataset.planStatusId !== id) return;
        const draft = document.createElement('template');
        draft.innerHTML = planStatusHTML(el.dataset.planStatusId, el.dataset.place);
        const next = [...draft.content.children].find(c => c.dataset.part === el.dataset.part);
        if (next?.className === el.className) return; // same status: keep the element and its focus
        const focused = document.activeElement === el;
        if (next) el.replaceWith(next); else el.remove();
        if (focused) next?.focus({ preventScroll: true });
    });
}

function findControl({ planStatusId, place, part }) {
    return document.querySelector(`button.plan-status[data-plan-status-id="${CSS.escape(planStatusId)}"][data-place="${place}"][data-part="${part}"]`);
}

function buildSections(id, place, part) {
    const sections = [];
    if (part === 'plan') {
        const current = getPlanItemStatus(state, id);
        const fixed = isAdditionalInstance(id, getRecordById(id));
        sections.push({ label: 'Status', entries: PLAN_ITEM_STATUSES.map(s => ({
            icon: s.icon, text: s.label, checked: s.id === current,
            note: fixed && s.id === 'idea' ? 'Not for an additional instance' : '',
            run: () => (s.id === current ? null : setPlanItemStatus(id, s.id))
        })) });
        // Only once the event's guests have been set up; before that everyone sees every item.
        if (getGuestPage() && state.cart.lockedItems.has(id)) {
            sections.push({ label: 'For guests', visibleLabel: true, entries: GUEST_ROLES.map(role => ({
                icon: role.icon, text: role.label, checked: role.id === guestRole(id),
                run: async () => (await import('../presentation/guestPage.js')).setGuestRole(id, role.id)
            })) });
        }
        const entries = [];
        if (state.session?.id && state.session.user?.id) {
            entries.push({ icon: '↪', text: planText('Move to another {plan}'), run: async () => {
                const record = getRecordById(id);
                const { showMoveItemDialog } = await import('../moveItemDialog.js');
                if (await showMoveItemDialog(id) && place === 'detail') (await import('../modal.js')).refreshModalInPlanState(record);
            } });
        }
        // The detail view keeps Remove in its "…" menu.
        if (place !== 'detail') entries.push({ icon: '✕', text: planText('Remove from {plan}'), danger: true, run: () => removePlanItem(id) });
        if (entries.length) sections.push({ label: '', entries });
    }
    const steps = stageActions(id);
    if (steps.length) {
        sections.push({ label: `Community idea: ${stageLabel(id)}`, visibleLabel: true, entries: steps.map(step => {
            const [icon, ...text] = step.label.split(' ');
            return { icon, text: text.join(' '), run: step.run };
        }) });
    }
    return sections;
}

/** Open the menu for a status control. */
export function openPlanStatusMenu(control) {
    const key = { ...control.dataset };
    openStatusMenu({
        control,
        find: () => findControl(key),
        label: `Status of ${itemName(key.planStatusId)}`,
        sections: buildSections(key.planStatusId, key.place, key.part)
    });
}

let wired = false;
export function initPlanStatusControl() {
    if (wired) return;
    wired = true;
    // Using the status never also opens the tile under it.
    // Linked plans have their own control, in presentation/planPackages.js.
    wireStatusControl('button.plan-status[data-plan-status-id]', openPlanStatusMenu);
    document.addEventListener('planStateChanged', () => {
        refreshPlanStatuses();
        returnStatusFocus();
    });
    for (const event of ['plan-access-changed', 'plan-remote-applied']) window.addEventListener(event, () => refreshPlanStatuses());
}

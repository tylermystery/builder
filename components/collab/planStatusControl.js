// An item's plan status, which is also the control that changes it: "🔒 Confirmed ▾".
// The same control is on plan tiles, in the conversations panel and in the detail view.
// People who can only view the plan see the status as a plain label.
import { state, getRecordById } from '../../state.js';
import { isPlanReadOnly } from '../../utils/planAccess.js';
import { PLAN_ITEM_STATUSES, getPlanItemStatus, isAdditionalInstance } from '../../utils/planItemStatus.js';
import { collabIdeaStageActions, collabStageOf, COLLAB_STAGE_LABELS, isPublicIdeaRecord } from '../publicCatalog.js';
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
    const canChange = !!status && !isPlanReadOnly();
    const onPhoto = place === 'tile' ? 'compact-card-lifecycle-badge ' : '';
    const control = (part, badge, text, label) => `<button type="button" class="${onPhoto}plan-status ${badge}" data-plan-status-id="${esc(id)}" data-place="${place}" data-part="${part}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(label)}" title="${esc(label)}">${text}<span class="plan-status-caret" aria-hidden="true">▾</span></button>`;
    let html = '';
    if (status) {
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
    document.querySelectorAll('.plan-status').forEach(el => {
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
        const entries = [];
        if (state.session?.id && state.session.user?.id) {
            entries.push({ icon: '↪', text: 'Move to another plan', run: async () => {
                const record = getRecordById(id);
                const { showMoveItemDialog } = await import('../moveItemDialog.js');
                if (await showMoveItemDialog(id) && place === 'detail') (await import('../modal.js')).refreshModalInPlanState(record);
            } });
        }
        // The detail view keeps Remove in its "…" menu.
        if (place !== 'detail') entries.push({ icon: '✕', text: 'Remove from plan', danger: true, run: () => removePlanItem(id) });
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

let openMenu = null;
let returnTo = null;

/** The control may have been drawn again. Leave focus alone if it has moved on. */
function restoreFocus(key) {
    if (!document.activeElement || document.activeElement === document.body) findControl(key)?.focus({ preventScroll: true });
}

/** Open the menu for a status control. */
export function openPlanStatusMenu(control) {
    openMenu?.close();
    const key = { ...control.dataset };
    const id = key.planStatusId;
    const sections = buildSections(id, key.place, key.part);
    if (!sections.length) return;

    // A native dialog: it sits above the detail view and the panel, and keeps focus inside.
    const dialog = document.createElement('dialog');
    dialog.className = 'plan-status-menu';
    dialog.setAttribute('aria-label', `Status of ${itemName(id)}`);
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', `Status of ${itemName(id)}`);
    dialog.appendChild(menu);
    sections.forEach((section, i) => {
        if (i) menu.insertAdjacentHTML('beforeend', '<div class="plan-status-divider" role="separator"></div>');
        const group = document.createElement('div');
        group.setAttribute('role', 'group');
        if (section.label) group.setAttribute('aria-label', section.label);
        if (section.visibleLabel) group.insertAdjacentHTML('beforeend', `<div class="plan-status-group-label" aria-hidden="true">${esc(section.label)}</div>`);
        for (const entry of section.entries) {
            const b = document.createElement('button');
            b.type = 'button';
            b.tabIndex = -1;
            const isChoice = entry.checked !== undefined;
            b.setAttribute('role', isChoice ? 'menuitemradio' : 'menuitem');
            if (isChoice) b.setAttribute('aria-checked', String(entry.checked));
            if (entry.note) b.setAttribute('aria-disabled', 'true');
            b.className = `plan-status-option${entry.danger ? ' is-danger' : ''}`;
            b.innerHTML = `<span class="plan-status-icon" aria-hidden="true">${esc(entry.icon)}</span><span class="plan-status-text">${esc(entry.text)}${entry.note ? `<small>${esc(entry.note)}</small>` : ''}</span>${entry.checked ? '<span class="plan-status-check" aria-hidden="true">✓</span>' : ''}`;
            b.addEventListener('click', () => { if (!entry.note) choose(entry); });
            group.appendChild(b);
        }
        menu.appendChild(group);
    });

    const options = [...menu.querySelectorAll('button')];
    const position = () => {
        const anchor = findControl(key) || (control.isConnected ? control : null);
        if (!anchor) return;
        const at = anchor.getBoundingClientRect();
        const { offsetWidth: w, offsetHeight: h } = dialog;
        const gap = 6, edge = 8;
        const below = at.bottom + gap;
        const top = below + h <= innerHeight - edge ? below : at.top - gap - h;
        dialog.style.top = `${Math.max(edge, Math.min(top, innerHeight - edge - h))}px`;
        dialog.style.left = `${Math.max(edge, Math.min(at.left, innerWidth - edge - w))}px`;
    };
    async function choose(entry) {
        dialog.close();
        try {
            await entry.run();
        } catch (error) {
            console.error('[Plan status] Could not apply the change:', error);
            (await import('../../ui.js')).showToast('That change didn’t go through. Please try again.', 4000, 'error');
        }
        restoreFocus(key);
        returnTo = key; // the panel draws itself again shortly after a change
        setTimeout(() => { if (returnTo === key) returnTo = null; }, 1000);
    }
    dialog.addEventListener('keydown', (e) => {
        e.stopPropagation(); // Escape closes the menu, not the view under it
        const i = options.indexOf(document.activeElement);
        const to = { ArrowDown: (i + 1) % options.length, ArrowUp: (i - 1 + options.length) % options.length, Home: 0, End: options.length - 1 }[e.key];
        if (to !== undefined) { e.preventDefault(); options[to].focus(); }
        else if (e.key === 'Tab') { e.preventDefault(); dialog.close(); }
    });
    dialog.addEventListener('click', (e) => { e.stopPropagation(); if (e.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => {
        window.removeEventListener('resize', position);
        document.removeEventListener('scroll', position, true);
        findControl(key)?.setAttribute('aria-expanded', 'false');
        dialog.remove();
        if (openMenu === dialog) openMenu = null;
    });
    document.body.appendChild(dialog);
    openMenu = dialog;
    control.setAttribute('aria-expanded', 'true');
    dialog.showModal();
    position();
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    (options.find(b => b.getAttribute('aria-checked') === 'true') || options[0]).focus({ preventScroll: true });
}

let wired = false;
export function initPlanStatusControl() {
    if (wired) return;
    wired = true;
    const controlOf = (e) => {
        const control = e.target.closest?.('button.plan-status');
        return control && !control.closest('.merge-mode-active') ? control : null; // combining: a tile is being picked
    };
    // Capture phase, so using the status never also opens the tile under it.
    document.addEventListener('click', (e) => {
        const control = controlOf(e);
        if (!control) return;
        e.preventDefault();
        e.stopPropagation();
        openPlanStatusMenu(control);
    }, true);
    document.addEventListener('keydown', (e) => {
        if (!['Enter', ' ', 'ArrowDown'].includes(e.key)) return;
        const control = controlOf(e);
        if (!control) return;
        e.preventDefault();
        e.stopPropagation();
        openPlanStatusMenu(control);
    }, true);
    document.addEventListener('planStateChanged', () => {
        refreshPlanStatuses();
        if (returnTo) setTimeout(restoreFocus, 0, returnTo);
    });
}

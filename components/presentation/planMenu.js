// FILE: components/presentation/planMenu.js
// Plan options (☰) menu in the presentation view's summary header.
//
// The plan panel's menu (#share-menu-dropdown) stays the single source of truth:
// each time this menu opens it copies that menu's current options (with the same
// labels and visibility), and choosing one runs the plan panel's own action. That
// keeps both menus identical as options are added or change. The plan panel is
// hidden in presentation view, so the two actions that would open UI inside it
// (Copy Link feedback, Invite Collaborator) are handled here instead.
//
// Guests have a shorter menu of their own (guestMenu.js), opened from ⋯ in the page's header.

import { state } from '../../state.js';
import { buildPlanShareUrl } from '../../utils/planShareLinks.js';
import { preparePlanOptionsMenu } from '../sidebar.js';
import { planText } from '../../utils/planWording.js';
import { ensurePlan } from '../../api.js';
import { hasPlan, isPlanGuest } from '../../utils/planAccess.js';
import { syncControls } from '../../utils/celebrationSettings.js';
import { copyPlanLink, fillGuestMenu, runGuestOption } from './guestMenu.js';

const BTN_ID = 'presentation-plan-menu-btn';
const MENU_ID = 'presentation-plan-menu';
const FOLDS = ['.plan-menu-more', '.plan-menu-games'];

let initialized = false;
let menuBtn = null;
let guestBtn = null;
let anchor = null; // the button it was opened from
let menuEl = null;

function sourceMenu() {
    return document.getElementById('share-menu-dropdown');
}

function isHidden(el) {
    return el.style.display === 'none' || el.hidden;
}

function isOpen() {
    return !!menuEl && !menuEl.hidden;
}

/** Copy the plan panel's menu (current options and visibility) into this one. */
function renderMenu() {
    const source = sourceMenu();
    if (!menuEl || !source) return;
    syncControls();
    if (isPlanGuest()) { fillGuestMenu(menuEl, source); return; }
    const open = Object.fromEntries(FOLDS.map(fold => [fold, !menuEl.hidden && !!menuEl.querySelector(fold)?.open])); // drawn again while in use
    menuEl.replaceChildren();
    for (const child of source.children) {
        if (isHidden(child)) continue;
        const copy = child.cloneNode(true);
        // What is under "More" is copied the same way, without what is hidden now.
        copy.querySelectorAll('*').forEach(el => { if (isHidden(el)) el.remove(); });
        for (const el of [copy, ...copy.querySelectorAll('[id]')]) {
            if (el.matches('button')) {
                el.setAttribute('role', 'menuitem');
                if (el.id) el.dataset.sourceId = el.id;
            }
            el.removeAttribute('id');
        }
        menuEl.appendChild(copy);
    }
    for (const fold of FOLDS) { const details = menuEl.querySelector(fold); if (details) details.open = open[fold]; }
    syncControls(); // a copied list doesn't keep what was chosen in it
    // Drop dividers left with nothing after them (or stacked together).
    const kids = Array.from(menuEl.children);
    kids.forEach((el, i) => {
        if (!el.matches('hr')) return;
        const next = kids.slice(i + 1).find(k => k.isConnected);
        if (!next || next.matches('hr')) el.remove();
    });

    // Update Go Live item state if present
    const goliveItem = menuEl.querySelector('[data-source-id="share-golive-btn"]');
    if (goliveItem) {
        const isLive = !!state.stream?.isActive;
        if (isLive) {
            goliveItem.innerHTML = '<span class="menu-item-icon">&#9209;</span> End Stream';
            goliveItem.classList.add('plan-menu-danger');
        } else {
            goliveItem.innerHTML = '<span class="menu-item-icon">&#128249;</span> Go Live';
            goliveItem.classList.remove('plan-menu-danger');
        }
    }
}

function positionMenu() {
    if (!anchor || !menuEl) return;
    const rect = anchor.getBoundingClientRect();
    const margin = 10;
    menuEl.style.top = `${Math.round(rect.bottom + 8)}px`;
    const width = menuEl.offsetWidth || 240;
    const left = Math.min(Math.max(margin, rect.right - width), window.innerWidth - width - margin);
    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.maxHeight = `${Math.max(160, window.innerHeight - rect.bottom - 24)}px`;
}

function closeMenu({ focusButton = false } = {}) {
    if (!isOpen()) return;
    menuEl.hidden = true;
    anchor?.setAttribute('aria-expanded', 'false');
    if (focusButton) anchor?.focus();
}

function openMenu(button) {
    if (!menuEl || !hasPlan()) return;
    anchor = button;
    const publishing = preparePlanOptionsMenu();
    renderMenu();
    menuEl.hidden = false;
    anchor.setAttribute('aria-expanded', 'true');
    positionMenu();
    menuEl.querySelector('button:not(:disabled)')?.focus();
    // Publish options depend on a quick lookup; refresh them if the menu is still open.
    Promise.resolve(publishing).then(() => {
        if (isOpen()) { renderMenu(); positionMenu(); }
    });
}

async function runOption(sourceId) {
    closeMenu({ focusButton: ['plan-link-package-btn', 'plan-duplicate-btn'].includes(sourceId) });
    if (!await ensurePlan()) return; // they all need a saved plan
    if (sourceId === 'share-copy-link-btn') {
        copyPlanLink();
        return;
    }
    if (sourceId === 'share-invite-btn') {
        // The presentation view's own Share button opens its invite modal.
        const shareBtn = document.getElementById('collaborators-add-share-btn');
        if (shareBtn) { shareBtn.click(); return; }
    }
    if (sourceId === 'share-golive-btn') {
        if (state.stream?.isActive) {
            const endBtn = document.getElementById('live-end-stream');
            if (endBtn) { endBtn.click(); return; }
        }
        const liveBtn = document.getElementById('live-go-live-btn');
        if (liveBtn) { liveBtn.click(); return; }
        return;
    }
    document.getElementById(sourceId)?.click();
}

/** Show the ☰ button only when the plan panel's menu would be available. */
function syncButtonVisibility() {
    if (!menuBtn) return;
    const show = hasPlan() && !!sourceMenu();
    menuBtn.hidden = !show;
    if (!show) closeMenu();
}

export function init() {
    if (initialized) { syncButtonVisibility(); return; }
    const headerRight = document.getElementById('presentation-header-right');
    if (!headerRight || !sourceMenu()) return;
    initialized = true;

    menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.id = BTN_ID;
    menuBtn.className = 'presentation-plan-menu-btn';
    menuBtn.title = planText('{Plan} Options');
    menuBtn.setAttribute('aria-label', planText('{Plan} options'));
    menuBtn.setAttribute('aria-haspopup', 'menu');
    menuBtn.setAttribute('aria-expanded', 'false');
    menuBtn.setAttribute('aria-controls', MENU_ID);
    menuBtn.innerHTML = '<span class="hamburger-icon" aria-hidden="true">&#9776;</span>';
    headerRight.appendChild(menuBtn);

    menuEl = document.createElement('div');
    menuEl.id = MENU_ID;
    menuEl.className = 'hamburger-dropdown plan-menu-dropdown presentation-plan-menu';
    menuEl.setAttribute('role', 'menu');
    menuEl.setAttribute('aria-label', planText('{Plan} options'));
    menuEl.hidden = true;
    document.body.appendChild(menuEl);

    guestBtn = document.getElementById('event-menu-btn');
    for (const button of [menuBtn, guestBtn]) button?.addEventListener('click', e => {
        e.stopPropagation();
        if (isOpen()) closeMenu(); else openMenu(button);
    });
    menuEl.addEventListener('click', e => {
        e.stopPropagation();
        const own = e.target.closest('[data-guest-option]');
        if (own) { closeMenu({ focusButton: true }); runGuestOption(own.dataset.guestOption); return; }
        const item = e.target.closest('[data-source-id]');
        if (item && !item.disabled) runOption(item.dataset.sourceId);
    });
    document.addEventListener('click', e => {
        if (isOpen() && !menuEl.contains(e.target) && !anchor.contains(e.target)) closeMenu();
    });
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !isOpen()) return;
        e.stopPropagation(); // closes the menu, not the event behind it
        closeMenu({ focusButton: true });
    }, true);
    window.addEventListener('resize', () => { if (isOpen()) positionMenu(); });
    window.addEventListener('scroll', e => { if (isOpen() && !menuEl.contains(e.target)) closeMenu(); }, true);
    window.addEventListener('plan-archived-changed', () => { if (isOpen()) renderMenu(); });
    document.addEventListener('sessionReady', syncButtonVisibility);

    syncButtonVisibility();
}

export function cleanup() {
    closeMenu();
}

// The item window's shared furniture: the footer that stays in view (price, how it
// adds up, quantity and the main action), the "…" menu, and the one-line rows for
// schedule, notes and details. modal.js decides what an item needs; this draws it.
import { state } from '../state.js';
import { isPlanGuest } from '../utils/planAccess.js';
import { itemWhen } from '../utils/itemTimes.mjs';
import { describeQuantity, formatMoney, formatPriceChange, keyFacts } from '../utils/priceBreakdown.mjs';

const byId = id => document.getElementById(id);

function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
}

/* ---------- Footer price ---------- */

/**
 * @param {Object} price
 * @param {number|null} price.total - null when there is no price to show
 * @param {string} [price.text] - shown instead of the total ("Price unavailable")
 * @param {string} [price.note] - overrides the "8 guests × $79.00" line
 */
export function renderFooterPrice({ total, text, note, lines = [], unit = 0, quantity = 1, pricingType = '', minimum = 1 }) {
    const button = byId('modal-footer-price');
    const panel = byId('modal-price-breakdown');
    if (!button || !panel) return;
    const totalText = text ?? (total === null ? '' : total > 0 ? formatMoney(total) : 'Free');
    const noteText = note ?? (total > 0 ? describeQuantity({ quantity, unit, pricingType, minimum }) : '');
    // Only write what changed, so the total isn't announced again for nothing.
    const totalEl = button.querySelector('.footer-price-total');
    if (totalEl.textContent !== totalText) totalEl.textContent = totalText;
    button.querySelector('.footer-price-note').textContent = noteText;

    const explained = total > 0 && lines.length > 0 && (lines.length > 1 || quantity !== 1);
    button.disabled = !explained;
    button.classList.toggle('has-breakdown', explained);
    panel.replaceChildren();
    if (!explained) {
        setBreakdownOpen(false);
        return;
    }
    const row = (label, value, className = '') => {
        const el = make('div', `price-breakdown-row ${className}`.trim());
        el.append(make('dt', '', label), make('dd', '', value));
        return el;
    };
    const list = make('dl', 'price-breakdown-list');
    lines.forEach(line => list.append(row(
        line.percent ? `${line.label} (${line.percent > 0 ? '+' : '−'}${Math.abs(line.percent)}%)` : line.label,
        line.base ? formatMoney(line.amount) : formatPriceChange(line.amount)
    )));
    if (quantity !== 1) list.append(row('Quantity', `× ${quantity}`));
    list.append(row('Total', formatMoney(total), 'is-total'));
    panel.append(list);
}

function setBreakdownOpen(open) {
    const button = byId('modal-footer-price');
    const panel = byId('modal-price-breakdown');
    if (!button || !panel) return;
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
}

/* ---------- Footer visibility and "…" menu ---------- */

function setMenuOpen(open) {
    const toggle = byId('modal-more-toggle');
    const panel = byId('modal-more-panel');
    if (!toggle || !panel) return;
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
}

export function showItemFooter(visible) {
    const footer = byId('modal-footer');
    if (!footer) return;
    bindOnce(footer);
    footer.hidden = !visible;
    if (!visible) {
        setMenuOpen(false);
        setBreakdownOpen(false);
    }
    reportFooterSpace();
}

/** Show the "…" button only when something in its menu can be used. */
export function syncMoreMenu(allowed = true) {
    const more = byId('modal-more');
    if (!more) return;
    const usable = [...byId('modal-more-panel').children]
        .some(el => !el.classList.contains('hidden') && el.style.display !== 'none');
    more.hidden = !(allowed && usable);
    setMenuOpen(false);
}

/** Put the footer back to how an ordinary item uses it. */
export function resetItemFooter() {
    const footer = byId('modal-footer');
    if (!footer) return;
    delete footer.dataset.kind;
    const addButton = byId('modal-add-to-plan-btn');
    const more = byId('modal-more');
    if (addButton && more?.contains(addButton)) more.before(addButton);
    if (addButton) addButton.style.display = '';
    if (more) more.hidden = true;
    renderFooterPrice({ total: null });
    showItemFooter(false);
}

/** Events and donations have their own main action, so Add to Plan moves into the menu. */
export function moveAddToPlanIntoMenu() {
    const addButton = byId('modal-add-to-plan-btn');
    const panel = byId('modal-more-panel');
    if (addButton && panel) panel.prepend(addButton);
}

// On narrow windows the chat bubble would sit on top of the footer, so it moves above it.
function reportFooterSpace() {
    const footer = byId('modal-footer');
    const showing = !!footer && !footer.hidden && !!byId('detail-modal-overlay')?.classList.contains('active');
    document.body.classList.toggle('item-footer-showing', showing);
    if (!showing) return;
    requestAnimationFrame(() => {
        const top = footer.getBoundingClientRect().top;
        if (top > 0) document.documentElement.style.setProperty('--item-footer-clearance', `${Math.max(0, Math.round(window.innerHeight - top))}px`);
    });
}

let bound = false;
function bindOnce(footer) {
    if (bound) return;
    bound = true;
    byId('modal-footer-price').addEventListener('click', () => setBreakdownOpen(byId('modal-price-breakdown').hidden));
    const more = byId('modal-more');
    byId('modal-more-toggle').addEventListener('click', event => {
        event.stopPropagation();
        setMenuOpen(byId('modal-more-panel').hidden);
    });
    byId('modal-more-panel').addEventListener('click', event => {
        if (event.target.closest('button')) setTimeout(() => setMenuOpen(false), 0);
    });
    document.addEventListener('click', event => { if (!more.contains(event.target)) setMenuOpen(false); });
    // Escape closes what is open in the footer first, then the window.
    window.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || footer.hidden) return;
        const menuOpen = !byId('modal-more-panel').hidden;
        const planMenu = footer.querySelector('.in-plan-instance-menu[open]');
        if (!menuOpen && !planMenu && byId('modal-price-breakdown').hidden) return;
        event.stopImmediatePropagation();
        if (planMenu) {
            planMenu.open = false;
            planMenu.querySelector('summary').focus();
            return;
        }
        setMenuOpen(false);
        setBreakdownOpen(false);
        byId(menuOpen ? 'modal-more-toggle' : 'modal-footer-price').focus();
    }, true);
    new ResizeObserver(reportFooterSpace).observe(footer);
    window.addEventListener('resize', reportFooterSpace);
    new MutationObserver(reportFooterSpace).observe(byId('detail-modal-overlay'), { attributes: true, attributeFilter: ['class'] });
    ['modal-item-time-container', 'modal-notes-container'].forEach(id => byId(id)?.addEventListener('change', updateRowSummaries));
    byId('modal-description-more')?.addEventListener('click', () => {
        setDescriptionOpen(!byId('modal-item-description').classList.contains('is-open'));
    });
}

/* ---------- One-line rows ---------- */

function setRowValue(containerId, value, prompt) {
    const el = document.querySelector(`#${containerId} .modal-row-value`);
    if (!el) return;
    el.textContent = value || prompt;
    el.classList.toggle('is-empty', !value);
}

/** Show the saved date and note on their closed rows. */
export function updateRowSummaries() {
    const schedule = byId('modal-item-time-container');
    // An event's guests read when an item is; they have nothing to set (css/plan-guests.css).
    const overlay = byId('detail-modal-overlay');
    const toRead = isPlanGuest() && !!overlay?.classList.contains('is-plan-item');
    byId('modal-time-toggle')?.toggleAttribute('disabled', toRead);
    const id = overlay?.dataset.recordId;
    const when = toRead ? itemWhen(state.cart.lockedItems.get(id) || state.cart.items.get(id), { eventDate: state.eventDetails.combined.get('date') })
        : [byId('modal-item-date')?.value, byId('modal-item-start-time')?.value].filter(Boolean).join(', ');
    setRowValue('modal-item-time-container', when, schedule?.dataset.hasCalendar === 'true' ? 'See availability' : 'Add a date and time');
    setRowValue('modal-notes-container', byId('modal-item-note')?.value.trim().replace(/\s+/g, ' ') || '', 'Add a note');
}

/** Name what is inside Additional details, or hide the section when nothing is. */
export function setDetailsSummary(labels) {
    const section = byId('modal-details-section');
    if (!section) return;
    section.style.display = labels.length ? '' : 'none';
    setRowValue('modal-details-section', labels.join(' · '), '');
}

/* ---------- Name and description ---------- */

export function renderKeyFacts(fields, minimum) {
    const list = byId('modal-key-facts');
    if (!list) return;
    const facts = fields ? keyFacts(fields, minimum) : [];
    list.replaceChildren(...facts.map(fact => make('li', '', fact)));
    list.hidden = facts.length === 0;
}

function setDescriptionOpen(open) {
    byId('modal-item-description').classList.toggle('is-open', open);
    const more = byId('modal-description-more');
    more.textContent = open ? 'Show less' : 'Read more';
    more.setAttribute('aria-expanded', String(open));
}

/** Shorten a long description, with "Read more". `open` keeps text an option just added in view. */
export function fitDescription({ open = false } = {}) {
    const description = byId('modal-item-description');
    const more = byId('modal-description-more');
    if (!description || !more) return;
    description.classList.remove('is-long');
    const lineHeight = parseFloat(getComputedStyle(description).lineHeight) || 22;
    const long = description.scrollHeight > lineHeight * 7.5;
    description.classList.toggle('is-long', long);
    more.hidden = !long;
    setDescriptionOpen(long && open);
}

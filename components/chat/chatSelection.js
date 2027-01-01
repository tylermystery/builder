// Picking several chats and tasks in the conversations panel, and the bar for what to do with them.
//
//   touch     hold one                      then tap others
//   computer  right-click one, or its ✓     then click others; Shift picks all in between
//   keyboard  the ✓ button, or Select in a message's ⋯ menu
//
// Anything with data-pick="<key>" in the list can be picked. The panel draws the list; this only marks it.
import { MOST_PICKED } from '../../utils/chatOrganize.mjs';

const HOLD_MS = 500;
const HOLD_MOVE = 10;
const LEAVE_ALONE = 'input, textarea, select, .ucp-emoji-picker, .ucp-more-menu';

let options = null; // { list, mayPick, entryFor, actions }
let picked = new Map(); // key → true, in the order picked
let last = null;
let bar = null;
let busy = false;
let hold = null;
let swallowClick = 0;

export const isSelecting = () => picked.size > 0 || !!bar?.isConnected;
export const pickedEntries = () => [...picked.keys()].map(key => options.entryFor(key)).filter(Boolean);
const cards = () => [...options.list.querySelectorAll('[data-pick]')];

/** The ✓ on a chat or task. Add it to the element that carries data-pick. */
export function createPickButton(key, name) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ucp-pick';
    button.dataset.pickButton = key;
    button.setAttribute('role', 'checkbox');
    button.setAttribute('aria-label', `Select “${name.length > 50 ? `${name.slice(0, 50)}…` : name}”`);
    button.title = 'Select';
    button.innerHTML = '<span aria-hidden="true">✓</span>';
    return button;
}

/** Mark what is picked. Call after drawing the list; what is no longer there is dropped. */
export function markPicked() {
    if (!options) return;
    for (const key of picked.keys()) if (!options.entryFor(key)) picked.delete(key);
    options.list.classList.toggle('can-pick', options.mayPick());
    for (const card of cards()) {
        const on = picked.has(card.dataset.pick);
        card.classList.toggle('is-picked', on);
        card.querySelector(`[data-pick-button="${CSS.escape(card.dataset.pick)}"]`)?.setAttribute('aria-checked', String(on));
    }
    drawBar();
}

export function startSelecting(keys) {
    if (!options?.mayPick()) return;
    keys.slice(0, MOST_PICKED).forEach(key => picked.set(key, true));
    last = keys.at(-1) || null;
    openBar();
    markPicked();
}

export function stopSelecting() {
    picked = new Map();
    last = null;
    busy = false;
    const wasIn = bar?.contains(document.activeElement);
    bar?.remove();
    bar = null;
    document.getElementById('unified-chat-panel')?.classList.remove('is-selecting');
    if (options) markPicked();
    if (wasIn) options.list.focus({ preventScroll: true });
}

function toggle(key, { range = false } = {}) {
    if (busy) return;
    if (!isSelecting()) { startSelecting([key]); return; }
    if (range && last && last !== key) {
        const keys = cards().map(card => card.dataset.pick);
        const [from, to] = [keys.indexOf(last), keys.indexOf(key)].sort((a, b) => a - b);
        if (from >= 0) keys.slice(from, to + 1).forEach(one => { if (picked.size < MOST_PICKED) picked.set(one, true); });
    } else if (picked.has(key)) picked.delete(key);
    else if (picked.size < MOST_PICKED) picked.set(key, true);
    last = key;
    markPicked();
}

function openBar() {
    if (bar) return;
    bar = document.createElement('div');
    bar.id = 'ucp-select-bar';
    bar.className = 'ucp-select-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Selected messages and tasks');
    bar.innerHTML = `<div class="ucp-select-top"><strong role="status"></strong><button type="button" data-do="cancel">Cancel</button></div><div class="ucp-select-actions"></div>`;
    bar.addEventListener('click', async event => {
        const button = event.target.closest('button');
        if (!button || busy) return;
        if (button.dataset.do === 'cancel') { stopSelecting(); return; }
        const action = options.actions(pickedEntries()).find(({ id }) => id === button.dataset.do);
        if (!action || action.disabled) return;
        busy = true;
        bar.setAttribute('aria-busy', 'true');
        try { await action.run(pickedEntries(), button); } finally {
            busy = false;
            bar?.removeAttribute('aria-busy');
            if (bar) drawBar();
        }
    });
    options.list.after(bar);
    document.getElementById('unified-chat-panel')?.classList.add('is-selecting');
}

function drawBar() {
    if (!bar) return;
    const entries = pickedEntries();
    bar.querySelector('strong').textContent = entries.length ? `${entries.length} selected` : 'Tap messages to select';
    const row = bar.querySelector('.ucp-select-actions');
    const html = options.actions(entries).map(({ id, icon, label, disabled, title }) => `<button type="button" data-do="${id}"${disabled ? ' disabled' : ''}${title ? ` title="${title}"` : ''}><span aria-hidden="true">${icon}</span>${label}</button>`).join('');
    if (row._html === html) return;
    const focused = row.contains(document.activeElement) ? document.activeElement.dataset.do : null;
    row.innerHTML = row._html = html;
    if (focused) row.querySelector(`[data-do="${focused}"]`)?.focus();
}

function dropHold() {
    clearTimeout(hold?.timer);
    hold?.card.classList.remove('is-held');
    hold = null;
}

/**
 * @param {{ list: HTMLElement, mayPick: () => boolean, entryFor: (key: string) => object|null,
 *           actions: (entries: object[]) => {id: string, icon: string, label: string, disabled?: boolean, title?: string, run: Function}[] }} setup
 */
export function initChatSelection(setup) {
    if (options) return;
    options = setup;
    const { list } = setup;
    list.tabIndex = -1;
    const cardOf = event => (options.mayPick() ? event.target.closest?.('[data-pick]') : null);

    list.addEventListener('pointerdown', event => {
        dropHold();
        const card = cardOf(event);
        if (!card || event.pointerType === 'mouse' || isSelecting() || event.target.closest(LEAVE_ALONE)) return;
        card.classList.add('is-held');
        hold = { card, x: event.clientX, y: event.clientY, timer: setTimeout(() => {
            dropHold();
            swallowClick = Date.now() + 800;
            try { navigator.vibrate?.(15); } catch { /* not supported */ }
            startSelecting([card.dataset.pick]);
        }, HOLD_MS) };
    });
    list.addEventListener('pointermove', event => { if (hold && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > HOLD_MOVE) dropHold(); });
    for (const name of ['pointerup', 'pointercancel', 'pointerleave']) list.addEventListener(name, dropHold);

    list.addEventListener('contextmenu', event => {
        const card = cardOf(event);
        if (!card) return;
        if (hold || swallowClick > Date.now()) { event.preventDefault(); return; } // a phone's own menu for a hold
        // The browser's menu stays for links, pictures, text boxes and selected text.
        if (event.target.closest(`${LEAVE_ALONE}, a, img`) || String(window.getSelection?.() || '').trim()) return;
        event.preventDefault();
        toggle(card.dataset.pick);
    });

    // Before anything else that listens for clicks, since a task's name and status do so for the whole page.
    window.addEventListener('click', event => {
        if (!list.contains(event.target)) return;
        if (swallowClick > Date.now()) { swallowClick = 0; event.preventDefault(); event.stopPropagation(); return; }
        const button = event.target.closest?.('[data-pick-button]');
        const card = cardOf(event);
        if (!card || (!button && !isSelecting()) || (isSelecting() && event.target.closest('.ucp-edit-input'))) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) window.getSelection?.()?.removeAllRanges();
        toggle(card.dataset.pick, { range: event.shiftKey });
    }, true);

    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !isSelecting() || busy || document.querySelector('dialog[open]')) return;
        event.stopImmediatePropagation();
        stopSelecting();
    }, true);
}

// ===== Undo =====

let undoTimer = null;

/** Say what was done, with a way back for a while. It waits while it is pointed at or focused. */
export function offerUndo(text, undo, { seconds = 12 } = {}) {
    document.getElementById('ucp-undo')?.remove();
    clearTimeout(undoTimer);
    const note = document.createElement('div');
    note.id = 'ucp-undo';
    note.className = 'ucp-undo';
    note.innerHTML = '<span role="status"></span><button type="button" data-undo>Undo</button><button type="button" data-close aria-label="Close">&times;</button>';
    const close = () => { clearTimeout(undoTimer); note.remove(); };
    const wait = () => { clearTimeout(undoTimer); undoTimer = setTimeout(() => { if (note.matches(':hover, :focus-within')) wait(); else close(); }, seconds * 1000); };
    options.list.after(note);
    note.querySelector('span').textContent = text;
    note.querySelector('[data-close]').addEventListener('click', close);
    note.querySelector('[data-undo]').addEventListener('click', async event => {
        clearTimeout(undoTimer);
        event.currentTarget.disabled = true;
        note.querySelector('span').textContent = 'Undoing…';
        const failed = await undo();
        note.querySelector('[data-undo]').remove();
        note.querySelector('span').textContent = failed ? 'Some of it couldn’t be undone. Reload to see how things are now.' : 'Undone.';
        undoTimer = setTimeout(close, failed ? 8000 : 2500);
    });
    wait();
}

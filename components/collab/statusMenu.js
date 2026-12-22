// The menu behind a status control: plan items ("🔒 Confirmed ▾") and tasks ("Pending ▾").
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let openMenu = null;
let returnTo = null; // finds the control that was used, for views that draw themselves again after a change

/** The control may have been drawn again. Leave focus alone if it has moved on. */
function restoreFocus(find) {
    if (!document.activeElement || document.activeElement === document.body) find()?.focus({ preventScroll: true });
}

/** Call after drawing controls again: focus goes back to the one that was just used. */
export function returnStatusFocus() {
    if (returnTo) setTimeout(restoreFocus, 0, returnTo);
}

/**
 * @param {{ control: HTMLElement, find: () => HTMLElement|null, label: string,
 *           sections: { label?: string, visibleLabel?: boolean, entries: object[] }[] }} options
 *   `find` returns the control as it is now, since a change may draw it again.
 *   An entry is { icon, text, checked?, note?, danger?, run }. With a note it can't be chosen.
 */
export function openStatusMenu({ control, find, label, sections }) {
    openMenu?.close();
    if (!sections.length) return;

    // A native dialog: it sits above the detail view and the panel, and keeps focus inside.
    const dialog = document.createElement('dialog');
    dialog.className = 'plan-status-menu';
    dialog.setAttribute('aria-label', label);
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', label);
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
        const anchor = find() || (control.isConnected ? control : null);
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
            console.error('[Status] Could not apply the change:', error);
            (await import('../../ui.js')).showToast('That change didn’t go through. Please try again.', 4000, 'error');
        }
        restoreFocus(find);
        returnTo = find; // the view draws itself again shortly after a change
        setTimeout(() => { if (returnTo === find) returnTo = null; }, 1000);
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
        find()?.setAttribute('aria-expanded', 'false');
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

/** Open the menu when a control matching `selector` is used, and nothing under it. */
export function wireStatusControl(selector, open) {
    const controlOf = (e) => {
        const control = e.target.closest?.(selector);
        return control && !control.closest('.merge-mode-active') ? control : null; // combining: a tile is being picked
    };
    const use = (e) => {
        const control = controlOf(e);
        if (!control) return;
        e.preventDefault();
        e.stopPropagation();
        open(control);
    };
    document.addEventListener('click', use, true);
    document.addEventListener('keydown', (e) => { if (['Enter', ' ', 'ArrowDown'].includes(e.key)) use(e); }, true);
}

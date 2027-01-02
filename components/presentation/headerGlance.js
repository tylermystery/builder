// The top of a plan at a glance, for the people who work on it: its date, its people and how far along it
// is, in a few short lines (#header-summary). Pressing one opens only its details under it; the button at the
// end of the title bar opens everything. Guests always have the whole event page, and never see this.
// It stays as it was left while the same plan is open, and starts folded for the next one.
import { state } from '../../state.js';
import { isPlanGuest } from '../../utils/planAccess.js';

const PARTS = ['about', 'people', 'status'];
const section = () => document.querySelector('.itinerary-header');
const part = name => document.querySelector(`#header-summary [data-opens="${name}"]`);
let open = ''; // '' (folded), 'all' or one of PARTS
let planId = null;
let onOpen = null;

/** Folds or unfolds the header to match `open`. */
function show() {
    const header = section();
    if (!header) return;
    const shown = isPlanGuest() ? 'all' : open;
    header.classList.toggle('expanded', !!shown);
    header.dataset.open = shown;
    header.querySelector('button.itinerary-accordion-icon')?.setAttribute('aria-expanded', String(!!shown));
    for (const name of PARTS) part(name)?.setAttribute('aria-expanded', String(shown === name));
}

/** Makes sure a part's details can be seen. What is already open stays open. */
export function openHeader(name = 'all') {
    if (open === 'all' || open === name) return;
    open = name;
    show();
    onOpen?.(name);
}

/** The button at the end of the title bar. */
export function toggleHeader() {
    open = open ? '' : 'all';
    show();
}

/** The plan was drawn: folded for a plan that wasn't open before. */
export function resetHeader() {
    if (planId !== state.session.id) {
        // A draft that gets its id on its first save is still the same plan.
        if (planId || !state.session.id) open = '';
        planId = state.session.id;
    }
    show();
}

/** What a part says. The same words aren't drawn twice, so a screen reader isn't interrupted. */
export function setGlance(name, html) {
    const text = part(name)?.querySelector('.glance-text');
    if (!text || text._drawn === html) return;
    text.innerHTML = text._drawn = html;
}

/** @param {{ opened: (part: string) => void, share: () => void }} actions */
export function initHeaderGlance({ opened, share }) {
    const summary = document.getElementById('header-summary');
    if (!summary || summary.onclick) return;
    onOpen = opened;
    summary.onclick = event => {
        const button = event.target.closest('button');
        if (!button) return;
        event.stopPropagation();
        if (button.id === 'glance-share-btn') { share(); return; }
        const name = button.dataset.opens;
        if (open === name) { open = ''; show(); } else openHeader(name);
    };
    window.addEventListener('plan-access-changed', show);
    show();
}

// The guest side of an event in its header: the ticket and what it includes for guests, and
// for collaborators one line on what guests pay, which opens "Guests & budget"
// (guestPageDialog.js). The rules are in utils/guestPageData.mjs, the sums in utils/guestBudget.mjs.
import { state, getRecordById } from '../../state.js';
import { CONSTANTS } from '../../config.js';
import { triggerSave } from '../../events.js';
import { getEffectiveMinQuantity } from '../../utils.js';
import { blockIfCannotEditPlan, cannotEditPlan } from '../../utils/planAccess.js';
import { getPlanLineTotal } from '../../utils/planPackageTotals.mjs';
import { generalTicket, isTicketed } from '../../utils/guestPageData.mjs';
import { getGuestPage, guestRole, showGuestPriceRules } from '../../utils/guestPage.js';
import { guestBudget, isPerGuest } from '../../utils/guestBudget.mjs';
import { formatMoney } from '../../utils/priceBreakdown.mjs';
import { syncPlanStateImmediate } from '../../utils/planStateSync.js';
import { openPlanDiscounts } from '../../utils/planPackageDiscounts.js';
import { element } from '../packages/packageView.js';
import { getPlanPackages, isPaidHere } from './planPackages.js';

const nameOf = id => getRecordById(id)?.fields?.Name || 'Unavailable item';
export const shortMoney = amount => formatMoney(amount).replace(/\.00$/, '');
export const confirmedItems = () => [...state.cart.lockedItems.keys()].map(id => ({ id, name: nameOf(id), role: guestRole(id) }));

/** Confirmed items and linked plans, as the plan prices them. */
export function budgetLines() {
    const discountFor = openPlanDiscounts();
    const items = [...state.cart.lockedItems].map(([id, info]) => {
        const record = getRecordById(id);
        return {
            name: nameOf(id),
            total: record ? getPlanLineTotal(record, info, discountFor(info)) : NaN,
            quantity: parseFloat(info.quantity) || 1,
            perGuest: isPerGuest(record?.fields?.[CONSTANTS.FIELD_NAMES.PRICING_TYPE]),
            minimum: record ? getEffectiveMinQuantity(record) : 1
        };
    });
    const linked = getPlanPackages(state.session.id).filter(isPaidHere)
        .map(pack => ({ name: pack.name || 'Linked plan', total: Number.isSafeInteger(pack.totalCents) ? pack.totalCents / 100 : NaN, quantity: 1, perGuest: false }));
    return [...items, ...linked];
}

/** How many guests the budget is for: what was typed, the plan's guest count, or the largest per-guest quantity. */
export function expectedGuests(lines = budgetLines()) {
    return generalTicket(getGuestPage()).expected
        || parseInt(state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.GUEST_COUNT), 10)
        || Math.max(0, ...lines.filter(line => line.perGuest).map(line => line.quantity)) || null;
}

export function currentBudget() {
    const lines = budgetLines();
    const guests = expectedGuests(lines) || 0;
    const { price = null, max = null } = generalTicket(getGuestPage());
    return { lines, guests, ...guestBudget(lines, { guests, price, max }) };
}

/** Change the guest settings and save the plan. `change` gets a copy to edit. */
export function updateGuestPage(change) {
    if (!state.session.user?.isAuthenticated || blockIfCannotEditPlan('change what guests see')) return false;
    const page = structuredClone(getGuestPage() || {});
    page.join ??= 'rsvp';
    page.items ??= {};
    page.tickets ??= {};
    page.tickets.general ??= {};
    change(page);
    state.session.guestPage = page;
    triggerSave();
    syncPlanStateImmediate('guestPage', 'guestPage');
    return true;
}

export const setGuestRole = (id, role) => updateGuestPage(page => {
    if (role === 'included') delete page.items[id]; else page.items[id] = role;
});

const joined = names => names.join(', ');

/** Collaborators: what guests pay, and whether it covers the event. */
function hostLine() {
    const page = getGuestPage();
    if (!page) return ['What they pay and see', '']; // nothing chosen, so nothing changes for guests
    if (!isTicketed(page)) return ['Free RSVP', ''];
    const { price } = generalTicket(page);
    if (!price) return ['Paid ticket', 'Set a ticket price.'];
    const budget = currentBudget();
    if (!budget.guests || !budget.complete) return [`${shortMoney(price)} per person`, budget.complete ? 'Add how many guests you expect to see if it covers the event.' : 'Some items have no price yet, so the budget is incomplete.'];
    const at = `At ${budget.guests} ${budget.guests === 1 ? 'guest' : 'guests'}`;
    return [`${shortMoney(price)} per person`, budget.leftOver >= 0
        ? `${at}: ${shortMoney(budget.leftOver)} left over.`
        : `${at} you now need ${shortMoney(budget.suggestedPrice)} a ticket to break even.`, budget.leftOver < 0];
}

function drawHost(panel) {
    const [title, note, short] = hostLine();
    const row = element('div', '', 'guest-page-row');
    const label = element('div', '', 'presentation-rsvp-label');
    label.append(element('strong', 'Guests'), ' ', element('span', title));
    const button = element('button', 'Guests & budget', 'plan-rsvp-toggle');
    button.type = 'button';
    button.dataset.guestPageOpen = '';
    button.setAttribute('aria-haspopup', 'dialog');
    row.append(label, button);
    panel.append(row);
    if (note) panel.append(element('p', note, `guest-page-note${short ? ' is-short' : ''}`));
}

function drawGuest(panel) {
    const page = getGuestPage();
    const items = confirmedItems();
    const places = items.filter(item => item.role === 'location').map(item => item.name);
    const ticketed = isTicketed(page);
    if (!ticketed && !places.length) return;
    const line = (label, text) => {
        const row = element('p', '', 'guest-page-line');
        row.append(element('strong', label), ' ', text);
        panel.append(row);
    };
    if (ticketed) {
        const { price } = generalTicket(page);
        panel.append(element('p', price ? `${shortMoney(price)} per person` : 'Ticketed event', 'guest-page-price'));
        const included = items.filter(item => item.role === 'included').map(item => item.name);
        if (included.length) line('Your ticket includes:', joined(included));
    }
    if (places.length) line('Where:', joined(places));
    if (ticketed) panel.append(element('p', 'Tickets aren’t on sale here yet.', 'guest-page-note'));
}

/** Draw the panel for whoever is looking. Nothing shows on a plan without guest settings to a guest. */
export function renderGuestPanel() {
    showGuestPriceRules();
    const panel = document.getElementById('presentation-guest-page');
    if (!panel) return;
    const focused = panel.contains(document.activeElement);
    panel.replaceChildren();
    const collaborates = state.session.user?.isAuthenticated && !cannotEditPlan();
    if (state.session.id) {
        if (collaborates) drawHost(panel);
        else if (getGuestPage()) drawGuest(panel);
    }
    panel.hidden = !panel.children.length;
    if (focused) panel.querySelector('button')?.focus({ preventScroll: true });
}

let wired = false;
export function initGuestPage() {
    if (wired) return;
    wired = true;
    document.getElementById('presentation-guest-page')?.addEventListener('click', async event => {
        if (!event.target.closest('[data-guest-page-open]')) return;
        (await import('./guestPageDialog.js')).openGuestPageDialog();
    });
    for (const event of ['planStateChanged', 'sessionReady', 'userLoggedIn', 'userLoggedOut']) document.addEventListener(event, renderGuestPanel);
    for (const event of ['plan-access-changed', 'plan-remote-applied', 'linked-plans-balance']) window.addEventListener(event, renderGuestPanel);
}

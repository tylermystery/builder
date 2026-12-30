// The guest side of an event in its header: the ticket and what it includes for guests, and
// for collaborators one line on what guests pay, which opens "Guests & budget"
// (guestPageDialog.js). The rules are in utils/guestPageData.mjs, the sums in utils/guestBudget.mjs.
import { state, getRecordById } from '../../state.js';
import { CONSTANTS } from '../../config.js';
import { triggerSave } from '../../events.js';
import { getEffectiveMinQuantity } from '../../utils.js';
import { blockIfCannotEditPlan, cannotEditPlan } from '../../utils/planAccess.js';
import { getPlanLineTotal } from '../../utils/planPackageTotals.mjs';
import { generalTicket, isTicketed, ticketsOnSale } from '../../utils/guestPageData.mjs';
import { getGuestPage, guestRole, showGuestPriceRules } from '../../utils/guestPage.js';
import { guestBudget, isPerGuest } from '../../utils/guestBudget.mjs';
import { formatMoney } from '../../utils/priceBreakdown.mjs';
import { syncPlanStateImmediate } from '../../utils/planStateSync.js';
import { myOrders, buyTickets, ticketInfo, ticketsMayHaveChanged, wantTickets } from '../../utils/ticketSales.js';
import { openPlanDiscounts } from '../../utils/planPackageDiscounts.js';
import { element } from '../packages/packageView.js';
import { getPlanPackages, isPaidHere } from './planPackages.js';
import { rsvpSetting } from './rsvpSection.js';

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
    if (!isTicketed(page)) {
        const { open } = rsvpSetting();
        return [open === null ? 'What they pay and see' : open ? 'RSVPs are on' : 'RSVPs are off', ''];
    }
    const { price } = generalTicket(page);
    const sales = ticketInfo()?.host;
    if (price && (ticketsOnSale(page) || sales?.sold || sales?.waiting)) {
        const { left } = ticketInfo() || {};
        const counts = sales ? [`${sales.sold} sold`, sales.waiting && `${sales.waiting} waiting for payment`, left != null && `${left} left`].filter(Boolean).join(', ') : '';
        return [`${shortMoney(price)} per person, ${ticketsOnSale(page) ? 'on sale' : 'not on sale'}`, counts && `${counts}.${sales.collectedCents ? ` ${shortMoney(sales.collectedCents / 100)} collected.` : ''}`];
    }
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

const plural = count => `${count} ${count === 1 ? 'ticket' : 'tickets'}`;
const OWN = {
    paid: order => `You have ${plural(order.quantity)}.`,
    processing: order => `${plural(order.quantity)} held for you. Your bank payment is on its way.`,
    pending: order => `${plural(order.quantity)} held for you until the host has your payment.`,
    failed: () => 'Your bank payment didn’t go through, so those tickets were released.'
};

/** Guests: the tickets they have, and buying more. */
function drawTickets(panel, page) {
    const info = ticketInfo();
    for (const order of info?.mine || []) {
        const line = element('p', `${order.test ? 'Test order: ' : ''}${OWN[order.status](order)}`, 'guest-page-line guest-page-mine');
        if (order.status === 'pending') {
            const how = element('button', 'How to pay', 'plan-rsvp-toggle');
            how.type = 'button';
            how.dataset.ticketOrder = order.id;
            line.append(' ', how);
        }
        panel.append(line);
    }
    const note = !ticketsOnSale(page) || info?.onSale === false ? 'Tickets aren’t on sale right now.' : info?.closed ? 'Ticket sales have ended.' : info?.left === 0 ? 'Sold out.' : '';
    if (note) { panel.append(element('p', note, 'guest-page-note')); return; }
    const buy = element('button', info?.mine.some(order => order.status !== 'failed') ? 'Get more tickets' : 'Get tickets', 'plan-rsvp-toggle is-primary');
    buy.type = 'button';
    buy.dataset.getTickets = '';
    buy.setAttribute('aria-haspopup', 'dialog');
    panel.append(buy);
    const facts = [info?.left != null && info.left <= 10 && `Only ${info.left} left.`,
        info?.card && (info.direct.length ? 'Paying by card or bank adds a fee; paying the host directly doesn’t.' : 'Paying by card or bank adds a fee.')].filter(Boolean);
    if (facts.length) panel.append(element('p', facts.join(' '), 'guest-page-note'));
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
    if (ticketed) drawTickets(panel, page);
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
    wantTickets();
    void showReturnedOrder();
    if (focused) panel.querySelector('button')?.focus({ preventScroll: true });
}

// A bank or payment app can send the buyer away and back again with their order in the address.
const returned = new URLSearchParams(window.location.search).get('ticket_order');

async function showReturnedOrder() {
    const planId = state.session.id;
    const order = returned && myOrders(planId).find(({ id }) => id === returned);
    if (!order || showReturnedOrder.done) return;
    showReturnedOrder.done = true;
    const url = new URL(window.location.href);
    ['ticket_order', 'payment_intent', 'payment_intent_client_secret', 'redirect_status'].forEach(key => url.searchParams.delete(key));
    window.history.replaceState(window.history.state, '', url);
    const answer = await buyTickets(planId, { action: 'finish', orderId: order.id, key: order.key }).catch(() => null);
    if (state.session.id !== planId) return;
    (await import('./ticketCheckout.js')).openTicketCheckout({ result: answer?.order || { ...order, quantity: 1, status: 'unknown' } });
}

let wired = false;
export function initGuestPage() {
    if (wired) return;
    wired = true;
    document.getElementById('presentation-guest-page')?.addEventListener('click', async event => {
        const button = event.target.closest('button');
        if (!button) return;
        if ('guestPageOpen' in button.dataset) (await import('./guestPageDialog.js')).openGuestPageDialog();
        else if (button.dataset.ticketOrder) {
            const order = ticketInfo()?.mine.find(({ id }) => id === button.dataset.ticketOrder);
            if (order) (await import('./ticketCheckout.js')).openTicketCheckout({ result: order });
        } else if ('getTickets' in button.dataset) (await import('./ticketCheckout.js')).openTicketCheckout();
    });
    window.addEventListener('plan-saved', ticketsMayHaveChanged);
    for (const event of ['planStateChanged', 'sessionReady', 'userLoggedIn', 'userLoggedOut']) document.addEventListener(event, renderGuestPanel);
    for (const event of ['plan-access-changed', 'plan-remote-applied', 'linked-plans-balance', 'event-tickets-changed', 'rsvp-setting-shown']) window.addEventListener(event, renderGuestPanel);
}

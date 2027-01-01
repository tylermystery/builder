// The guest side of an event in its header: the ticket for guests, and
// for collaborators one line on what guests pay, which opens "Event & tickets"
// (guestPageDialog.js). The rules are in utils/guestPageData.mjs, the sums in utils/guestBudget.mjs.
import { state, getRecordById } from '../../state.js';
import { CONSTANTS } from '../../config.js';
import { triggerSave } from '../../events.js';
import { getEffectiveMinQuantity } from '../../utils.js';
import { blockIfCannotEditPlan, cannotEditPlan } from '../../utils/planAccess.js';
import { getPlanLineTotal } from '../../utils/planPackageTotals.mjs';
import { generalTicket, isTicketed, pricedTickets, ticketPrice, ticketsOnSale } from '../../utils/guestPageData.mjs';
import { getGuestPage, guestRole, showGuestPriceRules } from '../../utils/guestPage.js';
import { itemDisplay, priceSpan } from '../../utils/itemDisplay.mjs';
import { guestBudget, isPerGuest } from '../../utils/guestBudget.mjs';
import { formatMoney } from '../../utils/priceBreakdown.mjs';
import { syncPlanStateImmediate } from '../../utils/planStateSync.js';
import { myOrders, buyTickets, ticketInfo, ticketsMayHaveChanged, wantTickets } from '../../utils/ticketSales.js';
import { ticketWords } from '../../utils/ticketFees.mjs';
import { isStylePreview, showEventStyle } from '../storeStyle.js';
import { setSway } from '../planAtmosphere.js';
import { decodeSway } from '../../utils/backgroundSway.mjs';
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

/** "$50 per person", or "$20 – $50" ("From $20" where the event or its store chose that) when kinds of ticket differ. */
export function priceWords(page = getGuestPage()) {
    const cost = ticketPrice(page);
    if (!cost) return '';
    if (!cost.from) return `${shortMoney(cost.price)} per person`;
    const event = state.records.all.find(record => record.fields?.LinkedSession?.includes(state.session.id))
        || { fields: { Stores: state.session.storeIds?.length ? state.session.storeIds : [state.session.storeId].filter(Boolean) } };
    return priceSpan({ min: cost.price, max: cost.max }, itemDisplay(event, state.stores.all, state.ui.activeShopId).price, shortMoney);
}

/** What one ticket brings in on average, from how many of each kind the host expects; without that, the lowest price. */
function ticketMix() {
    const types = pricedTickets(getGuestPage());
    if (types.length < 2) return { price: types[0]?.price ?? null, types: [] };
    const expected = types.filter(type => type.expect);
    const guests = expected.reduce((sum, type) => sum + type.expect, 0);
    if (!guests) return { price: Math.min(...types.map(type => type.price)), types: [], lowest: true };
    return { price: expected.reduce((sum, type) => sum + type.price * type.expect, 0) / guests, types: expected, guests };
}

/** How many guests the budget is for: the tickets expected of each kind, what was typed, the plan's guest count, or the largest per-guest quantity. */
export function expectedGuests(lines = budgetLines()) {
    return ticketMix().guests || generalTicket(getGuestPage()).expected
        || parseInt(state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.GUEST_COUNT), 10)
        || Math.max(0, ...lines.filter(line => line.perGuest).map(line => line.quantity)) || null;
}

export function currentBudget() {
    const lines = budgetLines();
    const guests = expectedGuests(lines) || 0;
    const { max = null } = generalTicket(getGuestPage());
    const { price, types: mix, lowest = false } = ticketMix();
    return { lines, guests, price, mix, lowest, ...guestBudget(lines, { guests, price, max }) };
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

/** Collaborators: what guests pay, and whether it covers the event. */
function hostLine() {
    const page = getGuestPage();
    if (!isTicketed(page)) {
        const { open } = rsvpSetting();
        return [open === null ? 'What they pay and see' : open ? 'RSVPs are on' : 'RSVPs are off', ''];
    }
    const price = priceWords(page);
    const sales = ticketInfo()?.host;
    if (price && (ticketsOnSale(page) || sales?.sold || sales?.waiting)) {
        const { left } = ticketInfo() || {};
        const counts = sales ? [`${sales.sold} sold`, sales.waiting && `${sales.waiting} waiting for payment`, left != null && `${left} left`].filter(Boolean).join(', ') : '';
        return [`${price}, ${ticketsOnSale(page) ? 'on sale' : 'not on sale'}`, counts && `${counts}.${sales.collectedCents ? ` ${shortMoney(sales.collectedCents / 100)} collected.` : ''}`];
    }
    if (!price) return ['Paid ticket', 'Set a ticket price.'];
    const budget = currentBudget();
    if (!budget.guests || !budget.complete) return [price, budget.complete ? 'Add how many guests you expect to see if it covers the event.' : 'Some items have no price yet, so the budget is incomplete.'];
    const at = `At ${budget.guests} ${budget.guests === 1 ? 'guest' : 'guests'}`;
    return [price, budget.leftOver >= 0
        ? `${at}: ${shortMoney(budget.leftOver)} left over.`
        : `${at} you now need ${shortMoney(budget.suggestedPrice)} a ticket${pricedTickets(page).length > 1 ? ' on average' : ''} to break even.`, budget.leftOver < 0];
}

function drawHost(panel) {
    const [title, note, short] = hostLine();
    const row = element('div', '', 'guest-page-row');
    const label = element('div', '', 'presentation-rsvp-label');
    label.append(element('strong', isTicketed(getGuestPage()) ? 'Tickets' : 'Guests'), ' ', element('span', title));
    const button = element('button', 'Event & tickets', 'plan-rsvp-toggle');
    button.type = 'button';
    button.dataset.guestPageOpen = '';
    button.setAttribute('aria-haspopup', 'dialog');
    row.append(label, button);
    panel.append(row);
    if (note) panel.append(element('p', note, `guest-page-note${short ? ' is-short' : ''}`));
}

const OWN = {
    paid: order => `You have ${ticketWords(order)}.`,
    processing: order => `${ticketWords(order)} held for you. Your bank payment is on its way.`,
    pending: order => `${ticketWords(order)} held for you until the host has your payment.`,
    failed: () => 'Your bank payment didn’t go through, so those tickets were released.'
};

/** Why no ticket can be bought, or ''. */
function whyNoTickets(page, info = ticketInfo()) {
    return !ticketsOnSale(page) || info?.onSale === false ? 'Tickets aren’t on sale right now.' : info?.closed ? 'Ticket sales have ended.' : info?.left === 0 ? 'Sold out.' : '';
}

/** Guests: the tickets they have, and buying more. */
function drawTickets(panel, page, row) {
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
    const note = whyNoTickets(page);
    if (note) { panel.append(element('p', note, 'guest-page-note')); return; }
    const buy = element('button', info?.mine.some(order => order.status !== 'failed') ? 'Get more tickets' : 'Get tickets', 'plan-rsvp-toggle is-primary');
    buy.type = 'button';
    buy.dataset.getTickets = '';
    buy.setAttribute('aria-haspopup', 'dialog');
    row.append(buy);
    if (info?.left != null && info.left <= 10) panel.append(element('p', `Only ${info.left} left.`, 'guest-page-note'));
}

/** The kinds of ticket side by side, with what each costs and is. Pressing one starts an order with it. */
function kindsList(types, page) {
    const closed = whyNoTickets(page);
    const list = element('ul', '', 'guest-page-kinds');
    list.append(...types.map(({ id, name, note, price }) => {
        const row = element('li');
        const gone = ticketInfo()?.types?.find(type => type.id === id)?.left === 0;
        const card = element(gone || closed ? 'div' : 'button', '', 'guest-page-kind');
        if (gone) card.classList.add('is-gone');
        card.append(element('strong', name), element('span', gone ? 'Sold out' : shortMoney(price)));
        if (note) card.append(element('small', note));
        if (!gone && !closed) {
            card.type = 'button';
            card.dataset.chooseTicket = id;
            card.setAttribute('aria-haspopup', 'dialog');
        }
        row.append(card);
        return row;
    }));
    return list;
}

function drawGuest(panel) {
    const page = getGuestPage();
    if (!isTicketed(page)) return;
    // What is included and where it happens is on the items themselves (planStatusControl.js).
    panel.append(element('h2', 'Tickets', 'event-part-title'));
    const types = pricedTickets(page);
    const row = element('div', '', 'guest-page-row');
    row.append(types.length > 1 ? kindsList(types, page) : element('p', priceWords(page) || 'Ticketed event', 'guest-page-price'));
    panel.append(row);
    drawTickets(panel, page, row);
}

const collaborates = () => state.session.user?.isAuthenticated && !cannotEditPlan();

/** The event's own look, only while its page is open. For guests its background can sway; collaborators see how far along the plan is. */
export function showEventLook(open = document.body.classList.contains('presentation-active')) {
    const page = open ? getGuestPage() : null;
    showEventStyle(page?.style);
    setSway(page?.style && !collaborates() && !isStylePreview() ? decodeSway(page.sway) : null);
}

let watching = null;

/** On phones, the price and button stay at the bottom while the panel's own button is off screen. */
function showTicketBar(panel) {
    const bar = document.getElementById('event-ticket-bar');
    if (!bar) return;
    const show = on => { bar.hidden = !on; document.body.classList.toggle('ticket-bar-showing', on); };
    watching?.disconnect();
    watching = null;
    const buy = panel?.querySelector('[data-get-tickets]');
    if (!buy) { show(false); return; }
    bar.querySelector('span').textContent = priceWords();
    watching = new IntersectionObserver(entries => show(!entries.at(-1).isIntersecting));
    watching.observe(buy);
}

/** Draw the panel for whoever is looking. Nothing shows on a plan without guest settings to a guest. */
export function renderGuestPanel() {
    showGuestPriceRules();
    showEventLook();
    const panel = document.getElementById('presentation-guest-page');
    if (!panel) return;
    const focused = panel.contains(document.activeElement) ? document.activeElement : null;
    panel.replaceChildren();
    if (state.session.id) {
        if (collaborates()) drawHost(panel);
        else if (getGuestPage()) drawGuest(panel);
    }
    panel.hidden = !panel.children.length;
    showTicketBar(panel);
    wantTickets();
    void showReturnedOrder();
    if (focused) {
        const kind = focused.dataset.chooseTicket;
        ((kind && panel.querySelector(`[data-choose-ticket="${CSS.escape(kind)}"]`)) || panel.querySelector('[data-get-tickets]') || panel.querySelector('button'))?.focus({ preventScroll: true });
    }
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
        } else if (button.dataset.chooseTicket) (await import('./ticketCheckout.js')).openTicketCheckout({ choose: button.dataset.chooseTicket });
        else if ('getTickets' in button.dataset) (await import('./ticketCheckout.js')).openTicketCheckout();
    });
    document.querySelector('#event-ticket-bar button')?.addEventListener('click', async () => (await import('./ticketCheckout.js')).openTicketCheckout());
    window.addEventListener('plan-saved', ticketsMayHaveChanged);
    document.addEventListener('presentationViewHidden', () => { showEventLook(false); showTicketBar(null); });
    for (const event of ['planStateChanged', 'sessionReady', 'userLoggedIn', 'userLoggedOut']) document.addEventListener(event, renderGuestPanel);
    for (const event of ['plan-access-changed', 'plan-remote-applied', 'linked-plans-balance', 'event-tickets-changed', 'rsvp-setting-shown']) window.addEventListener(event, renderGuestPanel);
}

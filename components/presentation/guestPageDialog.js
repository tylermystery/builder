// "Guests & budget": how guests join, the ticket, what they see, and what the event costs.
// Every change is saved as it is made. Opened from the event header (guestPage.js).
import { state } from '../../state.js';
import { setPlanRsvpsOpen } from '../../api.js';
import { cannotEditPlan } from '../../utils/planAccess.js';
import { changeTicketOrder, loadTickets, ticketInfo } from '../../utils/ticketSales.js';
import { GUEST_ROLES, generalTicket, isTicketed, ticketsOnSale } from '../../utils/guestPageData.mjs';
import { getGuestPage } from '../../utils/guestPage.js';
import { formatMoney } from '../../utils/priceBreakdown.mjs';
import { element } from '../packages/packageView.js';
import { confirmedItems, currentBudget, expectedGuests, setGuestRole, shortMoney, updateGuestPage } from './guestPage.js';
import { rsvpSetting } from './rsvpSection.js';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

const TEMPLATE = `
<header class="guest-dialog-head"><h2 id="guest-dialog-title">Guests &amp; budget</h2>
    <button type="button" class="guest-dialog-close" aria-label="Close">×</button></header>
<div class="guest-dialog-body">
    <fieldset class="guest-join"><legend>How guests join</legend>
        <label><input type="radio" name="guest-join" value="rsvp"> <span><strong>Free RSVP</strong><small>Guests answer yes, maybe or no.</small></span></label>
        <label><input type="radio" name="guest-join" value="ticket"> <span><strong>Paid ticket</strong><small>Guests see one price per person.</small></span></label>
        <label class="guest-switch"><input type="checkbox" role="switch" data-rsvps> <span><strong>Collect RSVPs</strong><small></small></span></label>
    </fieldset>
    <section data-ticket-only aria-labelledby="guest-ticket-heading"><h3 id="guest-ticket-heading">Ticket</h3>
        <div class="guest-dialog-fields">
            <label>Price per person ($)<input type="number" data-field="price" min="0" max="100000" step="0.01" inputmode="decimal"></label>
            <label>Most tickets to sell<input type="number" data-field="max" min="1" max="5000" step="1" inputmode="numeric" placeholder="No limit"></label>
            <label>Last day to buy<input type="date" data-field="lastDay"></label>
        </div>
        <p class="guest-suggestion" hidden><span></span> <button type="button" data-use-price></button></p>
        <details class="guest-terms"><summary>Terms for this ticket</summary>
            <p class="guest-dialog-note">Guests see the store’s terms when they pay. You can add to them, or use your own.</p>
            <label><span class="visually-hidden">How to use these terms</span><select data-terms-mode><option value="add">Add to the store’s terms</option><option value="replace">Use these instead</option></select></label>
            <label><span class="visually-hidden">Terms</span><textarea data-terms rows="4" maxlength="4000" placeholder="For example: refunds until a week before the event."></textarea></label>
        </details>
        <label class="guest-switch"><input type="checkbox" role="switch" data-on-sale> <span><strong>Sell tickets</strong><small></small></span></label>
        <p class="guest-dialog-note" data-pay-note></p>
    </section>
    <section data-orders hidden aria-labelledby="guest-orders-heading"><h3 id="guest-orders-heading">Ticket orders</h3>
        <p class="guest-dialog-note" data-orders-note></p>
        <p class="ticket-error" role="alert"></p>
        <ul class="guest-orders"></ul>
    </section>
    <section aria-labelledby="guest-items-heading"><h3 id="guest-items-heading">What guests see</h3>
        <ul class="guest-items"></ul>
        <p class="guest-dialog-note" data-no-items>Confirm an item to choose how guests see it.</p>
        <label class="guest-switch" data-ticket-only><input type="checkbox" data-show-prices> <span>Show item prices to guests</span></label>
    </section>
    <section aria-labelledby="guest-budget-heading"><h3 id="guest-budget-heading">Budget</h3>
        <p class="guest-dialog-note">Only collaborators see this.</p>
        <div class="guest-dialog-fields"><label>Guests you expect<input type="number" data-field="expected" min="1" max="5000" step="1" inputmode="numeric"></label></div>
        <div class="guest-budget" aria-live="polite"></div>
        <details class="guest-budget-items"><summary>Cost of each item</summary><ul></ul></details>
    </section>
</div>`;

const SHOWN = ['linked-plans-balance', 'rsvp-setting-shown', 'event-tickets-changed'];
let dialog = null;

/** Read a field: a number or date, or undefined when it's empty or not usable. */
function fieldValue(input) {
    if (input.type === 'date') return input.value || undefined;
    const number = Number(input.value);
    if (!input.value || !Number.isFinite(number) || number <= 0) return undefined;
    const capped = Math.min(number, Number(input.max));
    return input.dataset.field === 'price' ? Math.round(capped * 100) / 100 : Math.max(1, Math.floor(capped));
}

function drawItems() {
    const items = confirmedItems();
    const list = dialog.querySelector('.guest-items');
    dialog.querySelector('[data-no-items]').hidden = items.length > 0;
    const drawn = JSON.stringify(items.map(({ id, name }) => [id, name]));
    if (list.dataset.drawn !== drawn) {
        list.dataset.drawn = drawn;
        list.replaceChildren(...items.map(({ id, name }) => {
            const row = element('li');
            const label = element('label');
            const select = element('select');
            select.dataset.itemId = id;
            select.append(...GUEST_ROLES.map(role => { const option = element('option', role.label); option.value = role.id; return option; }));
            const note = element('small');
            label.append(element('span', name), select);
            row.append(label, note);
            return row;
        }));
    }
    const ticketed = isTicketed(getGuestPage());
    for (const { id, role } of items) {
        const select = list.querySelector(`select[data-item-id="${CSS.escape(id)}"]`);
        select.value = role;
        select.closest('li').querySelector('small').textContent = role === 'included' && !ticketed ? 'Guests see it on the event' : GUEST_ROLES.find(option => option.id === role).note;
    }
}

function drawBudget() {
    const ticketed = isTicketed(getGuestPage());
    const budget = currentBudget();
    const { price, max } = generalTicket(getGuestPage());
    const table = element('table');
    const row = (label, value, className = '') => {
        const tr = element('tr', '', className);
        const head = element('th', label);
        head.scope = 'row';
        tr.append(head, element('td', value));
        table.append(tr);
    };
    const notes = [];
    if (budget.flat || !budget.perGuest) row('Costs that stay the same', formatMoney(budget.flat));
    if (budget.perGuest) row(`Costs per guest (${formatMoney(budget.perGuest)} each)`, budget.guests ? formatMoney(budget.perGuestTotal) : '—');
    if (budget.guests) {
        row(`Total for ${plural(budget.guests, 'guest')}`, formatMoney(budget.total), 'is-total');
        row('Cost per guest', formatMoney(budget.costPerGuest));
    }
    if (ticketed && price && budget.guests) {
        row(`${plural(budget.guests, 'ticket')} at ${shortMoney(price)}`, formatMoney(budget.income));
        row(budget.leftOver < 0 ? 'Short by' : 'Left over', formatMoney(Math.abs(budget.leftOver)), budget.leftOver < 0 ? 'is-total is-short' : 'is-total');
        row('Tickets to break even', budget.breakEven == null ? 'Not at this price' : String(budget.breakEven));
        if (!budget.belowMax) notes.push(`You need ${budget.breakEven} tickets to break even, but only ${max} can be sold.`);
        notes.push('Any card fee is added for the guest, so it isn’t counted here.');
    }
    const sales = ticketInfo()?.host;
    if (ticketed && sales?.sold) row(`${plural(sales.sold, 'ticket')} sold so far`, formatMoney(sales.collectedCents / 100));
    const paid = state.session.user.amountReceived || 0;
    if (paid > 0) row('Paid toward the event so far', formatMoney(paid));
    if (!budget.guests) notes.unshift('Add how many guests you expect to see the total.');
    if (!budget.complete) notes.unshift('Some items have no price, so these numbers are too low.');
    if (budget.guests && budget.bookedFor.length) notes.push(`Some items in the plan are booked for ${budget.bookedFor.join(' and ')}, not ${budget.guests}. Change their quantity when the number is firm.`);
    dialog.querySelector('.guest-budget').replaceChildren(table, ...notes.map(note => element('p', note, 'guest-dialog-note')));

    dialog.querySelector('.guest-budget-items').hidden = !budget.lines.length;
    dialog.querySelector('.guest-budget-items ul').replaceChildren(...budget.lines.map(line => {
        const item = element('li');
        const known = Number.isFinite(line.total);
        item.append(element('span', line.name), element('span', !known ? 'No price' : line.perGuest
            ? `${formatMoney(line.total / line.quantity)} per guest${line.minimum > 1 ? `, ${line.minimum} minimum` : ''}` : formatMoney(line.total)));
        return item;
    }));

    const suggestion = dialog.querySelector('.guest-suggestion');
    const useful = ticketed && budget.complete && budget.suggestedPrice > 0 && budget.suggestedPrice !== price;
    suggestion.hidden = !useful;
    if (useful) {
        suggestion.querySelector('span').textContent = `${shortMoney(budget.suggestedPrice)} covers the costs with ${plural(budget.guests, 'guest')}.`;
        const button = suggestion.querySelector('button');
        button.textContent = `Use ${shortMoney(budget.suggestedPrice)}`;
        button.dataset.usePrice = budget.suggestedPrice;
    }
}

function drawRsvps() {
    const { open, published, canManage } = rsvpSetting();
    const box = dialog.querySelector('[data-rsvps]');
    if (!box.dataset.saving) { box.checked = open === true; box.disabled = published || open === null || !canManage; }
    const onSale = ticketsOnSale(getGuestPage());
    box.parentElement.querySelector('small').textContent = published ? 'This event is published, so guests can always RSVP.'
        : open === null ? 'RSVPs couldn’t be loaded. Close this window and try again.'
            : !canManage ? `${open ? 'On' : 'Off'}. Only the owner can change this.`
                : onSale ? 'Guests without a ticket can answer maybe or can’t go.'
                    : open ? 'Guests can answer yes, maybe or no. It stays invite-only.' : 'Let guests answer yes, maybe or no. It stays invite-only.';
}

const list = names => new Intl.ListFormat('en').format(names);

function drawSales() {
    const page = getGuestPage();
    const { price } = generalTicket(page);
    const info = ticketInfo();
    const box = dialog.querySelector('[data-on-sale]');
    const canPay = info && (info.card || info.direct.length > 0);
    box.checked = ticketsOnSale(page);
    box.disabled = !box.checked && (!price || !canPay);
    box.parentElement.querySelector('small').textContent = box.checked ? 'Guests can buy now. Turn this off to pause sales; orders are kept.'
        : !price ? 'Set a price first.' : 'Guests can buy as soon as this is on.';
    const note = dialog.querySelector('[data-pay-note]');
    note.replaceChildren();
    if (!info) note.textContent = 'Loading ways to pay…';
    else {
        const ways = [info.card && 'card or bank', ...info.direct.map(({ name }) => name)].filter(Boolean);
        note.append(ways.length ? `Guests can pay with ${list(ways)}. Ticket money goes toward this event’s balance.` : 'This store has no way to be paid yet.');
        if (info.card?.test) note.append(' Stripe is in test mode, so card orders take no money and don’t count.');
        if (!info.card && info.storeId) {
            const link = element('a', 'store dashboard');
            link.href = `/store-dashboard.html?storeId=${encodeURIComponent(info.storeId)}`;
            note.append(' To take cards, connect the store’s Stripe account in the ', link, '.');
        }
    }
}

const STATUS = { paid: ['Paid', 'good'], processing: ['Bank payment on its way', 'warn'], pending: ['Waiting for payment', 'warn'], refunded: ['Refunded', ''], cancelled: ['Cancelled', ''], failed: ['Payment failed', ''] };
// What a host can do by hand. The second label is asked before anything happens.
const ACTIONS = order => ({
    pending: [['paid', 'Mark as paid', `Yes, ${formatMoney(order.totalCents / 100)} arrived`], ['cancelled', 'Cancel', 'Yes, cancel and tell them']],
    paid: [['refunded', order.stripeUrl ? 'I refunded it in Stripe' : 'I refunded it', order.stripeUrl ? 'Check with Stripe' : 'Yes, take it off the balance']]
})[order.status] || [];

function drawOrders() {
    const sales = ticketInfo()?.host;
    const section = dialog.querySelector('[data-orders]');
    section.hidden = !sales?.orders.length;
    if (section.hidden) return;
    const { left } = ticketInfo();
    dialog.querySelector('[data-orders-note]').textContent = [`${sales.sold} sold`, sales.waiting && `${sales.waiting} waiting for payment`, left != null && `${left} left`].filter(Boolean).join(', ') + '.';
    const drawn = JSON.stringify(sales.orders);
    const orders = dialog.querySelector('.guest-orders');
    if (orders.dataset.drawn === drawn) return;
    orders.dataset.drawn = drawn;
    orders.replaceChildren(...sales.orders.map(order => {
        const row = element('li');
        const top = element('div', '', 'guest-order-top');
        const [status, tone] = STATUS[order.status];
        top.append(element('strong', order.name), element('span', order.test ? `Test: ${status}` : status, `guest-order-status ${tone}`));
        const facts = [plural(order.quantity, 'ticket'), `${formatMoney(order.totalCents / 100)}${order.feeCents ? ' with fee' : ''}`, order.methodName, order.email];
        if (order.refundedCents && order.status === 'paid') facts.push(`${formatMoney(order.refundedCents / 100)} refunded`);
        const actions = element('div', '', 'guest-order-actions');
        for (const [action, label, sure] of ACTIONS(order)) {
            const button = element('button', label);
            button.type = 'button';
            Object.assign(button.dataset, { order: order.id, action, sure });
            actions.append(button);
        }
        if (order.stripeUrl && ['paid', 'processing'].includes(order.status)) {
            const link = element('a', 'Open in Stripe');
            Object.assign(link, { href: order.stripeUrl, target: '_blank', rel: 'noopener noreferrer' });
            actions.prepend(link);
        }
        row.append(top, element('small', facts.join(' · ')), actions);
        return row;
    }));
}

/** The first press asks; the second does it. */
async function changeOrder(button) {
    const { order, action, sure } = button.dataset;
    if (button.textContent !== sure) { button.textContent = sure; return; }
    const orders = dialog.querySelector('.guest-orders');
    const problem = dialog.querySelector('[data-orders] .ticket-error');
    problem.textContent = '';
    orders.inert = true;
    const opened = dialog;
    try { await changeTicketOrder(order, action); }
    catch (error) {
        if (dialog !== opened) return;
        problem.textContent = error.message;
        delete orders.dataset.drawn;
        draw();
    } finally { orders.inert = false; }
}

async function changeRsvps(box) {
    const open = box.checked;
    const note = box.parentElement.querySelector('small');
    box.dataset.saving = 'true';
    box.disabled = true;
    const problem = await setPlanRsvpsOpen(open).then(() => '', error => error.message);
    delete box.dataset.saving;
    draw();
    if (problem) note.textContent = problem;
}

function draw() {
    if (!dialog) return;
    if (cannotEditPlan()) { dialog.close(); return; }
    const page = getGuestPage();
    const ticketed = isTicketed(page);
    const ticket = generalTicket(page);
    dialog.querySelector(`[name="guest-join"][value="${ticketed ? 'ticket' : 'rsvp'}"]`).checked = true;
    dialog.querySelectorAll('[data-ticket-only]').forEach(part => { part.hidden = !ticketed; });
    dialog.querySelectorAll('[data-field]').forEach(input => {
        if (input === document.activeElement) return; // never rewrite what someone is typing
        input.value = (input.dataset.field === 'expected' ? expectedGuests() : ticket[input.dataset.field]) ?? '';
    });
    dialog.querySelector('[data-show-prices]').checked = page?.showItemPrices === true;
    if (document.activeElement !== dialog.querySelector('[data-terms]')) dialog.querySelector('[data-terms]').value = ticket.terms ?? '';
    dialog.querySelector('[data-terms-mode]').value = ticket.termsMode === 'replace' ? 'replace' : 'add';
    drawRsvps();
    drawSales();
    drawOrders();
    drawItems();
    drawBudget();
}

function handleChange({ target }) {
    if (target.matches('[data-rsvps]')) { void changeRsvps(target); return; }
    if (target.matches('[data-on-sale]')) updateGuestPage(page => { if (target.checked) page.tickets.general.onSale = true; else delete page.tickets.general.onSale; });
    else if (target.matches('[data-terms]')) updateGuestPage(page => { if (target.value.trim()) page.tickets.general.terms = target.value.trim(); else delete page.tickets.general.terms; });
    else if (target.matches('[data-terms-mode]')) updateGuestPage(page => { if (target.value === 'replace') page.tickets.general.termsMode = 'replace'; else delete page.tickets.general.termsMode; });
    else if (target.name === 'guest-join') updateGuestPage(page => { page.join = target.value; });
    else if (target.dataset.itemId) setGuestRole(target.dataset.itemId, target.value);
    else if (target.matches('[data-show-prices]')) updateGuestPage(page => { page.showItemPrices = target.checked; });
    else if (target.dataset.field) {
        const value = fieldValue(target);
        target.value = value ?? '';
        updateGuestPage(page => {
            if (value === undefined) delete page.tickets.general[target.dataset.field]; else page.tickets.general[target.dataset.field] = value;
        });
    }
    draw();
}

export function openGuestPageDialog() {
    dialog?.close();
    const opened = element('dialog', '', 'guest-dialog');
    dialog = opened;
    opened.setAttribute('aria-labelledby', 'guest-dialog-title');
    opened.innerHTML = TEMPLATE;
    const planId = state.session.id;
    const redraw = () => { if (state.session.id === planId) draw(); else opened.close(); };
    document.addEventListener('planStateChanged', redraw);
    for (const event of SHOWN) window.addEventListener(event, redraw);
    opened.addEventListener('change', handleChange);
    opened.addEventListener('click', event => {
        const use = event.target.closest('[data-use-price]');
        const order = event.target.closest('[data-order]');
        if (order) { void changeOrder(order); return; }
        if (use) { updateGuestPage(page => { page.tickets.general.price = Number(use.dataset.usePrice); }); draw(); opened.querySelector('[data-field="price"]').focus(); }
        else if (event.target === opened || event.target.closest('.guest-dialog-close')) opened.close();
    });
    opened.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    opened.addEventListener('close', () => {
        document.removeEventListener('planStateChanged', redraw);
        for (const event of SHOWN) window.removeEventListener(event, redraw);
        opened.remove();
        if (dialog === opened) dialog = null;
        document.querySelector('[data-guest-page-open]')?.focus({ preventScroll: true });
    });
    document.body.append(opened);
    draw();
    opened.showModal();
    void loadTickets(); // ways to pay, and orders made since the page opened
}

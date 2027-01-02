// "Event & tickets": how guests join and what they see, the tickets and their orders, how the event looks,
// and what it costs.
// Every change is saved as it is made. Opened from the event header (guestPage.js).
import { state } from '../../state.js';
import { setPlanRsvpsOpen } from '../../api.js';
import { cannotEditPlan } from '../../utils/planAccess.js';
import { changeTicketOrder, loadTickets, ticketInfo } from '../../utils/ticketSales.js';
import { GUEST_ROLES, generalTicket, isTicketed, pricedTickets, ticketsOnSale, ticketTypes, totalHidden } from '../../utils/guestPageData.mjs';
import { getGuestPage } from '../../utils/guestPage.js';
import { orderCode, ticketWords } from '../../utils/ticketFees.mjs';
import { decodeStyle, encodeStyle } from '../../utils/storeStyle.mjs';
import { decodeSway, encodeSway } from '../../utils/backgroundSway.mjs';
import { getSeed } from '../planAtmosphere.js';
import { storeStyleCode } from '../storeStyle.js';
import { formatMoney } from '../../utils/priceBreakdown.mjs';
import { element } from '../packages/packageView.js';
import { confirmedItems, currentBudget, expectedGuests, setGuestRole, shortMoney, updateGuestPage } from './guestPage.js';
import { rsvpSetting } from './rsvpSection.js';
import { readEventListing } from '../../utils/publishedEvent.js';
import { generateSlug, getShopUrlParam } from '../../utils.js';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// The window's parts. Tickets only shows for a ticketed event, Orders once there are any.
const TABS = [['guests', 'Guests'], ['tickets', 'Tickets'], ['orders', 'Orders'], ['look', 'Look'], ['budget', 'Budget']];

const TEMPLATE = `
<header class="guest-dialog-head"><h2 id="guest-dialog-title">Event &amp; tickets</h2>
    <button type="button" class="guest-dialog-close" aria-label="Close">×</button></header>
<div class="guest-tabs" role="tablist" aria-labelledby="guest-dialog-title">${TABS.map(([id, label]) => `<button type="button" role="tab" id="guest-tab-${id}" data-tab="${id}" aria-controls="guest-panel-${id}">${label}</button>`).join('')}</div>
<div class="guest-dialog-body" role="tabpanel" id="guest-panel-guests" aria-labelledby="guest-tab-guests">
    <fieldset class="guest-join"><legend>How guests join</legend>
        <label><input type="radio" name="guest-join" value="rsvp"> <span><strong>Free RSVP</strong><small>Guests answer yes, maybe or no.</small></span></label>
        <label><input type="radio" name="guest-join" value="ticket"> <span><strong>Paid ticket</strong><small>Guests see what a ticket costs, never the event’s own total.</small></span></label>
        <label class="guest-switch"><input type="checkbox" role="switch" data-rsvps> <span><strong>Collect RSVPs</strong><small></small></span></label>
        <label class="guest-switch"><input type="checkbox" role="switch" data-reminders> <span><strong>Email reminders</strong><small>A week before to invited guests who haven’t answered, 3 days before to a maybe, and the day before to everyone going.</small></span></label>
    </fieldset>
    <section aria-labelledby="guest-items-heading"><h3 id="guest-items-heading">What guests see</h3>
        <ul class="guest-items"></ul>
        <p class="guest-dialog-note" data-no-items>Confirm an item to choose how guests see it.</p>
        <label class="guest-switch" data-ticket-only><input type="checkbox" data-show-prices> <span>Show item prices to guests</span></label>
        <label class="guest-switch" data-free-only><input type="checkbox" data-show-total> <span>Show the event’s total cost to guests</span></label>
    </section>
</div>
<div class="guest-dialog-body" role="tabpanel" id="guest-panel-tickets" aria-labelledby="guest-tab-tickets">
    <section aria-labelledby="guest-ticket-heading"><h3 id="guest-ticket-heading">Ticket types</h3>
        <ul class="ticket-types"></ul>
        <p class="guest-suggestion" hidden><span></span> <button type="button" data-use-price></button></p>
        <button type="button" class="guest-add" data-add-type>Add another ticket type</button>
    </section>
    <section aria-labelledby="guest-sales-heading"><h3 id="guest-sales-heading">Sales</h3>
        <div class="guest-dialog-fields">
            <label><span data-max-label>Most tickets to sell</span><input type="number" data-field="max" min="1" max="5000" step="1" inputmode="numeric" placeholder="No limit"></label>
            <label>Last day to buy<input type="date" data-field="lastDay"></label>
        </div>
        <label class="guest-switch"><input type="checkbox" role="switch" data-on-sale> <span><strong>Sell tickets</strong><small></small></span></label>
        <p class="guest-dialog-note" data-pay-note></p>
    </section>
    <details class="guest-terms"><summary>Terms for these tickets</summary>
        <p class="guest-dialog-note">Guests see the store’s terms when they pay. You can add to them, or use your own.</p>
        <label><span class="visually-hidden">How to use these terms</span><select data-terms-mode><option value="add">Add to the store’s terms</option><option value="replace">Use these instead</option></select></label>
        <label><span class="visually-hidden">Terms</span><textarea data-terms rows="4" maxlength="4000" placeholder="For example: refunds until a week before the event."></textarea></label>
    </details>
</div>
<div class="guest-dialog-body" role="tabpanel" id="guest-panel-orders" aria-labelledby="guest-tab-orders">
    <section><p class="guest-dialog-note" data-orders-note></p>
        <p class="guest-dialog-note" data-match-note></p>
        <p class="ticket-error" role="alert"></p>
        <ul class="guest-orders"></ul>
    </section>
</div>
<div class="guest-dialog-body" role="tabpanel" id="guest-panel-look" aria-labelledby="guest-tab-look">
    <label class="guest-switch"><input type="checkbox" role="switch" data-own-look> <span><strong>Give this event its own look</strong><small></small></span></label>
    <p class="guest-dialog-note" data-public-page hidden>The event’s public page has more to change, such as its layout and the order of its parts. <a target="_blank" rel="noopener">Edit the public page</a></p>
    <div data-look></div>
</div>
<div class="guest-dialog-body" role="tabpanel" id="guest-panel-budget" aria-labelledby="guest-tab-budget">
    <section aria-label="Budget">
        <p class="guest-dialog-note">Only collaborators see this.</p>
        <div class="guest-dialog-fields" data-expect-types></div>
        <div class="guest-dialog-fields" data-expect-all><label>Guests you expect<input type="number" data-field="expected" min="1" max="5000" step="1" inputmode="numeric"></label></div>
        <div class="guest-budget" aria-live="polite"></div>
        <details class="guest-budget-items"><summary>Cost of each item</summary><ul></ul></details>
    </section>
</div>`;

const SHOWN = ['linked-plans-balance', 'rsvp-setting-shown', 'event-tickets-changed'];
let dialog = null;
let tab = 'guests';
let look = null; // the look's controls, made when first needed

/** Read a field: a number or date, or undefined when it's empty or not usable. */
function fieldValue(input) {
    if (input.type === 'date') return input.value || undefined;
    const number = Number(input.value);
    if (!input.value || !Number.isFinite(number) || number <= 0) return undefined;
    const capped = Math.min(number, Number(input.max));
    return (input.dataset.field || input.dataset.typeField) === 'price' ? Math.round(capped * 100) / 100 : Math.max(1, Math.floor(capped));
}

/** Change one kind of ticket. An empty value is left out. */
const changeType = (id, key, value) => updateGuestPage(page => {
    const kind = page.tickets[id] ??= {};
    if (value === undefined || value === '') delete kind[key]; else kind[key] = value;
});

function typeField(label, key, attributes) {
    const holder = element('label', label);
    const input = element('input');
    Object.assign(input, attributes);
    input.dataset.typeField = key;
    holder.append(input);
    return holder;
}
const NUMBER = { type: 'number', min: 1, max: 5000, step: 1, inputMode: 'numeric' };

/** The kinds of ticket. The rows are only made again when kinds come or go, so typing is never interrupted. */
function drawTypes() {
    const types = ticketTypes(getGuestPage());
    const several = types.length > 1;
    const rows = dialog.querySelector('.ticket-types');
    const expect = dialog.querySelector('[data-expect-types]');
    const drawn = types.map(type => type.id).join();
    if (rows.dataset.drawn !== drawn) {
        rows.dataset.drawn = drawn;
        rows.classList.toggle('is-single', !several);
        rows.replaceChildren(...types.map(({ id }) => {
            const row = element('li');
            row.dataset.type = id;
            const fields = element('div', '', 'guest-dialog-fields');
            const price = typeField(several ? 'Price ($)' : 'Price per person ($)', 'price', { ...NUMBER, min: 0, max: 100000, step: 0.01, inputMode: 'decimal' });
            fields.append(...(several ? [typeField('Name', 'name', { maxLength: 40, placeholder: 'For example: VIP' })] : []), price,
                ...(several ? [typeField('How many to sell', 'limit', { ...NUMBER, placeholder: 'No limit' }), typeField('What it includes (optional)', 'note', { maxLength: 140 })] : []));
            row.append(fields);
            if (several) {
                const foot = element('div', '', 'ticket-type-foot');
                const remove = element('button', 'Remove');
                remove.type = 'button';
                remove.dataset.removeType = id;
                foot.append(element('small'), remove);
                row.append(foot);
            }
            return row;
        }));
        expect.replaceChildren(...(several ? types.map(({ id }) => {
            const field = typeField('', 'expect', NUMBER);
            field.dataset.type = id;
            field.prepend(element('span'));
            return field;
        }) : []));
    }
    const host = ticketInfo()?.host;
    for (const type of types) {
        const raw = getGuestPage()?.tickets?.[type.id] || {};
        dialog.querySelectorAll(`[data-type="${CSS.escape(type.id)}"] [data-type-field]`).forEach(input => {
            if (input !== document.activeElement) input.value = (input.dataset.typeField === 'name' ? type.name : raw[input.dataset.typeField]) ?? '';
        });
        if (!several) continue;
        const sold = host?.byType?.[type.id] || 0;
        rows.querySelector(`[data-type="${CSS.escape(type.id)}"] small`).textContent = !type.price ? 'Not for sale until it has a price.' : sold ? `${sold} sold` : '';
        const field = expect.querySelector(`[data-type="${CSS.escape(type.id)}"]`);
        field.querySelector('span').textContent = `${type.name} tickets you expect to sell`;
        field.hidden = !type.price;
    }
    dialog.querySelector('[data-max-label]').textContent = several ? 'Most tickets, all types together' : 'Most tickets to sell';
    dialog.querySelector('[data-expect-all]').hidden = pricedTickets(getGuestPage()).length > 1 && types.some(type => type.price && type.expect);
}

function addType() {
    const id = `t${crypto.randomUUID().slice(0, 8)}`;
    updateGuestPage(page => { page.tickets[id] = {}; });
    draw();
    dialog.querySelector(`[data-type="${id}"] [data-type-field="name"]`)?.focus();
}

/** Orders for it are kept. The first press asks. */
function removeType(button) {
    if (button.textContent !== 'Yes, remove it') { button.textContent = 'Yes, remove it'; return; }
    const id = button.dataset.removeType;
    updateGuestPage(page => {
        if (id !== 'general') {
            delete page.tickets[id];
            if (Object.keys(page.tickets).length === 1) delete page.tickets.general.removed;
            return;
        }
        for (const key of ['name', 'note', 'price', 'limit', 'expect']) delete page.tickets.general[key];
        page.tickets.general.removed = true; // it still holds what applies to every kind
    });
    draw();
    dialog.querySelector('[data-add-type]').focus();
}

/** A published event also has a page of its own in the catalog, edited there (components/eventPageEditor.js). */
async function linkPublicPage() {
    const opened = dialog;
    const note = opened.querySelector('[data-public-page]');
    if ('asked' in note.dataset) return;
    note.dataset.asked = '';
    const listing = await readEventListing(state.session.id).catch(() => null);
    if (dialog !== opened || listing?.fields?.['Item Type'] !== 'Event') return;
    const store = listing.fields.Stores?.[0] || state.ui.activeShopId;
    note.querySelector('a').href = `/item/${generateSlug(listing.fields.Name, listing.id)}?${getShopUrlParam(store, state.stores.all)}&full=1&edit=page`;
    note.hidden = false;
}

/** This event's own look, or the store's. What is chosen shows on the page behind at once. */
async function drawLook() {
    if (tab === 'look') void linkPublicPage();
    const code = getGuestPage()?.style;
    const own = Boolean(decodeStyle(code));
    const box = dialog.querySelector('[data-own-look]');
    box.checked = own;
    box.parentElement.querySelector('small').textContent = own ? 'Guests see this look on the event’s page, and its main colour in ticket emails. The store’s catalog keeps its own.' : 'It looks like the store now.';
    const place = dialog.querySelector('[data-look]');
    place.hidden = !own;
    if (!own || tab !== 'look') return;
    if (!look) {
        const opened = dialog;
        if (!document.querySelector('link[href="/css/store-style-editor.css"]')) {
            const css = element('link');
            Object.assign(css, { rel: 'stylesheet', href: '/css/store-style-editor.css' });
            document.head.append(css);
        }
        const { buildStyleControl } = await import('../storeStyleEditor.js');
        if (dialog !== opened || look) return;
        look = buildStyleControl({ id: 'event-look', label: 'This event’s look', sways: true, seed: getSeed() });
        look.addEventListener('change', event => {
            if (event.target !== look) return;
            updateGuestPage(page => {
                page.style = encodeStyle(look._getStyle());
                const sway = encodeSway(look._getSway());
                if (sway) page.sway = sway; else delete page.sway;
            });
        });
        place.append(look);
    }
    look._setSway(decodeSway(getGuestPage()?.sway));
    const latest = getGuestPage()?.style;
    if (latest && encodeStyle(look._getStyle()) !== latest) look._setStyle(decodeStyle(latest));
}

function drawTabs() {
    const ticketed = isTicketed(getGuestPage());
    const host = ticketInfo()?.host;
    const shown = { guests: true, tickets: ticketed, orders: Boolean(host?.orders.length), look: true, budget: true };
    if (!shown[tab]) tab = 'guests';
    for (const button of dialog.querySelectorAll('[data-tab]')) {
        const { tab: id } = button.dataset;
        const chosen = id === tab;
        button.hidden = !shown[id];
        button.setAttribute('aria-selected', String(chosen));
        button.tabIndex = chosen ? 0 : -1;
        if (id === 'orders') {
            const unpaid = host?.orders.filter(order => order.status === 'pending').length;
            button.textContent = unpaid ? `Orders (${unpaid} waiting)` : 'Orders';
        }
        dialog.querySelector(`#guest-panel-${id}`).hidden = !chosen;
    }
}

function openTab(next, focus = false) {
    tab = next;
    draw();
    dialog.scrollTop = 0;
    const button = dialog.querySelector(`[data-tab="${tab}"]`);
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (focus) button.focus();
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
        select.closest('li').querySelector('small').textContent = GUEST_ROLES.find(option => option.id === role).note;
    }
}

function drawBudget() {
    const ticketed = isTicketed(getGuestPage());
    const budget = currentBudget();
    const { max } = generalTicket(getGuestPage());
    const { price } = budget;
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
        for (const { name, expect, price: each } of budget.mix) row(`${expect} ${name} at ${shortMoney(each)}`, formatMoney(expect * each));
        if (budget.mix.length) row('Ticket income', formatMoney(budget.income));
        else row(`${plural(budget.guests, 'ticket')} at ${shortMoney(price)}${budget.lowest ? ', your lowest price' : ''}`, formatMoney(budget.income));
        if (budget.lowest) notes.push('Add how many of each ticket you expect to sell for a closer number.');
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
    const several = ticketTypes(getGuestPage()).length > 1;
    const useful = ticketed && budget.complete && budget.suggestedPrice > 0 && budget.suggestedPrice !== price;
    suggestion.hidden = !useful;
    if (useful) {
        suggestion.querySelector('span').textContent = `${several ? 'An average of ' : ''}${shortMoney(budget.suggestedPrice)} covers the costs with ${plural(budget.guests, 'guest')}.`;
        const button = suggestion.querySelector('button');
        button.hidden = several;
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
    const price = pricedTickets(page).length > 0;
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
    if (!sales?.orders.length) return;
    const { left } = ticketInfo();
    dialog.querySelector('[data-orders-note]').textContent = [`${sales.sold} sold`, sales.waiting && `${sales.waiting} waiting for payment`, left != null && `${left} left`].filter(Boolean).join(', ') + '.';
    dialog.querySelector('[data-match-note]').textContent = sales.orders.some(order => order.status === 'pending')
        ? 'Guests who pay you directly are asked to put their order code in the payment’s note. If this store’s payment emails are connected (store dashboard, Payments from Email), a payment with that code and the exact amount marks the order as paid by itself. Otherwise, look for the code in your payment app and mark it here.' : '';
    const drawn = JSON.stringify(sales.orders);
    const orders = dialog.querySelector('.guest-orders');
    if (orders.dataset.drawn === drawn) return;
    orders.dataset.drawn = drawn;
    orders.replaceChildren(...sales.orders.map(order => {
        const row = element('li');
        const top = element('div', '', 'guest-order-top');
        const [status, tone] = STATUS[order.status];
        top.append(element('strong', order.name), element('span', order.test ? `Test: ${status}` : status, `guest-order-status ${tone}`));
        const facts = [ticketWords(order), `${formatMoney(order.totalCents / 100)}${order.feeCents ? ' with fee' : ''}`, order.methodName, order.stripeUrl ? null : `code ${orderCode(order.id)}`, order.email, order.fromEmail && order.status === 'paid' ? 'matched from its payment email' : null].filter(Boolean);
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
    const problem = dialog.querySelector('#guest-panel-orders .ticket-error');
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
    dialog.querySelector('[data-free-only]').hidden = totalHidden(page); // never shown with tickets, or with items kept from guests
    dialog.querySelector('[data-show-total]').checked = page?.showTotal === true;
    dialog.querySelector('[data-reminders]').checked = page?.reminders !== false;
    dialog.querySelectorAll('[data-field]').forEach(input => {
        if (input === document.activeElement) return; // never rewrite what someone is typing
        input.value = (input.dataset.field === 'expected' ? expectedGuests() : ticket[input.dataset.field]) ?? '';
    });
    dialog.querySelector('[data-show-prices]').checked = page?.showItemPrices === true;
    if (document.activeElement !== dialog.querySelector('[data-terms]')) dialog.querySelector('[data-terms]').value = ticket.terms ?? '';
    dialog.querySelector('[data-terms-mode]').value = ticket.termsMode === 'replace' ? 'replace' : 'add';
    drawTabs();
    drawTypes();
    void drawLook();
    drawRsvps();
    drawSales();
    drawOrders();
    drawItems();
    drawBudget();
}

function handleChange({ target }) {
    if (target.matches('[data-rsvps]')) { void changeRsvps(target); return; }
    if (target.closest('#event-look')) return; // its own handler
    if (target.matches('[data-own-look]')) updateGuestPage(page => { if (target.checked) page.style = storeStyleCode(); else { delete page.style; delete page.sway; } });
    else if (target.dataset.typeField) {
        const key = target.dataset.typeField;
        const value = target.type === 'number' ? fieldValue(target) : target.value.trim() || undefined;
        target.value = value ?? '';
        changeType(target.closest('[data-type]').dataset.type, key, value);
    } else if (target.matches('[data-on-sale]')) updateGuestPage(page => { if (target.checked) page.tickets.general.onSale = true; else delete page.tickets.general.onSale; });
    else if (target.matches('[data-terms]')) updateGuestPage(page => { if (target.value.trim()) page.tickets.general.terms = target.value.trim(); else delete page.tickets.general.terms; });
    else if (target.matches('[data-terms-mode]')) updateGuestPage(page => { if (target.value === 'replace') page.tickets.general.termsMode = 'replace'; else delete page.tickets.general.termsMode; });
    else if (target.name === 'guest-join') updateGuestPage(page => { page.join = target.value; });
    else if (target.dataset.itemId) setGuestRole(target.dataset.itemId, target.value);
    else if (target.matches('[data-show-prices]')) updateGuestPage(page => { page.showItemPrices = target.checked; });
    else if (target.matches('[data-show-total]')) updateGuestPage(page => { if (target.checked) page.showTotal = true; else delete page.showTotal; });
    else if (target.matches('[data-reminders]')) updateGuestPage(page => { if (target.checked) delete page.reminders; else page.reminders = false; });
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
    tab = isTicketed(getGuestPage()) ? 'tickets' : 'guests';
    look = null;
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
        const choose = event.target.closest('[data-tab]');
        const remove = event.target.closest('[data-remove-type]');
        if (choose) { openTab(choose.dataset.tab); return; }
        if (remove) { removeType(remove); return; }
        if (event.target.closest('[data-add-type]')) { addType(); return; }
        if (order) { void changeOrder(order); return; }
        if (use) { updateGuestPage(page => { page.tickets[ticketTypes(page)[0].id].price = Number(use.dataset.usePrice); }); draw(); opened.querySelector('[data-type-field="price"]').focus(); }
        else if (event.target === opened || event.target.closest('.guest-dialog-close')) opened.close();
    });
    opened.addEventListener('keydown', event => {
        if (event.key === 'Escape') event.stopPropagation();
        const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!by || !event.target.matches('[data-tab]')) return;
        const tabs = [...opened.querySelectorAll('[data-tab]:not([hidden])')];
        openTab(tabs.at((tabs.indexOf(event.target) + by) % tabs.length).dataset.tab, true);
    });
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

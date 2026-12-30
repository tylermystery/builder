// "Guests & budget": how guests join, the ticket, what they see, and what the event costs.
// Every change is saved as it is made. Opened from the event header (guestPage.js).
import { state } from '../../state.js';
import { cannotEditPlan } from '../../utils/planAccess.js';
import { GUEST_ROLES, generalTicket, isTicketed } from '../../utils/guestPageData.mjs';
import { getGuestPage } from '../../utils/guestPage.js';
import { formatMoney } from '../../utils/priceBreakdown.mjs';
import { element } from '../packages/packageView.js';
import { confirmedItems, currentBudget, expectedGuests, setGuestRole, shortMoney, updateGuestPage } from './guestPage.js';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

const TEMPLATE = `
<header class="guest-dialog-head"><h2 id="guest-dialog-title">Guests &amp; budget</h2>
    <button type="button" class="guest-dialog-close" aria-label="Close">×</button></header>
<div class="guest-dialog-body">
    <fieldset class="guest-join"><legend>How guests join</legend>
        <label><input type="radio" name="guest-join" value="rsvp"> <span><strong>Free RSVP</strong><small>Guests answer yes, maybe or no.</small></span></label>
        <label><input type="radio" name="guest-join" value="ticket"> <span><strong>Paid ticket</strong><small>Guests see one price per person.</small></span></label>
    </fieldset>
    <section data-ticket-only aria-labelledby="guest-ticket-heading"><h3 id="guest-ticket-heading">Ticket</h3>
        <p class="guest-dialog-notice">Guests can’t buy tickets yet; that comes next. For now they see the price, and can RSVP if RSVPs are on.</p>
        <div class="guest-dialog-fields">
            <label>Price per person ($)<input type="number" data-field="price" min="0" max="100000" step="0.01" inputmode="decimal"></label>
            <label>Most tickets to sell<input type="number" data-field="max" min="1" max="5000" step="1" inputmode="numeric" placeholder="No limit"></label>
            <label>Last day to buy<input type="date" data-field="lastDay"></label>
        </div>
        <p class="guest-suggestion" hidden><span></span> <button type="button" data-use-price></button></p>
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
    drawItems();
    drawBudget();
}

function handleChange({ target }) {
    if (target.name === 'guest-join') updateGuestPage(page => { page.join = target.value; });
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
    window.addEventListener('linked-plans-balance', redraw);
    opened.addEventListener('change', handleChange);
    opened.addEventListener('click', event => {
        const use = event.target.closest('[data-use-price]');
        if (use) { updateGuestPage(page => { page.tickets.general.price = Number(use.dataset.usePrice); }); draw(); opened.querySelector('[data-field="price"]').focus(); }
        else if (event.target === opened || event.target.closest('.guest-dialog-close')) opened.close();
    });
    opened.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    opened.addEventListener('close', () => {
        document.removeEventListener('planStateChanged', redraw);
        window.removeEventListener('linked-plans-balance', redraw);
        opened.remove();
        if (dialog === opened) dialog = null;
        document.querySelector('[data-guest-page-open]')?.focus({ preventScroll: true });
    });
    document.body.append(opened);
    draw();
    opened.showModal();
}

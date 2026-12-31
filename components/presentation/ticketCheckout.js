// Buying tickets. Looks and reads like the plan checkout, but is separate from it: a guest pays for
// their own tickets, needs no account, and never sees what the event costs. The server sets the price
// and holds the spots (netlify/functions/utils/event-ticket-orders.mjs).
//
// Not a <dialog>: a bank's own check opens on the page itself, and would be stuck behind one.
import { state } from '../../state.js';
import { STRIPE_PUBLISHABLE_KEY } from '../../config.js';
import { loadStripe, renderRichText } from '../../utils.js';
import { getPaymentAppConfig } from '../../utils/paymentApps.mjs';
import { announceHolders, buyTickets, loadTickets, rememberOrder, ticketInfo } from '../../utils/ticketSales.js';
import { MOST_TICKETS, orderAmounts, orderCode, ticketWords } from '../../utils/ticketFees.mjs';
import { element } from '../packages/packageView.js';
import { workDone } from '../../utils/workDone.js';
import { eventWhen } from './headerSummary.js';
import { goingActions, ticketStub } from './guestMenu.js';

const money = cents => `$${(cents / 100).toFixed(2)}`;
const eventName = () => state.eventDetails.combined.get('eventName') || 'this event';

const TEMPLATE = `
<div class="ticket-window guest-dialog" role="dialog" aria-modal="true" aria-labelledby="ticket-title">
<header class="guest-dialog-head"><h2 id="ticket-title">Get tickets</h2><button type="button" class="guest-dialog-close" aria-label="Close">×</button></header>
<form class="guest-dialog-body" novalidate>
    <p class="ticket-event"></p>
    <p class="ticket-when" hidden></p>
    <p class="guest-dialog-notice" data-test hidden>Test mode: no money is taken, and this order won’t count.</p>
    <div class="ticket-kinds"></div>
    <div class="guest-dialog-fields">
        <label>Name<input name="name" autocomplete="name" maxlength="100" required></label>
        <label>Email<input name="email" type="email" autocomplete="email" maxlength="200" required></label>
    </div>
    <div class="payment-method-tabs" role="group" aria-label="How to pay">
        <button type="button" class="payment-method-tab" data-pay="card">Card or bank</button>
        <button type="button" class="payment-method-tab" data-pay="direct">Pay direct</button>
    </div>
    <p class="guest-dialog-note" data-fee hidden></p>
    <div data-panel="card"><div id="ticket-payment-element"></div><p class="guest-dialog-note" data-loading>Loading payment…</p></div>
    <fieldset data-panel="direct"><legend class="guest-dialog-note">Pay the host yourself. Your spots are held, and the host confirms when the money arrives.</legend></fieldset>
    <table class="ticket-sums"><tbody></tbody></table>
    <section class="ticket-terms" hidden><h3>Terms &amp; Conditions</h3><div></div></section>
    <p class="ticket-error" role="alert"></p>
    <button type="submit" class="ticket-submit"></button>
</form></div>`;

let current = null;

/** Keep the page behind out of reach, except for what Stripe puts on it. */
function coverPage(overlay) {
    const covered = [...document.body.children].filter(node => node !== overlay && !node.inert && node.tagName !== 'IFRAME' && !node.querySelector(':scope > iframe[name^="__privateStripe"]'));
    covered.forEach(node => { node.inert = true; });
    return () => covered.forEach(node => { node.inert = false; });
}

function directRow({ key, name, handle }, checked) {
    const app = getPaymentAppConfig(key);
    const row = element('label', '', 'quick-pay-option-btn ticket-direct');
    const input = element('input');
    Object.assign(input, { type: 'radio', name: 'direct', value: key, checked });
    const words = element('span', '', 'quick-pay-option-info');
    words.append(element('span', name, 'quick-pay-option-name'), element('span', app.getDisplayHandle(handle), 'quick-pay-option-handle'));
    row.append(input, element('span', app.icon, `quick-pay-icon ${app.cssClass}`), words);
    return row;
}

/** One kind of ticket: what it is, and how many. When there is only one, it needs no name. */
function kindRow({ id, name, note, price, left }) {
    const row = element('div', '', 'ticket-quantity');
    row.dataset.kind = id;
    const words = element('span', name || 'How many?');
    words.id = `ticket-kind-${id}`;
    if (name) words.append(element('small', [money(Math.round(price * 100)), note, left === 0 ? 'Sold out' : left != null && left <= 10 && `${left} left`].filter(Boolean).join(' · ')));
    const group = element('div');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', words.id);
    const step = (by, sign, label) => {
        const button = element('button', sign);
        button.type = 'button';
        button.dataset.step = by;
        button.setAttribute('aria-label', name ? `${label} ${name}` : label);
        return button;
    };
    const count = element('output', '0');
    count.setAttribute('aria-live', 'polite');
    group.append(step(-1, '−', 'One fewer'), count, step(1, '+', 'One more'));
    row.append(words, group);
    return row;
}

/** How to pay a reserved order: a link that fills in the amount, or details to copy. */
function payInstructions(order, option) {
    if (!option) return [];
    const app = getPaymentAppConfig(option.key);
    const [dollars, about] = [order.totalCents / 100, `${orderCode(order.id)}, ${ticketWords(order)}, ${eventName()}`];
    const url = app.getUrl(option.handle, dollars, about);
    const code = element('p', 'Put this order code in the payment’s note, so the host can tell it’s from you:', 'ticket-code');
    code.append(element('strong', orderCode(order.id)));
    const details = element('p', `${option.name}: ${app.getDisplayHandle(option.handle)}`, 'ticket-pay-to');
    if (/^https?:\/\//.test(url || '')) {
        const link = element('a', `Open ${option.name}`, 'ticket-submit');
        Object.assign(link, { href: url, target: '_blank', rel: 'noopener noreferrer' });
        return [code, details, link];
    }
    const copy = element('button', 'Copy payment details', 'ticket-submit');
    copy.type = 'button';
    copy.addEventListener('click', () => navigator.clipboard.writeText(app.getCopyText(option.handle, dollars, about))
        .then(() => { copy.textContent = 'Copied'; }, () => { copy.textContent = 'Select the details above to copy them'; }));
    return [code, details, copy];
}

const RESULTS = {
    paid: order => ['You’re going!', `You have ${ticketWords(order)} for ${eventName()}. A confirmation email is on its way.`],
    processing: order => ['Bank payment on its way', `${ticketWords(order)} for ${eventName()} ${order.quantity === 1 ? 'is' : 'are'} held for you. Bank payments usually take 2 to 4 business days, and you’ll get an email when it arrives.`],
    pending: order => [`Now pay ${money(order.totalCents)}`, `${ticketWords(order)} for ${eventName()} ${order.quantity === 1 ? 'is' : 'are'} held for you. The host confirms when your payment arrives, and you’ll get an email.`],
    unknown: () => ['Checking your payment', 'Your payment was sent, but we couldn’t confirm it yet. You’ll get an email when it’s confirmed. Please don’t pay again before then.'],
    none: () => ['Payment not finished', 'You weren’t charged. You can try again.'],
};

/** Open the window. `choose` is a kind of ticket to start with; `result` shows an order that was already made instead of the form. */
export async function openTicketCheckout({ result = null, choose = null } = {}) {
    if (current) return;
    const planId = state.session.id;
    const before = document.activeElement;
    const overlay = element('div', '', 'ticket-overlay');
    overlay.innerHTML = TEMPLATE;
    current = overlay;
    const $ = selector => overlay.querySelector(selector);
    const form = $('form');
    let info = ticketInfo();
    const chosen = choose ? { [choose]: 1 } : {}; // how many of each kind
    let pay = null;
    let type = 'card';
    let busy = false;
    let order = null; // a card order that isn't paid yet
    let stripe = null;
    let elements = null;
    let done = false;
    let going = false; // paid: celebrated once they have read this window
    const directIds = { orderId: crypto.randomUUID(), key: crypto.randomUUID() };

    document.body.append(overlay);
    const uncover = coverPage(overlay);
    const isOpen = () => current === overlay;

    function close() {
        if (busy || !isOpen()) return;
        current = null;
        uncover();
        overlay.remove();
        document.removeEventListener('keydown', onKey, true);
        if (order && !done) buyTickets(planId, { action: 'release', orderId: order.id, key: order.key }).catch(() => {}).then(() => loadTickets());
        else if (done) void loadTickets();
        (before?.isConnected ? before : (choose && document.querySelector(`[data-choose-ticket="${CSS.escape(choose)}"]`)) || document.querySelector('[data-get-tickets]'))?.focus({ preventScroll: true });
        if (going) workDone({ kind: 'rsvp', how: 'ticket', name: eventName(), answer: 'yes', here: true });
    }
    function onKey(event) { if (event.key === 'Escape') { event.stopPropagation(); close(); } }
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('click', event => { if (event.target === overlay || event.target.closest('.guest-dialog-close')) close(); });

    function showResult(finished) {
        done = true;
        const known = RESULTS[finished.status] ? finished.status : finished.status === 'unknown' ? 'unknown' : 'none';
        going = known === 'paid';
        if (['paid', 'processing'].includes(known)) announceHolders();
        const [title, text] = RESULTS[known](finished);
        $('#ticket-title').textContent = title;
        const body = element('div', '', 'guest-dialog-body');
        const words = element('p', text);
        words.setAttribute('role', 'status');
        body.append(words);
        if (finished.test) body.append(element('p', 'Test mode: no money was taken.', 'guest-dialog-notice'));
        if (known === 'pending') body.append(...payInstructions(finished, info?.direct.find(({ key }) => key === finished.method)));
        if (['paid', 'processing'].includes(known)) body.append(ticketStub(finished), goingActions());
        const finish = element('button', 'Done', known === 'pending' ? 'ticket-done' : 'ticket-submit');
        finish.type = 'button';
        finish.addEventListener('click', close);
        body.append(finish);
        form.replaceWith(body);
        finish.focus();
    }

    const lines = () => info.types.filter(kind => chosen[kind.id]).map(kind => ({ ...kind, quantity: chosen[kind.id] }));
    const quantity = () => lines().reduce((sum, line) => sum + line.quantity, 0);
    const amounts = () => orderAmounts(lines(), pay === 'card' ? type : null);
    /** How many more of a kind can be added. */
    const room = kind => Math.min(Math.min(MOST_TICKETS, info.left ?? MOST_TICKETS) - quantity(), (kind.left ?? MOST_TICKETS) - (chosen[kind.id] || 0));

    /** The kinds may have changed since: keep what can still be had. */
    function drawKinds() {
        const only = info.types.length === 1;
        const wanted = { ...chosen };
        Object.keys(chosen).forEach(id => { delete chosen[id]; });
        for (const kind of info.types) chosen[kind.id] = Math.max(0, Math.min(wanted[kind.id] ?? (only ? 1 : 0), room(kind)));
        $('.ticket-kinds').replaceChildren(...info.types.map(kind => kindRow(only ? { ...kind, name: '' } : kind)));
    }

    function draw() {
        const due = amounts();
        const count = quantity();
        for (const kind of info.types) {
            const row = $(`[data-kind="${CSS.escape(kind.id)}"]`);
            row.querySelector('output').textContent = chosen[kind.id];
            row.querySelector('[data-step="-1"]').disabled = busy || chosen[kind.id] <= (info.types.length === 1 ? 1 : 0);
            row.querySelector('[data-step="1"]').disabled = busy || room(kind) <= 0;
        }
        const rows = lines().map(line => [`${ticketWords({ quantity: line.quantity, lines: [line] })} at ${money(Math.round(line.price * 100))}`, money(Math.round(line.price * 100) * line.quantity)]);
        if (pay === 'card' && count) rows.push([type === 'us_bank_account' ? 'Bank fee' : 'Card fee', money(due.feeCents)]);
        rows.push(['Total', money(due.totalCents)]);
        $('.ticket-sums tbody').replaceChildren(...rows.map(([label, value]) => {
            const row = element('tr');
            const head = element('th', label);
            head.scope = 'row';
            row.append(head, element('td', value));
            return row;
        }));
        overlay.querySelectorAll('[data-pay]').forEach(tab => { tab.classList.toggle('active', tab.dataset.pay === pay); tab.setAttribute('aria-pressed', tab.dataset.pay === pay); tab.disabled = busy; });
        overlay.querySelectorAll('[data-panel]').forEach(panel => { panel.hidden = panel.dataset.panel !== pay; });
        $('[data-test]').hidden = !(pay === 'card' && info.card?.test);
        const submit = $('.ticket-submit');
        submit.disabled = busy || !info.onSale || !count || (pay === 'card' && !elements);
        submit.textContent = busy ? 'One moment…' : !count ? 'Choose your tickets' : pay === 'direct' ? `Reserve ${ticketWords({ quantity: count })}` : `Pay ${money(due.totalCents)}`;
        elements?.update({ amount: Math.max(50, due.totalCents) }); // Stripe’s form takes no less, even before anything is chosen
    }

    async function prepareCard() {
        try {
            await loadStripe();
            if (!isOpen()) return;
            stripe = window.Stripe(info.card.publishableKey || STRIPE_PUBLISHABLE_KEY);
            const next = stripe.elements({ mode: 'payment', currency: 'usd', amount: Math.max(50, amounts().totalCents), ...(document.documentElement.dataset.theme === 'dark' && { appearance: { theme: 'night' } }) });
            const payment = next.create('payment', { fields: { billingDetails: { name: 'never', email: 'never' } } });
            payment.on('change', event => { if (event.value?.type && event.value.type !== type) { type = event.value.type; draw(); } });
            payment.on('ready', () => { $('[data-loading]')?.remove(); });
            payment.on('loaderror', () => { $('[data-loading]')?.remove(); $('.ticket-error').textContent = 'Card payment couldn’t load. Close this window and try again.'; });
            payment.mount('#ticket-payment-element');
            elements = next;
            draw();
        } catch {
            if (isOpen() && $('[data-loading]')) $('[data-loading]').textContent = 'Card payment couldn’t load. Close this window and try again.';
        }
    }

    async function payOnline(buyer) {
        const checked = await elements.submit();
        if (checked.error) throw new Error(checked.error.message);
        const started = await buyTickets(planId, { action: 'start', type, ...buyer, ...(order && { orderId: order.id, key: order.key }) });
        rememberOrder(started.order, planId);
        if (!started.clientSecret) return started.order;
        order = started.order;
        const back = new URL('/', window.location.origin);
        back.search = new URLSearchParams({ session: planId, view: 'present', ticket_order: order.id });
        const { error } = await stripe.confirmPayment({
            elements, clientSecret: started.clientSecret, redirect: 'if_required',
            confirmParams: { return_url: back.href, payment_method_data: { billing_details: { name: buyer.name, email: buyer.email } } },
        });
        if (error) throw new Error(error.message || 'The payment didn’t go through. Try again, or choose another way to pay.');
        const finished = await buyTickets(planId, { action: 'finish', orderId: order.id, key: order.key }).then(answer => answer.order, () => null);
        return finished && finished.status !== 'held' ? finished : { ...order, status: 'unknown' };
    }

    async function submit(event) {
        event.preventDefault();
        if (busy || !quantity() || !form.reportValidity()) return;
        const tickets = Object.fromEntries(lines().map(line => [line.id, line.quantity]));
        const buyer = { tickets, name: form.elements.name.value.trim(), email: form.elements.email.value.trim(), totalCents: amounts().totalCents };
        $('.ticket-error').textContent = '';
        busy = true;
        draw();
        try {
            let finished;
            if (pay === 'card') finished = await payOnline(buyer);
            else {
                ({ order: finished } = await buyTickets(planId, { action: 'direct', method: form.elements.direct.value, ...buyer, ...directIds }));
                rememberOrder(finished, planId);
                if (order) buyTickets(planId, { action: 'release', orderId: order.id, key: order.key }).catch(() => {}); // a card they gave up on
            }
            busy = false;
            showResult(finished);
        } catch (error) {
            busy = false;
            if (error.changed) info = await loadTickets() || info;
            if (!isOpen()) return;
            if (error.changed) drawKinds();
            draw();
            $('.ticket-error').textContent = error.message;
        }
    }

    if (result) { showResult(result); return; }
    $('.ticket-event').textContent = eventName();
    $('.ticket-when').textContent = eventWhen();
    $('.ticket-when').hidden = !eventWhen();
    form.hidden = true;
    info = await loadTickets() || info;
    if (!isOpen()) return;
    form.hidden = false;
    if (!info?.onSale || info.closed || info.left === 0 || !(info.card || info.direct.length)) {
        const message = !info ? 'Tickets couldn’t be loaded. Try again shortly.' : info.left === 0 ? 'Sold out.' : info.closed ? 'Ticket sales have ended.' : 'Tickets aren’t on sale right now.';
        const sorry = element('p', message, 'guest-dialog-body');
        form.replaceWith(sorry);
        $('.guest-dialog-close').focus();
        return;
    }
    const { user } = state.session;
    if (user?.isAuthenticated) { form.elements.name.value = user.name || ''; form.elements.email.value = user.email || ''; }
    pay = info.card ? 'card' : 'direct';
    $('.payment-method-tabs').hidden = !(info.card && info.direct.length);
    $('[data-fee]').hidden = !info.card;
    $('[data-fee]').textContent = `Paying by card or bank adds a fee${info.direct.length ? '; paying the host directly doesn’t' : ''}.`;
    $('fieldset').append(...info.direct.map((option, index) => directRow(option, index === 0)));
    if (info.terms) {
        $('.ticket-terms').hidden = false;
        $('.ticket-terms div').innerHTML = renderRichText(info.terms);
        $('.ticket-terms').append(element('p', 'By ordering, you agree to these terms.', 'guest-dialog-note'));
    }
    drawKinds();
    form.addEventListener('submit', submit);
    form.addEventListener('click', event => {
        const step = event.target.closest('[data-step]');
        const tab = event.target.closest('[data-pay]');
        if (step) chosen[step.closest('[data-kind]').dataset.kind] += Number(step.dataset.step);
        if (tab) { pay = tab.dataset.pay; $('.ticket-error').textContent = ''; }
        if (step || tab) draw();
    });
    draw();
    // With several kinds, choosing comes first: typing would bring up a phone's keyboard over them.
    if (info.types.length > 1) ($(`[data-kind="${CSS.escape(choose || '')}"] [data-step="1"]:enabled`) || $('[data-step="1"]:enabled') || $('.guest-dialog-close')).focus();
    else form.elements[form.elements.name.value ? 'email' : 'name'].focus();
    if (info.card) void prepareCard();
}

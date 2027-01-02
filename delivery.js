// /delivery: shops that deliver, one shop's items and order form (?shop=), and an order (?order=&key=).
import { STRIPE_PUBLISHABLE_KEY } from './config.js';
import { deliveryAmounts, MAX_PER_ITEM, orderWords } from './utils/delivery.mjs';
import { callDelivery, clockTime, el, facts, hoursText, keepFresh, money } from './utils/deliveryPage.js';
import { rateForm, ratingText, starsNode } from './utils/servicesPage.js';
import { getPaymentAppConfig } from './utils/paymentApps.mjs';

const page = document.getElementById('page');
const params = new URLSearchParams(location.search);
const call = (body, query) => callDelivery('delivery', { body, query });
const saved = (store, key, fallback) => { try { return JSON.parse(store.getItem(key)) ?? fallback; } catch { return fallback; } };
const keep = (store, key, value) => { try { store.setItem(key, JSON.stringify(value)); } catch { /* private browsing: nothing is remembered */ } };
const myOrders = () => saved(localStorage, 'deliveryOrders', []);
const orderUrl = ({ id, key }) => `/delivery?${new URLSearchParams({ order: id, key })}`;

function sorry(error, back = true) {
    page.replaceChildren(el('h1', {}, 'Local delivery'), el('p', { role: 'alert' }, error.message), back && el('a', { href: '/delivery', className: 'dl-button' }, 'See all shops'));
}

// ---- Shops --------------------------------------------------------------------------

async function showShops() {
    page.classList.add('dl-narrow');
    const { shops } = await call();
    const recent = myOrders().filter(({ at }) => Date.now() - at < 3 * 86400000);
    page.replaceChildren(
        el('h1', {}, 'Local delivery'), el('p', { className: 'dl-lead' }, 'Order from small shops nearby. People in the neighborhood bring it on foot, by bike or by car.'),
        ...(recent.length ? [el('section', { className: 'dl-card' }, el('h2', {}, 'Your recent orders'), recent.map(order => el('p', {}, el('a', { href: orderUrl(order) }, `${order.name}, ${new Date(order.at).toLocaleDateString([], { month: 'short', day: 'numeric' })} at ${clockTime(order.at)}`))))] : []),
        shops.length ? el('ul', { className: 'dl-shops' }, shops.map(shop => el('li', {}, el('a', { href: `/delivery?shop=${shop.storeId}` },
            el('div', {}, el('h2', { style: 'margin:0' }, shop.name), el('span', { className: 'dl-small' }, [shop.address, hoursText(shop), `Delivery from ${money(shop.baseFeeCents)}`].filter(Boolean).join(' · '))),
            el('span', { className: `dl-tag${shop.open && shop.available ? ' is-good' : ''}` }, !shop.open ? 'Closed' : shop.available ? 'Delivering now' : 'Nobody available'))))) : el('p', {}, 'No shops deliver yet.'),
        el('p', { className: 'dl-small', style: 'margin-top:24px' }, 'Want to earn by delivering? ', el('a', { href: '/deliver-with-us' }, 'Deliver with us')),
    );
}

// ---- One shop -----------------------------------------------------------------------

const loadStripe = () => new Promise((resolve, reject) => {
    if (window.Stripe) { resolve(); return; }
    document.head.append(el('script', { src: 'https://js.stripe.com/v3/', onload: resolve, onerror: reject }));
});

async function showShop(storeId) {
    let menu = await call(null, { storeId });
    const basketKey = `deliveryBasket:${storeId}`;
    const basket = new Map(saved(sessionStorage, basketKey, []));
    let quote = null;
    let tipCents = 0;
    let method = menu.card ? 'card' : menu.direct[0]?.key;
    let busy = false;
    let stripe = null;
    let elements = null;
    let pending = null; // a card order that isn't paid yet: { id, key, for }
    document.title = `${menu.shop.name} · Local delivery`;

    const { shop } = menu;
    const items = el('ul', { className: 'dl-items' });
    const sums = el('tbody');
    const sumsTable = el('table', { className: 'dl-sums' }, sums);
    const estimate = el('div', { className: 'dl-estimate', hidden: true });
    estimate.setAttribute('role', 'status');
    const addressError = el('p', { className: 'dl-error' });
    const error = el('p', { className: 'dl-error' });
    [addressError, error].forEach(node => node.setAttribute('role', 'alert'));
    const input = props => el('input', { required: true, ...props });
    const addressForm = el('form', {},
        el('label', {}, 'Delivery address', input({ name: 'address', autocomplete: 'street-address', placeholder: 'Street, city and ZIP code', maxLength: 200 })),
        el('button', { className: 'dl-button is-plain dl-wide' }, 'Check time and price'), addressError);
    const card = el('div', { id: 'card-element' });
    const tips = el('fieldset', {}, el('legend', {}, 'Tip for whoever delivers it'), el('div', { className: 'dl-tips' },
        [0, 200, 400, 600].map(cents => el('label', { className: 'dl-choice' }, el('input', { type: 'radio', name: 'tip', value: cents, checked: !cents }), cents ? `$${cents / 100}` : 'None'))));
    const ways = el('fieldset', {}, el('legend', {}, 'How to pay'),
        menu.card && el('label', { className: 'dl-choice' }, el('input', { type: 'radio', name: 'method', value: 'card', checked: method === 'card' }), el('span', {}, 'Card', el('small', {}, 'Adds a card fee'))),
        menu.direct.map(({ key, name, handle }) => el('label', { className: 'dl-choice' }, el('input', { type: 'radio', name: 'method', value: key, checked: method === key }), el('span', {}, name, el('small', {}, key === 'in-person' ? handle : `Straight to the shop: ${getPaymentAppConfig(key).getDisplayHandle(handle)}`)))));
    const submit = el('button', { className: 'dl-button dl-wide' });
    const orderForm = el('form', { hidden: true }, tips,
        el('label', {}, 'Name', input({ name: 'name', autocomplete: 'name', maxLength: 100 })),
        el('div', { className: 'dl-pair' }, el('label', {}, 'Phone', input({ name: 'phone', type: 'tel', autocomplete: 'tel', maxLength: 30 })), el('label', {}, 'Email', input({ name: 'email', type: 'email', autocomplete: 'email', maxLength: 200 }))),
        el('label', {}, 'Delivery note', el('small', {}, 'Optional: apartment, gate code, where to leave it'), el('input', { name: 'note', maxLength: 300 })),
        ways, menu.card && card, el('div', { style: 'height:16px' }), error, submit,
        el('p', { className: 'dl-small', style: 'margin:12px 0 0' }, 'Your name, phone and address are shared with the shop and whoever brings your order. ', el('a', { href: '/privacy-policy.html#delivery' }, 'How they’re used')));
    const closed = !shop.open ? `${shop.name} is closed right now${hoursText(shop) ? `. It’s open ${hoursText(shop)}` : ''}.` : !shop.available ? 'Nobody is available to deliver right now. You can look around and check back soon.' : '';

    page.classList.remove('dl-narrow');
    page.replaceChildren(
        el('p', { style: 'margin:0' }, el('a', { href: '/delivery' }, 'All shops')), el('h1', {}, shop.name),
        el('p', { className: 'dl-lead' }, [shop.address, hoursText(shop), `delivers up to ${shop.maxMiles} miles`, shop.minimumCents && `${money(shop.minimumCents)} minimum`].filter(Boolean).join(' · ')),
        ...(closed ? [el('p', { className: 'dl-note' }, closed)] : []), ...(menu.practice ? [el('p', { className: 'dl-note' }, 'This is a preview: orders here are for practice, and nobody is emailed or charged.')] : menu.card?.test ? [el('p', { className: 'dl-note' }, 'Cards are in test mode: no money is taken.')] : []),
        el('div', { className: 'dl-shop' }, el('section', {}, items), el('section', { className: 'dl-card' }, el('h2', {}, 'Your order'), sumsTable, addressForm, estimate, orderForm)),
    );

    const lines = () => menu.items.filter(({ id }) => basket.get(id)).map(item => ({ ...item, quantity: basket.get(item.id) }));
    const due = () => deliveryAmounts({ lines: lines(), feeCents: quote?.feeCents || 0, tipCents, card: method === 'card' && Boolean(quote) });
    const most = item => Math.min(MAX_PER_ITEM, item.stock ?? MAX_PER_ITEM);

    function drawItems() {
        for (const item of menu.items) if (basket.has(item.id)) basket.set(item.id, Math.min(basket.get(item.id), most(item)));
        items.replaceChildren(...(menu.items.length ? menu.items.map(item => {
            const step = (by, sign, label) => el('button', { type: 'button', ariaLabel: `${label} ${item.name}`, data: { item: item.id, step: by } }, sign);
            const count = el('output', { data: { count: item.id } });
            count.setAttribute('aria-live', 'polite');
            return el('li', {}, item.image && el('img', { src: item.image, alt: '', loading: 'lazy' }),
                el('div', { className: 'dl-about' }, el('h3', {}, item.name), item.description && el('p', { className: 'dl-small' }, item.description), el('span', {}, money(item.priceCents)), item.stock != null && item.stock <= 5 && el('span', { className: 'dl-small' }, item.stock ? ` · ${item.stock} left` : ' · Sold out')),
                el('div', { className: 'dl-count' }, step(-1, '−', 'Remove one'), count, step(1, '+', 'Add')));
        }) : [el('li', {}, 'Nothing is listed for delivery yet.')]));
    }

    function draw() {
        const chosen = lines();
        const amounts = due();
        keep(sessionStorage, basketKey, [...basket].filter(([, count]) => count));
        for (const item of menu.items) {
            const quantity = basket.get(item.id) || 0;
            items.querySelector(`[data-count="${item.id}"]`).textContent = quantity;
            items.querySelector(`[data-item="${item.id}"][data-step="-1"]`).disabled = busy || !quantity;
            items.querySelector(`[data-item="${item.id}"][data-step="1"]`).disabled = busy || quantity >= most(item);
        }
        const rows = [...chosen.map(line => [`${line.quantity} × ${line.name}`, money(line.priceCents * line.quantity)]),
            ...(quote ? [['Delivery', money(quote.feeCents)], ...(tipCents ? [['Tip', money(tipCents)]] : []), ...(amounts.cardFeeCents ? [['Card fee', money(amounts.cardFeeCents)]] : [])] : []), [quote ? 'Total' : 'Items', money(amounts.totalCents)]];
        sums.replaceChildren(...rows.map(([label, value]) => { const head = el('th', { scope: 'row' }, label); return el('tr', {}, head, el('td', {}, value)); }));
        sumsTable.hidden = !chosen.length;
        estimate.hidden = !quote;
        orderForm.hidden = !quote;
        card.hidden = method !== 'card';
        const short = shop.minimumCents - amounts.itemsCents;
        submit.disabled = busy || !chosen.length || short > 0 || (method === 'card' && !elements) || !method;
        submit.textContent = busy ? 'One moment…' : !chosen.length ? 'Choose something first' : short > 0 ? `Add ${money(short)} more to order` : method === 'card' ? `Pay ${money(amounts.totalCents)}` : `Order for ${money(amounts.totalCents)}`;
        elements?.update({ amount: Math.max(50, amounts.totalCents) });
    }

    async function prepareCard() {
        try {
            await loadStripe();
            stripe = window.Stripe(menu.card.publishableKey || STRIPE_PUBLISHABLE_KEY);
            elements = stripe.elements({ mode: 'payment', currency: 'usd', amount: Math.max(50, due().totalCents), paymentMethodTypes: ['card'], ...(document.documentElement.dataset.theme === 'dark' && { appearance: { theme: 'night' } }) });
            elements.create('payment', { fields: { billingDetails: { name: 'never', email: 'never' } } }).mount(card);
            draw();
        } catch { card.textContent = 'Card payment couldn’t load. Choose another way to pay, or reload the page.'; }
    }

    const release = () => { if (pending) { const { id, key } = pending; pending = null; return call({ action: 'release', orderId: id, key }).catch(() => null); } return null; };

    async function place() {
        const who = Object.fromEntries(['name', 'phone', 'email', 'note'].map(name => [name, orderForm.elements[name].value.trim()]));
        const order = { storeId, quote: quote.quote, method, tipCents, totalCents: due().totalCents, items: lines().map(({ id, quantity }) => ({ id, quantity })), ...who };
        if (method === 'card') { const checked = await elements.submit(); if (checked.error) throw new Error(checked.error.message); }
        // The same order again continues it; a changed one replaces it.
        const same = JSON.stringify(order);
        if (pending && pending.for !== same) {
            const ended = await release();
            if (ended?.order.paymentStatus === 'paid') return ended.order;
        }
        pending ||= { id: crypto.randomUUID(), key: crypto.randomUUID(), for: same };
        const started = await call({ action: 'order', orderId: pending.id, key: pending.key, ...order });
        if (method !== 'card' || started.order.paymentStatus === 'paid') return started.order;
        if (!started.clientSecret) { pending = null; throw new Error('The payment could not be started. Try again.'); }
        const { error: refused } = await stripe.confirmPayment({
            elements, clientSecret: started.clientSecret, redirect: 'if_required',
            confirmParams: { return_url: new URL(orderUrl(pending), location.origin).href, payment_method_data: { billing_details: { name: who.name, email: who.email } } },
        });
        if (refused) throw new Error(refused.message || 'The payment didn’t go through. Try again, or choose another way to pay.');
        return call({ action: 'finish', orderId: pending.id, key: pending.key }).then(({ order: done }) => done, () => started.order);
    }

    items.addEventListener('click', event => {
        const { item, step } = event.target.closest('button')?.dataset || {};
        if (!item || busy) return;
        basket.set(Number(item), Math.max(0, (basket.get(Number(item)) || 0) + Number(step)));
        draw();
    });
    addressForm.elements.address.addEventListener('input', () => { if (quote) { quote = null; draw(); } });
    addressForm.addEventListener('submit', async event => {
        event.preventDefault();
        const button = addressForm.querySelector('button');
        addressError.textContent = '';
        button.disabled = true;
        button.textContent = 'Checking…';
        try {
            quote = await call({ action: 'quote', storeId, address: addressForm.elements.address.value });
            estimate.replaceChildren(el('strong', {}, quote.range), `after the shop confirms · ${quote.miles} miles · ${money(quote.feeCents)} delivery`, el('div', { className: 'dl-small' }, `To ${quote.found}`));
        } catch (failure) { quote = null; addressError.textContent = failure.message; }
        button.disabled = false;
        button.textContent = 'Check time and price';
        draw();
        if (quote && menu.card && !stripe) void prepareCard();
    });
    orderForm.addEventListener('change', () => { tipCents = Number(orderForm.elements.tip.value); method = orderForm.elements.method?.value || method; draw(); });
    orderForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (busy || submit.disabled) return;
        busy = true;
        error.textContent = '';
        draw();
        try {
            const order = await place();
            keep(localStorage, 'deliveryOrders', [{ id: order.id, key: order.key, name: order.storeName, at: Date.now() }, ...myOrders().filter(({ id }) => id !== order.id)].slice(0, 10));
            sessionStorage.removeItem(basketKey);
            location.assign(orderUrl(order));
            return;
        } catch (failure) {
            busy = false;
            if (failure.restart || failure.changed || failure.requote) pending = null;
            if (failure.changed) { menu = { ...await call(null, { storeId }).catch(() => menu), card: menu.card, direct: menu.direct }; drawItems(); }
            if (failure.requote) { quote = null; addressError.textContent = failure.message; } else error.textContent = failure.message;
            draw();
        }
    });
    drawItems();
    draw();
}

// ---- An order -----------------------------------------------------------------------

function paySteps(order, payTo) {
    if (!payTo) return null;
    const app = getPaymentAppConfig(payTo.key);
    const dollars = order.totalCents / 100;
    const url = app.getUrl(payTo.handle, dollars, `Order ${order.code}`);
    const copy = () => navigator.clipboard.writeText(app.getCopyText(payTo.handle, dollars, `Order ${order.code}`)).catch(() => {});
    return el('section', { className: 'dl-card' }, el('h2', {}, `Pay ${money(order.totalCents)} with ${payTo.name}`),
        el('p', {}, `Send it to ${app.getDisplayHandle(payTo.handle)} and put ${order.code} in the note, so the shop can tell it’s yours.`),
        /^https?:\/\//.test(url || '') ? el('a', { className: 'dl-button', href: url, target: '_blank', rel: 'noopener noreferrer' }, `Open ${payTo.name}`) : app.getCopyText && el('button', { type: 'button', className: 'dl-button', onclick: event => { void copy(); event.target.textContent = 'Copied'; } }, 'Copy payment details'));
}

function drawOrder({ order, payTo, rated = null, providerRating = null, canRate = false }) {
    const reached = { checkout: 0, placed: 1, accepted: 2, on_the_way: 3, delivered: 4 }[order.status];
    const active = ['accepted', 'on_the_way'].includes(order.status);
    const arrival = active && order.etaAt && new Date(order.etaAt) > new Date() ? `Around ${clockTime(order.etaAt)}` : active ? 'Any time now' : order.status === 'placed' ? `${order.quoted} once the shop confirms` : '';
    const payment = { paid: 'Paid', refunded: `Refunded ${money(order.refundedCents)}`, unpaid: ['cancelled', 'expired'].includes(order.status) ? '' : order.payMethod === 'in-person' ? 'Pay when it arrives' : `Waiting for your ${order.payName} payment` }[order.paymentStatus];
    page.replaceChildren(
        el('h1', {}, orderWords(order)), el('p', { className: 'dl-lead', role: 'status' }, arrival),
        ...(order.test ? [el('p', { className: 'dl-note' }, 'This is a practice order.')] : []),
        ...(reached ? [el('ol', { className: 'dl-steps' }, ['Sent', 'Confirmed', 'On the way', 'Delivered'].map((label, index) => el('li', { className: index < reached ? 'is-done' : '' }, label)))] : []),
        ...[paySteps(order, payTo)].filter(Boolean),
        ...(canRate ? [el('section', { className: 'dl-card' }, rateForm(order.provider.name, async rating => { drawOrder(await call({ action: 'rate', orderId: order.id, key: order.key, ...rating })); }))] : []),
        ...(rated ? [el('section', { className: 'dl-card' }, el('h2', {}, 'Your rating'), starsNode(rated.stars), rated.comment && el('p', { style: 'margin:6px 0 0' }, rated.comment), rated.reply && el('p', { className: 'dl-soft', style: 'margin:6px 0 0' }, `${order.provider.name} answered: ${rated.reply}`))] : []),
        el('section', { className: 'dl-card' }, facts([
            ['From', order.storeName], ['Brought by', order.selfDelivered ? order.storeName : order.provider && `${order.provider.name} (${order.provider.mode.toLowerCase()})`], ['Rating', order.provider && providerRating?.average != null && ratingText(providerRating)],
            ['Call', order.provider?.phone && el('a', { href: `tel:${order.provider.phone.replace(/[^\d+]/g, '')}` }, order.provider.phone)], ['To', order.address], ['Note', order.note],
            ['Items', order.lines.map(line => `${line.quantity} × ${line.name}`).join('\n')], ['Total', money(order.totalCents)], ['Payment', payment], ['Order', order.code],
        ])),
        el('div', { className: 'dl-actions' }, el('a', { className: 'dl-button is-plain', href: `/delivery?shop=${order.storeId}` }, 'Back to the shop'),
            order.status === 'placed' && order.paymentStatus === 'unpaid' && el('button', { type: 'button', className: 'dl-button is-plain', onclick: async event => {
                event.target.disabled = true;
                try { drawOrder(await call({ action: 'cancel', orderId: order.id, key: order.key })); } catch (failure) { page.append(el('p', { className: 'dl-error', role: 'alert' }, failure.message)); }
            } }, 'Cancel order')),
    );
}

async function showOrder(orderId, key) {
    page.classList.add('dl-narrow');
    // Coming back from a bank's own check: the payment may have just finished.
    let last = await call({ action: 'finish', orderId, key });
    const load = async () => {
        if (['delivered', 'cancelled', 'expired'].includes(last.order.status) && last.shown) return;
        const next = await call(null, { orderId, key }).catch(() => null);
        if (!next) return;
        if (JSON.stringify(next) !== last.shown) drawOrder(next);
        last = { ...next, shown: JSON.stringify(next) };
    };
    await load();
    if (!last.shown) drawOrder(last);
    keepFresh(load, 20);
}

const start = params.get('order') ? showOrder(params.get('order'), params.get('key') || '') : params.get('shop') ? showShop(params.get('shop')) : showShops();
start.catch(error => sorry(error, Boolean(location.search)));

// "Local delivery" on the store dashboard: orders, what is owed to people who deliver, items and settings.
import { orderWords } from '../utils/delivery.mjs';
import { callDelivery, clockTime, el, keepFresh, money } from '../utils/deliveryPage.js';

const cents = value => Math.round(Number(value) * 100);
const dollars = value => (value / 100).toFixed(2);
const OPEN = ['placed', 'accepted', 'on_the_way'];

export function mountStoreDelivery(container, { storeId, storeAddress = '', items = [] } = {}) {
    let data = null;
    let busy = false;
    const status = el('p', { className: 'store-delivery-status' });
    status.setAttribute('role', 'status');
    const ordersBox = el('div');
    const setupBox = el('div', { className: 'store-delivery' });
    container.replaceChildren(el('div', { className: 'store-delivery' }, status, ordersBox, setupBox));
    const say = (text, error = false) => { status.textContent = text; status.classList.toggle('is-error', error); };

    async function act(body, done = 'Saved.', redrawSetup = false) {
        if (busy) return;
        busy = true;
        container.inert = true;
        say('One moment…');
        try {
            data = await callDelivery('delivery-shop', { body: { storeId, ...body } });
            drawOrders();
            if (redrawSetup) drawSetup();
            say(done);
        } catch (error) { say(error.message, true); } finally { busy = false; container.inert = false; }
    }
    const button = (label, onclick, main = false) => el('button', { type: 'button', className: main ? 'btn-primary' : 'btn-secondary', onclick }, label);

    function orderRow(order) {
        const { customer, provider } = order;
        const on = (action, label, main, question) => button(label, () => { if (!question || confirm(question)) void act({ action, orderId: order.id }); }, main);
        const unpaid = order.paymentStatus === 'unpaid' && order.status !== 'cancelled';
        const how = el('select', { ariaLabel: 'How it was paid' }, [...new Set([order.payMethod === 'in-person' ? 'Cash' : order.payName, 'Cash', ...data.pay.direct.filter(name => name !== 'Pay in person'), 'Card in person', 'Other'])].map(name => el('option', {}, name)));
        const payment = { paid: `Paid: ${order.paidHow}`, refunded: 'Refunded', unpaid: unpaid ? `Not paid yet (${order.payName})` : 'Not paid' }[order.paymentStatus];
        return el('div', { className: `store-delivery-row${order.status === 'placed' ? ' is-new' : ''}` },
            el('div', { className: 'store-delivery-head' }, el('span', {}, `${orderWords(order, 'shop')} · ${order.code}${order.test ? ' · practice' : ''}`), el('span', {}, money(order.totalCents))),
            el('p', {}, order.lines.map(line => `${line.quantity} × ${line.name}`).join(', ')),
            el('p', {}, `${customer.name}, ${customer.phone} · ${customer.address} (${order.miles} miles)`), order.note && el('p', {}, `Note: ${order.note}`),
            el('p', {}, [new Date(order.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }), payment, provider && `${provider.name}, ${provider.phone}, ${provider.mode.toLowerCase()}`, ['accepted', 'on_the_way'].includes(order.status) && order.etaAt && `expected around ${clockTime(order.etaAt)}`].filter(Boolean).join(' · ')),
            order.status === 'cancelled' && order.paymentStatus === 'paid' && el('p', {}, order.byCard ? `Refund ${money(order.totalCents)} to this customer in Stripe.` : `Send ${money(order.totalCents)} back to this customer.`),
            el('div', { className: 'store-delivery-actions' },
                order.status === 'placed' && on('accept', 'Accept', true),
                order.status === 'accepted' && !order.ready && on('ready', 'Ready for pickup', true),
                order.status === 'accepted' && !provider && !order.selfDelivered && on('ourselves', 'We’ll deliver it ourselves'),
                order.status === 'accepted' && order.selfDelivered && on('sent', 'On our way', order.ready),
                order.status === 'on_the_way' && on('arrived', 'Mark delivered', order.selfDelivered),
                unpaid && [how, button('Record payment', () => act({ action: 'paid', orderId: order.id, how: how.value }, 'Payment recorded.'))],
                ['placed', 'accepted'].includes(order.status) && on('cancel', 'Cancel order', false, `Cancel this order? ${customer.name} is told by email.`),
                order.paymentStatus === 'paid' && ['cancelled', 'delivered'].includes(order.status) && on('refunded', 'Mark refunded', false, order.byCard ? 'Have you refunded it in Stripe? This checks.' : 'Have you sent the money back?')));
    }

    function drawOrders() {
        if (!data.shop) { ordersBox.replaceChildren(); return; }
        const open = data.orders.filter(({ status: now }) => OPEN.includes(now));
        const past = data.orders.filter(({ status: now }) => !OPEN.includes(now));
        ordersBox.replaceChildren(el('div', { className: 'store-delivery' },
            ...(data.practice ? [el('p', { className: 'settings-notice' }, 'This is a preview with its own practice orders. Nobody is emailed or charged.')] : []),
            el('p', {}, data.shop.enabled ? `${data.peopleNow === 1 ? '1 person is' : `${data.peopleNow} people are`} available near you now. ` : 'Delivery is off. Turn it on in the settings below. ',
                el('a', { href: `/delivery?shop=${storeId}`, target: '_blank', rel: 'noopener' }, 'Open your order page')),
            el('section', {}, el('h4', {}, 'Orders'), open.length ? open.map(orderRow) : el('p', { className: 'status-msg' }, 'No open orders.'), past.length ? el('details', { style: 'margin-top:10px' }, el('summary', {}, `Finished (${past.length})`), past.map(orderRow)) : null),
            data.owed.length ? el('section', {}, el('h4', {}, 'To pay the people who delivered'), data.owed.map(person => el('div', { className: 'store-delivery-row' },
                el('div', { className: 'store-delivery-head' }, el('span', {}, person.name), el('span', {}, money(person.cents))), el('p', {}, `${person.orders.length} ${person.orders.length === 1 ? 'delivery' : 'deliveries'}, fees and tips · ${person.phone} · ${person.email}`),
                el('div', { className: 'store-delivery-actions' }, button('I’ve paid this', () => { if (confirm(`Record that you paid ${person.name} ${money(person.cents)}?`)) void act({ action: 'paid-out', providerId: person.userId, orders: person.orders }, 'Recorded.'); }))))) : null));
    }

    function itemRow(item) {
        const name = el('input', { value: item.name, maxLength: 120 });
        const price = el('input', { type: 'number', min: 0.5, step: 0.01, value: dollars(item.priceCents) });
        const stock = el('input', { type: 'number', min: 0, step: 1, value: item.stock ?? '', placeholder: 'Any' });
        const active = el('input', { type: 'checkbox', checked: item.active });
        const save = () => act({ action: 'item', id: item.id, name: name.value, description: item.description, priceCents: cents(price.value), stock: stock.value, active: active.checked });
        return el('div', { className: 'store-delivery-item' }, el('label', {}, 'Item', name), el('label', {}, 'Price, $', price), el('label', {}, 'In stock', stock), el('label', { className: 'is-check' }, active, 'For sale'),
            el('div', { className: 'store-delivery-actions', style: 'margin:0' }, button('Save', save), button('Remove', () => { if (confirm(`Remove ${item.name} from delivery?`)) void act({ action: 'remove-item', id: item.id }, 'Removed.', true); })));
    }

    function itemsPart() {
        const listed = new Set(data.items.map(({ catalogItemId }) => catalogItemId));
        const choices = items.filter(({ id, fields }) => Number(fields?.Price) > 0 && !listed.has(id)).sort((a, b) => a.fields.Name.localeCompare(b.fields.Name));
        const pick = el('select', { ariaLabel: 'Catalog item' }, choices.map(({ id, fields }) => el('option', { value: id }, `${fields.Name} ($${fields.Price})`)));
        const own = el('form', { className: 'store-delivery-grid', style: 'margin-top:12px' }, el('label', {}, 'New item', el('input', { name: 'name', required: true, maxLength: 120 })), el('label', {}, 'Price, $', el('input', { name: 'price', type: 'number', min: 0.5, step: 0.01, required: true })),
            el('label', {}, 'How many you have', el('input', { name: 'stock', type: 'number', min: 0, step: 1, placeholder: 'Leave empty for any number' })), el('label', {}, 'Description', el('input', { name: 'description', maxLength: 500 })), el('div', {}, el('button', { className: 'btn-primary' }, 'Add item')));
        own.addEventListener('submit', event => {
            event.preventDefault();
            const { name, price, stock, description } = own.elements;
            void act({ action: 'item', name: name.value, priceCents: cents(price.value), stock: stock.value, description: description.value }, 'Added.', true);
        });
        return el('details', { data: { part: 'items' }, open: !data.items.length }, el('summary', {}, `Items for delivery (${data.items.length})`),
            el('p', { className: 'status-msg' }, 'Prices here are what customers pay, so include any sales tax. For a one-of-a-kind piece, set “in stock” to 1. Alcohol, tobacco and cannabis can’t be delivered.'),
            data.items.map(itemRow), choices.length ? el('div', { className: 'store-delivery-actions' }, pick, button('Add from your catalog', () => act({ action: 'catalog-item', itemId: pick.value }, 'Added. Set how many you have, if it runs out.', true))) : null, own);
    }

    function settingsPart() {
        const shop = data.shop || { address: storeAddress, prepMinutes: 10, maxMiles: 3, baseFeeCents: 500, perMileCents: 100, minimumCents: 0 };
        const field = (label, name, props, hint) => el('label', {}, label, el('input', { name, required: true, ...props }), hint && el('small', {}, hint));
        const number = (min, max, step, value) => ({ type: 'number', min, max, step, value });
        const check = (label, name, checked) => el('label', { className: 'is-check is-wide' }, el('input', { type: 'checkbox', name, checked }), label);
        const form = el('form', { className: 'store-delivery-grid', style: 'margin-top:12px' },
            check('Take delivery orders', 'enabled', Boolean(shop.enabled)),
            el('label', { className: 'is-wide' }, 'Pickup address', el('input', { name: 'address', required: true, maxLength: 200, value: shop.address || '', placeholder: 'Street, city and ZIP code' })),
            field('Farthest delivery, miles', 'maxMiles', number(0.5, 25, 0.5, shop.maxMiles)), field('Time to prepare, minutes', 'prepMinutes', number(0, 240, 1, shop.prepMinutes)),
            field('Delivery fee, $', 'baseFee', number(0, 100, 0.25, dollars(shop.baseFeeCents)), 'All of it goes to whoever delivers'), field('Plus per mile, $', 'perMile', number(0, 50, 0.25, dollars(shop.perMileCents))),
            field('Smallest order, $', 'minimum', number(0, 500, 1, dollars(shop.minimumCents))),
            field('Opens', 'openFrom', { type: 'time', required: false, value: shop.openFrom || '' }, 'Pacific time. Leave both empty for always'), field('Closes', 'openUntil', { type: 'time', required: false, value: shop.openUntil || '' }),
            el('label', { className: 'is-wide' }, 'Note for pickup', el('input', { name: 'pickupNote', maxLength: 300, value: shop.pickupNote || '', placeholder: 'Ask at the counter' })),
            check('Customers may pay in person when it arrives', 'payInPerson', Boolean(shop.payInPerson)),
            el('p', { className: 'status-msg is-wide', style: 'grid-column:1/-1' }, data.pay ? `Customers can pay by: ${[data.pay.card && 'card, into your Stripe account', ...data.pay.direct].filter(Boolean).join(', ') || 'nothing yet'}. ` : '', 'Cards use the Stripe account on this page. Venmo, Cash App and Zelle come from Store Details.'),
            el('div', {}, el('button', { className: 'btn-primary' }, 'Save delivery settings')));
        form.addEventListener('submit', event => {
            event.preventDefault();
            const { elements: f } = form;
            void act({
                action: 'settings', enabled: f.enabled.checked, address: f.address.value, maxMiles: Number(f.maxMiles.value), prepMinutes: Number(f.prepMinutes.value), baseFeeCents: cents(f.baseFee.value), perMileCents: cents(f.perMile.value),
                minimumCents: cents(f.minimum.value), openFrom: f.openFrom.value, openUntil: f.openUntil.value, pickupNote: f.pickupNote.value, payInPerson: f.payInPerson.checked,
            }, 'Delivery settings saved.', true);
        });
        return el('details', { data: { part: 'settings' }, open: !data.shop?.enabled }, el('summary', {}, 'Delivery settings'), form);
    }

    /** Sections stay open or closed as someone left them. */
    function drawSetup() {
        const before = new Map([...setupBox.children].map(part => [part.dataset.part, part.open]));
        const parts = [...(data.shop ? [itemsPart()] : []), settingsPart()];
        for (const part of parts) if (before.has(part.dataset.part)) part.open = before.get(part.dataset.part);
        setupBox.replaceChildren(...parts);
    }

    const load = async (first = false) => {
        if (busy) return;
        try {
            const next = await callDelivery('delivery-shop', { query: { storeId } });
            // Not while someone is choosing how an order was paid.
            if (busy || (!first && (JSON.stringify(next) === JSON.stringify(data) || ordersBox.contains(document.activeElement)))) return;
            data = next;
            drawOrders();
            if (first) drawSetup();
        } catch (error) { if (first) say(error.message, true); }
    };
    void load(true);
    keepFresh(() => { if (data?.shop) void load(); }, 30);
}

// Run against any static server on :8889. All reads and writes use fixture data, and Stripe is a stand-in.
// Ticket sales on the event page: buying by card and directly, what a guest is shown, and the host's orders.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { open } = require('./helpers/event-page.cjs');

const panel = page => page.locator('#presentation-guest-page');
const guestPage = { join: 'ticket', showItemPrices: false, items: {}, tickets: { general: { price: 50, onSale: true } } };
const SALE = { onSale: true, closed: false, left: 6, types: [{ id: 'general', name: '', note: '', price: 50, left: 6 }], price: 50, card: { source: 'site', publishableKey: null, test: false }, terms: 'No refunds after June 1.\n\nBring a coat.',
    direct: [{ key: 'venmo', name: 'Venmo', handle: '@shop' }, { key: 'check', name: 'Check', handle: 'Pay to Shop' }], storeId: 'recShop', mine: [] };
const count = body => Object.values(body.tickets || { general: body.quantity }).reduce((sum, each) => sum + each, 0);
const order = (body, extra) => ({ id: 'order-1', key: 'key-1', quantity: count(body), unitCents: 5000, feeCents: 0, totalCents: body.totalCents, method: body.type || body.method, methodName: 'Card', test: false, ...extra });

/** The server's side of a sale, for one buyer. */
function sale(changes = {}) {
    const now = { ...SALE, ...changes };
    let made = null;
    return (body, headers) => {
        if (!body) return [200, { ...now, mine: made && headers['x-ticket-orders'].includes('order-1:key-1') && made.status !== 'held' ? [made] : now.mine }];
        if (body.action === 'start') { made = order(body, { status: 'held' }); return [200, { order: made, clientSecret: 'secret-1' }]; }
        if (body.action === 'direct') { made = order(body, { status: 'pending', methodName: 'Venmo' }); return [200, { order: made }]; }
        if (body.action === 'finish') made = { ...made, status: 'paid' };
        if (body.action === 'release') made = { ...made, status: 'expired' };
        return [200, { order: made }];
    };
}

async function fill(checkout) {
    await checkout.getByLabel('Name').fill('Ann Lee');
    await checkout.getByLabel('Email').fill('ann@example.test');
}

async function card(browser, options) {
    const { page, sent, shot, done } = await open(browser, { who: 'visitor', options, guestPage, rsvps: true, tickets: sale() });
    await panel(page).getByText('Only 6 left.').waitFor();
    assert.doesNotMatch(await panel(page).innerText(), /fee/);
    const rsvp = page.locator('#presentation-rsvp-buttons');
    assert.match(await rsvp.innerText(), /Not getting a ticket\?/);
    assert.equal(await rsvp.getByRole('button', { name: 'Yes', exact: true }).count(), 0, 'going means having a ticket');
    assert.equal(await page.locator('#plan-rsvp-party').isVisible(), false, 'not before there is an answer to count');
    assert.doesNotMatch(await page.locator('#presentation-rsvp-section').innerText(), /No responses/);
    await shot('on-sale');
    // On phones the price and button stay at the bottom while the section's own button is off screen.
    const bar = page.locator('#event-ticket-bar');
    await page.evaluate(() => { document.querySelector('.presentation-itinerary-scroll').scrollTo({ top: 99999, behavior: 'instant' }); });
    if (options.isMobile) {
        await bar.getByText('$50 per person').waitFor();
        await shot('bar');
        await bar.getByRole('button', { name: 'Get tickets' }).click();
    } else {
        await page.waitForTimeout(300);
        assert.equal(await bar.isVisible(), false);
        await panel(page).getByRole('button', { name: 'Get tickets' }).click();
    }
    const checkout = page.getByRole('dialog', { name: 'Get tickets' });
    await checkout.getByRole('button', { name: 'Pay $51.75' }).waitFor();
    // The site header and chat button, which the real page shows over the event, stay behind the window.
    await page.evaluate(() => document.body.classList.add('workspace-ready'));
    await shot('window-top');
    const onTop = await checkout.evaluate(node => {
        // What is switched off is skipped when asking what is on top, so it is switched on for the question.
        const off = [...document.body.children].filter(each => each.inert);
        off.forEach(each => { each.inert = false; });
        const found = [document.getElementById('main-header'), document.getElementById('chat-toggle-button'), node.querySelector('.guest-dialog-close')].map(each => {
            const { left, top, width, height } = each.getBoundingClientRect();
            return width > 0 && height > 0 && !!document.elementFromPoint(left + width / 2, top + height / 2)?.closest('.ticket-overlay');
        });
        off.forEach(each => { each.inert = true; });
        return found;
    });
    assert.deepEqual(onTop, [true, true, true]);
    await page.evaluate(() => document.body.classList.remove('workspace-ready'));
    await checkout.getByText('Paying by card or bank adds a fee; paying the host directly doesn’t.').waitFor();
    await checkout.getByText('Saturday, June 5, 2027').waitFor();
    await checkout.getByRole('button', { name: 'One more' }).click();
    assert.match(await checkout.locator('.ticket-sums').innerText(), /2 tickets at \$50\.00\s+\$100\.00\s+Card fee\s+\$3\.20\s+Total\s+\$103\.20/);
    await page.evaluate(() => window.choosePayment('us_bank_account'));
    assert.match(await checkout.locator('.ticket-sums').innerText(), /Bank fee\s+\$0\.80\s+Total\s+\$100\.80/);
    assert.equal(await page.evaluate(() => window.stripeCalls[0].amount), 10080, 'Stripe is shown the same amount');
    await page.evaluate(() => window.choosePayment('card'));
    assert.match(await checkout.locator('.ticket-terms').innerText(), /No refunds after June 1[\s\S]*Bring a coat[\s\S]*agree to these terms/);
    await shot('checkout');
    assert.ok(await checkout.evaluate(node => node.scrollWidth <= node.clientWidth), 'nothing runs off the side');
    await checkout.getByRole('button', { name: 'Pay $103.20' }).click();
    assert.equal(sent.length, 0, 'not without a name and email');
    await fill(checkout);
    await page.evaluate(() => { window.declined = 'Your card was declined.'; });
    await checkout.getByRole('button', { name: 'Pay $103.20' }).click();
    await checkout.getByRole('alert').getByText('Your card was declined.').waitFor();
    await page.evaluate(() => { window.declined = null; });
    await checkout.getByRole('button', { name: 'Pay $103.20' }).click();
    await page.getByRole('heading', { name: 'You’re going!' }).waitFor();
    const starts = sent.filter(body => body.action === 'start');
    assert.deepEqual([starts.length, starts[0].orderId, starts[1].orderId, starts[1].key, starts[1].totalCents, starts[1].tickets.general], [2, undefined, 'order-1', 'key-1', 10320, 2], 'trying again is the same order');
    const confirmed = await page.evaluate(() => window.confirmed);
    assert.equal(confirmed.clientSecret, 'secret-1');
    assert.match(confirmed.return_url, /session=recPlanA&view=present&ticket_order=order-1$/);
    await shot('paid');
    await page.getByRole('button', { name: 'Done' }).click();
    await panel(page).getByText('You have 2 tickets.').waitFor();
    await panel(page).getByRole('button', { name: 'Get more tickets' }).waitFor();
    assert.equal(await page.evaluate(() => [...document.body.children].some(node => node.inert)), false, 'the page works again');
    assert.equal(sent.some(body => body.action === 'release'), false);
    await done();
}

async function direct(browser, options) {
    const { page, sent, shot, done } = await open(browser, { who: 'guest', options, guestPage, tickets: sale() });
    await panel(page).getByRole('button', { name: 'Get tickets' }).click();
    const checkout = page.getByRole('dialog', { name: 'Get tickets' });
    await checkout.getByRole('button', { name: 'Pay direct' }).click();
    assert.doesNotMatch(await checkout.locator('.ticket-sums').innerText(), /fee/i);
    await fill(checkout);
    await shot('direct');
    await checkout.getByRole('button', { name: 'Reserve 1 ticket' }).click();
    await page.getByRole('heading', { name: 'Now pay $50.00' }).waitFor();
    assert.match(await page.getByRole('link', { name: 'Open Venmo' }).getAttribute('href'), /^https:\/\/venmo\.com\/shop\?txn=pay&amount=50\.00&note=ORDER-1%2C%201%20ticket/);
    assert.match(await page.locator('.ticket-code').innerText(), /note[\s\S]*ORDER-1/);
    await shot('reserved');
    await page.keyboard.press('Escape');
    assert.deepEqual([sent[0].method, sent[0].totalCents, sent.length], ['venmo', 5000, 1]);
    await panel(page).getByRole('button', { name: 'How to pay' }).click();
    await page.getByRole('link', { name: 'Open Venmo' }).waitFor();
    await done();
}

/** Several kinds: nothing is chosen for the guest, each has its own limit, and the whole order is one payment. */
async function kinds(browser, options) {
    const page_ = { ...guestPage, tickets: { general: { price: 50, onSale: true }, tvip: { name: 'VIP', note: 'Front row and a drink', price: 120 }, tkid: { name: 'Child', price: 20 } } };
    const types = [{ id: 'general', name: 'General', note: '', price: 50, left: 6 }, { id: 'tvip', name: 'VIP', note: 'Front row and a drink', price: 120, left: 1 }, { id: 'tkid', name: 'Child', note: '', price: 20, left: 0 }];
    const { page, sent, shot, done } = await open(browser, { who: 'visitor', options, guestPage: page_, tickets: sale({ types }) });
    await panel(page).getByRole('button', { name: 'Get tickets' }).waitFor();
    assert.match(await panel(page).innerText(), /General\s+\$50[\s\S]*VIP\s+\$120\s+Front row and a drink[\s\S]*Child\s+Sold out/);
    assert.equal(await page.locator('#presentation-header-total').isVisible(), false);
    assert.equal(await page.locator('#event-ticket-bar span').textContent(), '$20 – $120');
    await shot('kinds-panel');
    // Pressing a kind starts an order with one of it. Sold out isn't pressable.
    assert.equal(await panel(page).getByRole('button', { name: /Child/ }).count(), 0);
    await panel(page).getByRole('button', { name: /VIP/ }).click();
    const started = page.getByRole('dialog', { name: 'Get tickets' });
    await started.locator('.ticket-sums').getByText('1 VIP ticket at $120.00').waitFor();
    assert.equal(await started.locator('[data-kind="general"] output').textContent(), '0');
    assert.ok(await started.locator('[data-kind="general"] [data-step="1"]').evaluate(node => node === document.activeElement), 'VIP has no more, so the next one is ready');
    await shot('kinds-chosen');
    await page.keyboard.press('Escape');
    await started.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement.dataset.chooseTicket), 'tvip', 'back where they were');
    await panel(page).getByRole('button', { name: 'Get tickets' }).click();
    const checkout = page.getByRole('dialog', { name: 'Get tickets' });
    assert.ok(await checkout.getByRole('button', { name: 'Choose your tickets' }).isDisabled());
    assert.equal(await page.evaluate(() => document.activeElement.dataset.step), '1', 'no keyboard over the choices');
    await checkout.getByRole('button', { name: 'One more VIP' }).click();
    assert.ok(await checkout.getByRole('button', { name: 'One more VIP' }).isDisabled(), 'the last one');
    assert.ok(await checkout.getByRole('button', { name: 'One more Child' }).isDisabled(), 'sold out');
    await checkout.getByRole('button', { name: 'One more General' }).click();
    await checkout.getByRole('button', { name: 'One more General' }).click();
    assert.match(await checkout.locator('.ticket-sums').innerText(), /2 General tickets at \$50\.00\s+\$100\.00\s+1 VIP ticket at \$120\.00\s+\$120\.00\s+Card fee\s+\$6\.68\s+Total\s+\$226\.68/);
    await fill(checkout);
    await shot('kinds');
    assert.ok(await checkout.evaluate(node => node.scrollWidth <= node.clientWidth), 'nothing runs off the side');
    await checkout.getByRole('button', { name: 'Pay $226.68' }).click();
    await page.getByRole('heading', { name: 'You’re going!' }).waitFor();
    assert.deepEqual([sent[0].tickets, sent[0].totalCents], [{ general: 2, tvip: 1 }, 22668]);
    await page.getByRole('button', { name: 'Done' }).click();
    await done();
}

async function givesUp(browser, options) {
    const { page, sent, done } = await open(browser, { who: 'visitor', options, guestPage, tickets: sale() });
    await panel(page).getByRole('button', { name: 'Get tickets' }).click();
    const checkout = page.getByRole('dialog', { name: 'Get tickets' });
    await checkout.getByRole('button', { name: 'Pay $51.75' }).waitFor();
    await fill(checkout);
    await page.evaluate(() => { window.declined = 'No.'; });
    await checkout.getByRole('button', { name: 'Pay $51.75' }).click();
    await checkout.getByRole('alert').getByText('No.').waitFor();
    await page.keyboard.press('Escape');
    await checkout.waitFor({ state: 'detached' });
    for (let i = 0; i < 20 && !sent.some(body => body.action === 'release'); i++) await page.waitForTimeout(100);
    assert.equal(sent.at(-1).action, 'release', 'the spots go back');
    await done();
}

/** Back from a bank or payment app, which adds its own details to the address. */
async function comesBack(browser, options) {
    const tickets = body => [200, body ? { order: order({ quantity: 2, totalCents: 10080, type: 'us_bank_account' }, { status: 'processing' }) } : SALE];
    const { page, sent, done } = await open(browser, { who: 'visitor', options, guestPage, tickets, stored: { ticketOrders: { recPlanA: [{ id: 'order-1', key: 'key-1' }] } },
        address: '?session=recPlanA&view=present&ticket_order=order-1&payment_intent=pi_1&payment_intent_client_secret=s&redirect_status=succeeded' });
    await page.getByRole('heading', { name: 'Bank payment on its way' }).waitFor();
    assert.deepEqual(sent, [{ planId: 'recPlanA', action: 'finish', orderId: 'order-1', key: 'key-1' }]);
    assert.doesNotMatch(page.url(), /ticket_order|payment_intent|redirect_status/);
    await page.getByRole('button', { name: 'Done' }).click();
    await done();
}

async function notBuyable(browser, options) {
    const { page, done } = await open(browser, { who: 'visitor', options, guestPage, tickets: sale({ left: 0 }) });
    await panel(page).getByText('Sold out.').waitFor();
    assert.equal(await panel(page).getByRole('button').count(), 0);
    await done();
}

async function host(browser, options) {
    const orders = [
        { id: 'a', name: 'Ann Lee', email: 'ann@example.test', quantity: 2, totalCents: 10000, feeCents: 0, status: 'pending', methodName: 'Venmo', refundedCents: 0, stripeUrl: null },
        { id: 'b', name: 'Bo <i>', email: 'bo@example.test', quantity: 1, totalCents: 5175, feeCents: 175, status: 'paid', methodName: 'Card', refundedCents: 0, stripeUrl: 'https://dashboard.stripe.com/payments/pi_1' }
    ];
    const view = () => ({ ...SALE, host: { orders, sold: orders.filter(o => o.status === 'paid').reduce((n, o) => n + o.quantity, 0), waiting: orders.filter(o => o.status === 'pending').reduce((n, o) => n + o.quantity, 0), collectedCents: 5000 } });
    const tickets = body => {
        if (body?.action === 'refunded') return [409, { error: 'Stripe doesn’t show this refund yet.' }];
        if (body) orders.find(o => o.id === body.orderId).status = body.action;
        return [200, view()];
    };
    const { page, sent, saves, shot, done } = await open(browser, { who: 'host', options, tickets, guestPage: { join: 'ticket', items: {}, tickets: { general: { price: 50 } } } });
    await panel(page).getByText('1 sold, 2 waiting for payment, 6 left. $50 collected.').waitFor();
    await panel(page).getByRole('button', { name: 'Event & tickets' }).click();
    const dialog = page.locator('dialog.guest-dialog');
    await dialog.getByText('Guests can pay with card or bank, Venmo, and Check.').waitFor();
    await dialog.getByRole('switch', { name: 'Sell tickets' }).check();
    await dialog.getByText('Terms for these tickets').click();
    await dialog.getByLabel('Terms', { exact: true }).fill('Bring a coat.');
    await dialog.getByLabel('How to use these terms').selectOption('replace');
    await dialog.getByRole('tab', { name: 'Orders (1 waiting)' }).click();
    const row = dialog.locator('.guest-orders li').filter({ hasText: 'Ann Lee' });
    await row.getByRole('button', { name: 'Mark as paid' }).click();
    assert.equal(sent.length, 0, 'asks first');
    await row.getByRole('button', { name: 'Yes, $100.00 arrived' }).click();
    await dialog.getByText('3 sold, 6 left.').waitFor();
    assert.deepEqual([sent[0].orderId, sent[0].action], ['a', 'paid']);
    const paid = dialog.locator('.guest-orders li').filter({ hasText: 'Bo <i>' });
    await paid.getByRole('button', { name: 'I refunded it in Stripe' }).click();
    await paid.getByRole('button', { name: 'Check with Stripe' }).click();
    await dialog.getByRole('alert').getByText('Stripe doesn’t show this refund yet.').waitFor();
    await dialog.locator('.guest-orders').scrollIntoViewIfNeeded();
    await shot('orders');
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), 'nothing runs off the side');
    await page.keyboard.press('Escape');
    assert.match(await panel(page).innerText(), /\$50 per person, on sale/);
    assert.deepEqual(await page.evaluate(() => window.appState.session.guestPage.tickets.general), { price: 50, onSale: true, terms: 'Bring a coat.', termsMode: 'replace' });
    for (let i = 0; i < 40 && !saves.some(save => (save.data?.fields?.['Items with Variations'] || '').includes('onSale')); i++) await page.waitForTimeout(200);
    assert.ok(saves.some(save => (save.data?.fields?.['Items with Variations'] || '').includes('onSale')), 'saved');
    await done();
}

/** The dashboard card, on its own page. */
async function dashboard(browser) {
    const page = await browser.newPage();
    const sent = [];
    const base = { uses: 'none', sharesSite: false, account: null, webhookUrl: 'https://example.test/api/store-stripe-webhook/recShop', webhookEvents: ['payment_intent.succeeded'] };
    let view = base;
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/card') return route.fulfill({ contentType: 'text/html', body: '<link rel="stylesheet" href="/css/store-stripe.css"><main></main>' });
        if (url.pathname !== '/api/store-stripe') return route.continue();
        const body = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
        if (body) sent.push(body);
        if (body?.action === 'connect' && body.secretKey === 'bad') return route.fulfill({ status: 400, json: { error: 'Stripe didn’t accept that secret key.' } });
        if (body?.action === 'connect') view = { ...base, uses: 'store', account: { publishableKey: 'pk_test_abcd', test: true, webhook: false, readable: true } };
        if (body?.action === 'add-webhook') view = { ...view, account: { ...view.account, webhook: true } };
        if (body?.action === 'disconnect') view = base;
        return route.fulfill({ json: view });
    });
    await page.goto('http://localhost:8889/card');
    await page.evaluate(async () => { localStorage.setItem('jwt', 'fixture'); (await import('/components/storeStripe.js')).mountStoreStripe(document.querySelector('main'), { storeId: 'recShop' }); });
    await page.getByLabel('Publishable key').fill('pk_test_abcd');
    await page.getByLabel('Secret key').fill('bad');
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.getByText('Stripe didn’t accept that secret key.').waitFor();
    assert.equal(await page.getByLabel('Publishable key').inputValue(), 'pk_test_abcd', 'nothing typed is lost');
    await page.getByLabel('Secret key').fill('sk_test_1234');
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.getByText('These are test keys.').waitFor();
    assert.doesNotMatch(await page.content(), /sk_test_1234/);
    await page.getByRole('button', { name: 'Set it up for me' }).click();
    await page.getByText('The webhook is set up.').waitFor();
    if (process.env.GUEST_SHOTS) await page.screenshot({ path: `${process.env.GUEST_SHOTS}/dashboard.png` });
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await page.getByRole('button', { name: 'Yes, stop taking cards for tickets' }).click();
    await page.getByText('Disconnected.').waitFor();
    assert.deepEqual(sent.map(({ action }) => action), ['connect', 'connect', 'add-webhook', 'disconnect']);
    await page.close();
    console.log('dashboard: ok');
}

(async () => {
    const browser = await chromium.launch();
    const computer = { viewport: { width: 1280, height: 850 } };
    const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
    try {
        await card(browser, computer);
        await card(browser, phone);
        await direct(browser, phone);
        await kinds(browser, phone);
        await kinds(browser, computer);
        await givesUp(browser, computer);
        await comesBack(browser, phone);
        await notBuyable(browser, phone);
        await host(browser, computer);
        await host(browser, phone);
        await dashboard(browser);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });

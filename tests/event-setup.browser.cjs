// Run against any static server on :8889. All reads and writes use fixture data.
// Event & tickets: kinds of ticket, the event's own look, and the short header its guests get.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { open } = require('./helpers/event-page.cjs');

const panel = page => page.locator('#presentation-guest-page');

/** Kinds of ticket: added, limited, counted in the budget and removed. */
async function kinds(browser, options) {
    const { page, shot, done } = await open(browser, { who: 'host', options, guestPage: { join: 'ticket', items: {}, tickets: { general: { price: 50 } } } });
    await panel(page).getByRole('button', { name: 'Event & tickets' }).click();
    const dialog = page.locator('dialog.guest-dialog');
    const tickets = () => page.evaluate(() => window.appState.session.guestPage.tickets);
    const type = async (row, label, value) => { await row.getByLabel(label).fill(value); await row.getByLabel(label).press('Tab'); };
    await dialog.getByRole('button', { name: 'Add another ticket type' }).click();
    const rows = dialog.locator('.ticket-types li');
    assert.equal(await rows.count(), 2);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.typeField), 'name');
    assert.equal(await rows.nth(0).getByLabel('Name').inputValue(), 'General');
    await rows.nth(1).getByText('Not for sale until it has a price.').waitFor();
    await type(rows.nth(1), 'Name', 'VIP');
    await type(rows.nth(1), 'Price ($)', '120');
    await type(rows.nth(1), 'How many to sell', '10');
    await type(rows.nth(1), 'What it includes (optional)', 'Front row');
    await shot('kinds-setup');
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), 'nothing runs off the side');
    const vip = Object.keys(await tickets())[1];
    assert.deepEqual(await tickets(), { general: { price: 50 }, [vip]: { name: 'VIP', price: 120, limit: 10, note: 'Front row' } });
    await dialog.getByRole('tab', { name: 'Budget' }).click();
    assert.match(await dialog.locator('.guest-budget').innerText(), /40 tickets at \$50, your lowest price\s+\$2000\.00/);
    await dialog.getByLabel('General tickets you expect to sell').fill('30');
    await dialog.getByLabel('General tickets you expect to sell').press('Tab');
    await dialog.getByLabel('VIP tickets you expect to sell').fill('10');
    await dialog.getByLabel('VIP tickets you expect to sell').press('Tab');
    // 40 guests cost $2,600; 30 at $50 and 10 at $120 bring in $2,700.
    assert.match(await dialog.locator('.guest-budget').innerText(), /30 General at \$50\s+\$1500\.00\s+10 VIP at \$120\s+\$1200\.00\s+Ticket income\s+\$2700\.00\s+Left over\s+\$100\.00/);
    assert.equal(await dialog.getByLabel('Guests you expect').isVisible(), false);
    await shot('kinds-budget');
    await dialog.getByRole('tab', { name: 'Budget' }).press('ArrowLeft');
    assert.equal(await dialog.getByRole('tab', { name: 'Look' }).getAttribute('aria-selected'), 'true');
    await dialog.getByRole('tab', { name: 'Tickets' }).click();
    // The first kind can go too; what applies to all of them stays.
    await dialog.getByLabel('Most tickets, all types together').fill('60');
    await dialog.getByLabel('Most tickets, all types together').press('Tab');
    await rows.nth(0).getByRole('button', { name: 'Remove' }).click();
    await rows.nth(0).getByRole('button', { name: 'Yes, remove it' }).click();
    assert.equal(await rows.count(), 1);
    assert.deepEqual((await tickets()).general, { max: 60, removed: true });
    assert.equal(await dialog.getByLabel('Price per person ($)').inputValue(), '120');
    await page.keyboard.press('Escape');
    assert.match(await panel(page).innerText(), /\$120 per person/);
    await done();
}

/** A look for one event: chosen by the host, shown to guests on the event only. */
async function eventLook(browser, options) {
    const look = page => page.evaluate(() => ({ palette: document.documentElement.dataset.storePalette, font: document.documentElement.dataset.storeFont }));
    const host = await open(browser, { who: 'host', options });
    await panel(host.page).getByRole('button', { name: 'Event & tickets' }).click();
    const dialog = host.page.locator('dialog.guest-dialog');
    await dialog.getByRole('tab', { name: 'Look' }).click();
    await dialog.getByRole('switch', { name: 'Give this event its own look' }).check();
    await dialog.getByRole('button', { name: 'Garden Party' }).click();
    assert.deepEqual(await look(host.page), { palette: 'blossom', font: 'editorial' });
    await host.shot('look');
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), 'nothing runs off the side');
    await dialog.getByLabel('Fonts').selectOption('friendly');
    const style = await host.page.evaluate(() => window.appState.session.guestPage.style);
    assert.match(style, /blossom\.friendly/);
    for (let i = 0; i < 40 && !host.saves.some(save => (save.data?.fields?.['Items with Variations'] || '').includes(style)); i++) await host.page.waitForTimeout(200);
    assert.ok(host.saves.some(save => (save.data?.fields?.['Items with Variations'] || '').includes(style)), 'saved');
    await dialog.getByRole('switch', { name: 'Give this event its own look' }).uncheck();
    assert.deepEqual(await look(host.page), { palette: undefined, font: undefined });
    await host.done();

    const guest = await open(browser, { who: 'visitor', options, guestPage: { join: 'ticket', items: {}, style, tickets: { general: { price: 65 } } } });
    assert.deepEqual(await look(guest.page), { palette: 'blossom', font: 'friendly' });
    await guest.shot('look');
    await guest.page.evaluate(async () => (await import('/components/presentation.js')).hidePresentationView());
    assert.deepEqual(await look(guest.page), { palette: undefined, font: undefined }, 'the catalog keeps the store’s look');
    await guest.done();
}

/** Guests of an event get a short header, whose store name opens the plans list. Hosts keep theirs. */
async function header(browser, who, options) {
    const { page, shot, done } = await open(browser, { who, options });
    await page.evaluate(async () => {
        document.getElementById('main-shop-title').innerHTML = 'Tyler’s Mystery Tours <sup>Shop</sup>';
        const { initializeWorkspace } = await import('/utils/workspace.js');
        const panel = document.getElementById('wtf-plans-panel');
        window.central = [];
        initializeWorkspace({
            openLeft: () => { panel.style.display = 'flex'; panel.classList.add('open'); }, closeLeft: () => panel.classList.remove('open'), openRight() {}, closeRight() {}, closeChat() {}, closeForum() {}, closeDetail() {},
            setCentralView: async presenting => { window.central.push(presenting); }
        });
    });
    const guest = who !== 'host';
    const visible = async selector => page.locator(selector).isVisible();
    await page.waitForFunction(isGuest => document.getElementById('hamburger-menu-btn').getAttribute('aria-label').startsWith(isGuest ? 'Tyler’s Mystery Tours: Open' : 'Open'), guest);
    assert.deepEqual([await visible('#name-filter'), await visible('#hamburger-menu-btn .hamburger-icon'), await visible('#presentation-close-btn'), await visible('#main-shop-title')], [!guest, !guest, !guest, !guest]);
    assert.ok(await visible('#user-profile-button'));
    const height = await page.locator('#main-header').evaluate(node => node.getBoundingClientRect().height);
    if (guest) assert.ok(height <= 60, `one short row, not ${height}px`);
    await shot('header');
    await page.locator('#presentation-modal-overlay').click({ position: { x: 5, y: 200 } });
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => window.central), guest ? [] : [false], 'Escape doesn’t send a guest away');
    if (guest) {
        await page.getByRole('button', { name: 'Tyler’s Mystery Tours: Open plans menu' }).click();
        await page.getByRole('button', { name: 'Browse Tyler’s Mystery Tours' }).waitFor();
        await shot('header-plans');
    }
    await done();
}

/** The dashboard: a payment that looks like a ticket's is confirmed there, not added to a plan as well. */
async function dashboard(browser) {
    const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
    const sent = [];
    const option = { planId: 'recPlanA', orderId: 'order-1', event: 'Garden party', name: 'Ann Lee', tickets: '1 VIP ticket', code: '3F9A1C07', by: 'name' };
    const payment = { id: 'p1', source: 'cashapp', method: 'direct-cashapp', verified: true, payer: 'Ann Lee', amount_cents: 12000, memo: 'see you there', received_on: '2027-01-02', received_at: '2027-01-02T10:00:00Z', status: 'pending', allocations: [],
        suggestion: { likely: false, recorded: null, options: [], ticket: { best: 'order-1', note: null, options: [option] } } };
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/card') return route.fulfill({ contentType: 'text/html', body: '<link rel="stylesheet" href="/css/email-payments.css"><main></main>' });
        if (url.pathname !== '/api/email-payments') return route.continue();
        if (route.request().method() === 'POST') {
            sent.push(route.request().postDataJSON());
            Object.assign(payment, { status: 'matched', suggestion: undefined, allocations: [{ planId: 'recPlanA', name: 'Garden party', amountCents: 12000, ticketOrderId: 'order-1', ticket: '1 VIP ticket for Ann Lee' }] });
            return route.fulfill({ json: { ok: true } });
        }
        return route.fulfill({ json: { configured: true, mailboxes: [], sources: { cashapp: 'Cash App' }, plans: [{ id: 'recPlanA', name: 'Garden party' }], parents: [], payments: [payment] } });
    });
    await page.goto('http://localhost:8889/card');
    await page.evaluate(async () => { localStorage.setItem('jwt', 'fixture'); (await import('/components/emailPayments.js')).mountEmailPayments(document.querySelector('main'), { storeId: 'recShop' }); });
    await page.getByText('Likely a ticket').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Add to plan' }).isVisible(), false);
    if (process.env.GUEST_SHOTS) await page.screenshot({ path: `${process.env.GUEST_SHOTS}/email-ticket.png` });
    await page.getByRole('button', { name: 'Confirm these tickets' }).click();
    await page.getByText('Tickets confirmed. The guest gets an email.').waitFor();
    assert.deepEqual(sent[0].ticket, { planId: 'recPlanA', orderId: 'order-1' });
    await page.getByRole('button', { name: /^Recorded|^Added|^Matched/ }).click();
    await page.getByText('$120.00 on Garden party (1 VIP ticket for Ann Lee)').waitFor();
    await page.close();
    console.log('dashboard: ok');
}

(async () => {
    const browser = await chromium.launch();
    const computer = { viewport: { width: 1280, height: 850 } };
    const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
    try {
        await dashboard(browser);
        await kinds(browser, computer);
        await kinds(browser, phone);
        await eventLook(browser, computer);
        await eventLook(browser, phone);
        for (const options of [computer, phone]) for (const who of ['visitor', 'guest', 'host']) await header(browser, who, options);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });

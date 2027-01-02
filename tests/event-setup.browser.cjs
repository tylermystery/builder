// Run against any static server on :8889. All reads and writes use fixture data.
// Event & tickets: kinds of ticket, the event's own look, and the header its guests get.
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
    // Once it is published, its public page is a step away.
    const listing = { id: 'recListing1111111', fields: { Name: 'Garden party', 'Item Type': 'Event', Status: 'Available', Stores: ['recStore111111111'] } };
    await host.page.route('**/api/airtable-data/**', route => (/\/Sessions\//.test(route.request().url()) ? route.fulfill({ json: { id: 'recPlanA', fields: { LinkedItem: [listing.id] } } })
        : route.request().url().includes(listing.id) ? route.fulfill({ json: { records: [listing] } }) : route.fallback()));
    await panel(host.page).getByRole('button', { name: 'Event & tickets' }).click();
    const dialog = host.page.locator('dialog.guest-dialog');
    await dialog.getByRole('tab', { name: 'Look' }).click();
    await dialog.getByRole('link', { name: 'Edit the public page' }).waitFor();
    assert.match(await dialog.getByRole('link', { name: 'Edit the public page' }).getAttribute('href'), /^\/item\/garden-party-recListing1111111\?.*full=1&edit=page$/);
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

/** Guests of an event get the store, "on WTFun" and one ⋯ menu. Hosts keep their own header. */
async function header(browser, who, options) {
    const { page, shot, done } = await open(browser, { who, options });
    await page.evaluate(async () => {
        document.getElementById('main-shop-title').innerHTML = 'Lawn Games Co <sup>Shop</sup>';
        window.appState.eventDetails.combined.set('goals', 'Games, outside.');
        const { initializeWorkspace } = await import('/utils/workspace.js');
        const panel = document.getElementById('wtf-plans-panel');
        window.central = [];
        window.copied = [];
        navigator.clipboard.writeText = async text => { window.copied.push(text); };
        navigator.share = async data => { window.copied.push(data.url); };
        initializeWorkspace({
            openLeft: () => { panel.style.display = 'flex'; panel.classList.add('open'); }, closeLeft: () => panel.classList.remove('open'), openRight() {}, closeRight() {}, closeChat() {}, closeForum() {}, closeDetail() {},
            setCentralView: async presenting => { window.central.push(presenting); }
        });
    });
    const guest = who !== 'host';
    const visible = async selector => page.locator(selector).isVisible();
    const store = page.locator('#event-store-btn');
    await page.waitForFunction(() => document.querySelector('.event-store-name').textContent === 'Lawn Games Co');
    const hosts = ['#name-filter', '#hamburger-menu-btn', '#presentation-close-btn', '#main-shop-title', '#user-profile-button', '#presentation-plan-menu-btn', '#plan-completion-summary', '#collaborators-add-share-btn', '#presentation-header .itinerary-accordion-icon'];
    assert.deepEqual(await Promise.all(hosts.map(visible)), hosts.map(() => !guest));
    assert.deepEqual([await visible('#event-store-btn'), await visible('#event-menu-btn')], [guest, guest]);
    await shot('header');
    if (!guest) {
        // The details close and open from the button at the end of the title bar.
        const fold = page.getByRole('button', { name: 'Show or hide the details' });
        await fold.click();
        assert.equal(await fold.getAttribute('aria-expanded'), 'false');
        await page.locator('#header-summary').getByText('Jun 5, 2027').waitFor();
        await fold.click();
        assert.equal(await fold.getAttribute('aria-expanded'), 'true');
    }
    // What it is, then who's coming, then tickets: under one another, or with tickets at the side.
    const order = await page.evaluate(() => ['.event-about', '.event-people', '.event-tickets'].map(part => { const { top, left, height } = document.querySelector(part).getBoundingClientRect(); return { top, left, height }; }));
    // Hosts with room for it have the people and tickets at the side.
    if (guest || options.isMobile) assert.ok(order[0].top < order[1].top);
    else assert.ok(order[1].left > order[0].left && Math.abs(order[1].top - order[0].top) < 2 && Math.abs(order[2].left - order[1].left) < 2);
    if (!guest) assert.ok(order[2].top > order[1].top);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off the side');
    await page.locator('#presentation-modal-overlay').click({ position: { x: 5, y: 200 } });
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => window.central), guest ? [] : [false], 'Escape doesn’t send a guest away');
    if (!guest) return done();

    const height = await page.locator('#main-header').evaluate(node => node.getBoundingClientRect().height);
    assert.ok(height <= 60, `one short row, not ${height}px`);
    assert.match(await store.innerText(), /^Lawn Games Co\s+on WTFun$/);
    const more = page.locator('#event-menu-btn');
    const menu = page.locator('#presentation-plan-menu');
    const option = name => menu.getByRole('menuitem', { name });
    await more.click();
    await shot('header-menu');
    for (const name of ['Share', 'Add to Google Calendar', 'Add to Apple or Outlook', /^\W*My /, who === 'guest' ? 'My account' : 'Sign in', 'Browse Lawn Games Co', 'Explore WTFun']) assert.ok(await option(name).first().isVisible(), String(name));
    assert.equal(await option(/Go Live|Invite|New /).count(), 0);
    assert.ok(await option('Share').evaluate(node => { const box = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(box.x + 20, box.y + 10)); }), 'the menu is above the header');
    await page.keyboard.press('Escape');
    assert.ok(await more.evaluate(node => node === document.activeElement));
    await more.click();
    await option('Share').click();
    await page.waitForFunction(() => window.copied.length);
    assert.match(await page.evaluate(() => window.copied[0]), /recPlanA/);
    // Without a start time it is an all-day entry.
    await more.click();
    const [file] = await Promise.all([page.waitForEvent('download'), option('Add to Apple or Outlook').click()]);
    const calendar = require('node:fs').readFileSync(await file.path(), 'utf8');
    assert.match(calendar, /DTSTART;VALUE=DATE:20270605\r\nDTEND;VALUE=DATE:20270606/);
    assert.match(calendar, /SUMMARY:Garden party/);
    await more.click();
    await option(/^\W*My (?!account)/).click();
    await page.locator('#wtf-plans-panel.open').waitFor();
    await shot('header-plans');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('wtf-plans-panel').classList.contains('open'));
    await store.click();
    assert.deepEqual(await page.evaluate(() => window.central), [false], 'the store’s name goes to the store');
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

// Run against any static server on :8889. All reads and writes use fixture data.
// Guests & budget: what a host sets up, what a guest then sees, and that neither guests nor
// a price that is hidden from them reach the event's own checkout.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const SHOTS = process.env.GUEST_SHOTS;

async function open(browser, { who, options, guestPage = null, rsvps = false }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const saves = [];
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/api/plan-write') {
            const body = route.request().postDataJSON();
            saves.push(body);
            return route.fulfill({ json: { id: 'recPlanA', fields: body.data?.fields || {} } });
        }
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { records: [] } });
        if (url.pathname === '/api/task-archives') return route.fulfill({ json: { archived: [], itemLinks: {} } });
        if (url.pathname === '/api/plan-rsvp') return route.fulfill({ json: { open: rsvps, canManage: who === 'host', counts: { yes: 0, maybe: 0, no: 0 }, mine: null, responses: [] } });
        if (url.pathname === '/api/plan-access') return route.fulfill({ json: { role: who === 'host' ? 'owner' : 'guest', canManage: who === 'host', guests: ['recMe'], members: ['recHost', 'recMe'], shared: [] } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ({ role, guestPage }) => {
        document.getElementById('loading-message').hidden = true;
        document.getElementById('boot-skeleton')?.remove();
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        if (role !== 'visitor') localStorage.setItem('jwt', 'fixture');
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        window.appState = state;
        state.ui.isInitializing = false;
        const planRole = await import('/utils/planRole.js');
        Object.assign(state.session, {
            id: 'recPlanA', isOwned: role === 'host', loadedCollaborators: ['recHost'], userProfiles: new Map([['recHost', 'Host']]), reactions: new Map(),
            user: { id: role === 'visitor' ? 'temp' : 'recMe', name: role === 'visitor' ? '' : 'Me', isAuthenticated: role !== 'visitor' },
            completedItems: new Set(), archivedItems: new Set(), goalItems: new Set(), planItemOrder: ['recA', 'recB', 'recC'], relatedGroups: [], guestPage
        });
        state.permissions = { ...state.permissions, currentRole: role === 'host' ? 'Owner' : 'viewer', isLoading: false };
        state.eventDetails.combined.set('eventName', 'Garden party').set('date', '2027-06-05T12:00:00').set('guestCount', '40');
        state.cart.lockedItems = new Map([['recA', { quantity: 20 }], ['recB', { quantity: 1 }], ['recC', { quantity: 1 }]]);
        const names = { recA: ['Giant games', 30, 'Per Guest'], recB: ['Rose garden', 900, 'Flat'], recC: ['Security team', 500, 'Flat'] };
        state.records.all = Object.entries(names).map(([id, [Name, Price, type]]) => ({ id, fields: { Name, Description: 'Fixture.', Price, 'Pricing Type': type, 'Item Type': 'Bookable Item' } }));
        state.tasks.byProject.set('recPlanA', []);
        invalidateRecordsIndex();
        planRole.initPlanRole();
        (await import('/components/collab/planStatusControl.js')).initPlanStatusControl();
        const presentation = await import('/components/presentation.js');
        const sync = await import('/components/planSync.js');
        sync.initializePlanSync();
        presentation.setupPresentationEventListeners();
        await presentation.showPresentationView();
        await planRole.loadPlanRole('recPlanA');
        planRole.showPlanRole();
    }, { role: who, guestPage });
    const name = `${who}-${options.isMobile ? 'phone' : 'computer'}`;
    const shot = async part => { if (SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `${SHOTS}/${name}-${part}.png` }); } };
    return { page, context, saves, shot, done: async () => { assert.deepEqual(errors, []); await context.close(); console.log(`${name}: ok`); } };
}

const panel = page => page.locator('#presentation-guest-page');
const total = page => page.locator('#presentation-header-total');
const checkoutOpen = page => page.locator('#checkout-modal-overlay.active').count();

async function host(browser, options) {
    const { page, saves, shot, done } = await open(browser, { who: 'host', options });
    assert.match(await panel(page).innerText(), /Guests\s+What they pay and see/);
    assert.equal(await total(page).innerText(), '$2000.00', 'the host still sees the whole total');
    await panel(page).getByRole('button', { name: 'Guests & budget' }).click();
    const dialog = page.locator('dialog.guest-dialog');
    await dialog.waitFor();
    assert.equal(await dialog.getByLabel('Price per person ($)').isVisible(), false, 'no ticket fields for a free RSVP');
    assert.match(await dialog.locator('.guest-budget').innerText(), /Total for 40 guests\s+\$2600\.00/);
    await dialog.getByText('Paid ticket').click();
    // 40 guests: $1,400 that stays the same and $30 each.
    await dialog.getByRole('button', { name: 'Use $65' }).click();
    assert.equal(await dialog.getByLabel('Price per person ($)').inputValue(), '65');
    assert.match(await dialog.locator('.guest-budget').innerText(), /Left over\s+\$0\.00[\s\S]*Tickets to break even\s+40/);
    await dialog.getByLabel('Price per person ($)').fill('50');
    await dialog.getByLabel('Price per person ($)').press('Tab');
    assert.match(await dialog.locator('.guest-budget').innerText(), /Short by\s+\$600\.00[\s\S]*break even\s+70/);
    await dialog.getByLabel('Most tickets to sell').fill('60');
    await dialog.getByLabel('Most tickets to sell').press('Tab');
    assert.match(await dialog.locator('.guest-budget').innerText(), /You need 70 tickets to break even, but only 60 can be sold/);
    await dialog.getByLabel('Rose garden').selectOption('location');
    await dialog.getByLabel('Security team').selectOption('behind');
    await shot('dialog-top');
    await page.evaluate(() => { const d = document.querySelector('.guest-dialog'); d.scrollTop = d.scrollHeight; });
    await shot('dialog-budget');
    assert.ok(await page.evaluate(() => { const d = document.querySelector('.guest-dialog'); return d.scrollWidth <= d.clientWidth; }), 'nothing runs off the side');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.match(await panel(page).innerText(), /\$50 per person[\s\S]*you now need \$65 a ticket to break even/);
    assert.equal(await page.locator('.compact-card').count(), 3, 'the host still has every item');
    await shot('panel');
    const settings = await page.evaluate(() => window.appState.session.guestPage);
    assert.deepEqual(settings, { join: 'ticket', items: { recB: 'location', recC: 'behind' }, tickets: { general: { price: 50, max: 60 } } });
    // The plan is saved with them.
    for (let i = 0; i < 40 && !saves.some(save => JSON.parse(save.data?.fields?.['Items with Variations'] || '{}').guestPage?.items?.recC); i++) await page.waitForTimeout(200);
    assert.ok(saves.some(save => JSON.parse(save.data.fields['Items with Variations']).guestPage?.items?.recC === 'behind'), 'saved');
    // The same choice is in the item's status menu.
    await page.locator('.plan-status[data-plan-status-id="recA"][data-place="tile"]').click();
    await page.getByRole('menuitemradio', { name: 'Behind the scenes' }).click();
    await page.waitForFunction(() => window.appState.session.guestPage.items.recA === 'behind');
    await total(page).click();
    await page.locator('#checkout-modal-overlay.active').waitFor();
    await done();
}

async function ticketGuest(browser, who, options) {
    const guestPage = { join: 'ticket', showItemPrices: false, items: { recB: 'location' }, tickets: { general: { price: 65 } } };
    const { page, shot, done } = await open(browser, { who, options, guestPage, rsvps: true });
    await page.waitForFunction(() => document.body.classList.contains('guest-prices-hidden'));
    const text = await panel(page).innerText();
    assert.match(text, /\$65 per person[\s\S]*Your ticket includes: Giant games, Security team[\s\S]*Where: Rose garden[\s\S]*aren’t on sale here yet/);
    assert.equal(await panel(page).getByRole('button').count(), 0, 'no settings for guests');
    assert.equal(await total(page).innerText(), '$65 per person');
    assert.equal(await page.locator('.compact-card-price:visible').count(), 0);
    await shot('ticket');
    await total(page).click();
    await page.waitForTimeout(300);
    assert.equal(await checkoutOpen(page), 0);
    await page.evaluate(async () => (await import('/components/modal.js')).showCheckoutModal({}));
    assert.equal(await checkoutOpen(page), 0, 'nor from anywhere else');
    await page.evaluate(async () => { const m = await import('/components/modal.js'); await m.showDetailModal(window.appState.records.all[0]); });
    await page.locator('#detail-modal-overlay.active').waitFor();
    assert.equal(await page.locator('#modal-footer-price').isVisible(), false);
    assert.doesNotMatch(await page.locator('#detail-modal-overlay').innerText(), /\$\d/);
    await shot('item');
    await done();
}

async function freeGuest(browser, who, options, { rsvps, opens }) {
    const { page, done } = await open(browser, { who, options, rsvps });
    assert.equal(await panel(page).isVisible(), false, 'nothing new on a plan without guest settings');
    assert.equal(await total(page).innerText(), '$2000.00');
    assert.ok(await page.locator('.compact-card-price:visible').count() > 0);
    await total(page).click();
    if (opens) await page.locator('#checkout-modal-overlay.active').waitFor();
    else {
        await page.getByText('The host takes care of this balance.').waitFor();
        assert.equal(await checkoutOpen(page), 0);
    }
    await done();
}

(async () => {
    const browser = await chromium.launch();
    const computer = { viewport: { width: 1280, height: 850 } };
    const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
    try {
        await host(browser, computer);
        await host(browser, phone);
        await ticketGuest(browser, 'guest', computer);
        await ticketGuest(browser, 'visitor', phone);
        await freeGuest(browser, 'guest', computer, { rsvps: true, opens: false });
        await freeGuest(browser, 'visitor', computer, { rsvps: true, opens: false });
        await freeGuest(browser, 'visitor', phone, { rsvps: false, opens: true });
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });

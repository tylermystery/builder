// Run against any static server on :8889. All reads and writes use fixture data.
// Event & tickets: what a host sets up, what a guest then sees, and that neither guests nor
// a price that is hidden from them reach the event's own checkout.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { open } = require('./helpers/event-page.cjs');

const panel = page => page.locator('#presentation-guest-page');
const total = page => page.locator('#presentation-header-total');
const checkoutOpen = page => page.locator('#checkout-modal-overlay.active').count();

async function host(browser, options) {
    const { page, saves, setting, shot, done } = await open(browser, { who: 'host', options });
    assert.match(await panel(page).innerText(), /Guests\s+RSVPs are off/);
    assert.equal(await total(page).innerText(), '$2000.00', 'the host still sees the whole total');
    await panel(page).getByRole('button', { name: 'Event & tickets' }).click();
    const dialog = page.locator('dialog.guest-dialog');
    await dialog.waitFor();
    assert.equal(await dialog.getByLabel('Price per person ($)').isVisible(), false, 'no ticket fields for a free RSVP');
    assert.equal(await dialog.getByRole('tab', { name: 'Tickets' }).count(), 0);
    const part = name => dialog.getByRole('tab', { name, exact: true }).click();
    await part('Budget');
    assert.match(await dialog.locator('.guest-budget').innerText(), /Total for 40 guests\s+\$2600\.00/);
    await part('Guests');
    // RSVPs are turned on here, and nowhere else.
    assert.equal(await page.locator('#presentation-rsvp-section').isVisible(), false);
    await dialog.getByRole('switch', { name: 'Collect RSVPs' }).check();
    await page.waitForFunction(() => document.getElementById('presentation-rsvp-section').style.display === 'block');
    assert.equal(setting.open, true);
    assert.match(await panel(page).innerText(), /RSVPs are on/);
    assert.equal(await dialog.getByRole('switch', { name: 'Sell tickets' }).isVisible(), false);
    await dialog.getByText('Paid ticket').click();
    await part('Tickets');
    assert.ok(await dialog.getByRole('switch', { name: 'Sell tickets' }).isDisabled(), 'not without a price');
    // 40 guests: $1,400 that stays the same and $30 each.
    await dialog.getByRole('button', { name: 'Use $65' }).click();
    assert.equal(await dialog.getByLabel('Price per person ($)').inputValue(), '65');
    await part('Budget');
    assert.match(await dialog.locator('.guest-budget').innerText(), /Left over\s+\$0\.00[\s\S]*Tickets to break even\s+40/);
    await part('Tickets');
    await dialog.getByLabel('Price per person ($)').fill('50');
    await dialog.getByLabel('Price per person ($)').press('Tab');
    await part('Budget');
    assert.match(await dialog.locator('.guest-budget').innerText(), /Short by\s+\$600\.00[\s\S]*break even\s+70/);
    await part('Tickets');
    await dialog.getByLabel('Most tickets to sell').fill('60');
    await dialog.getByLabel('Most tickets to sell').press('Tab');
    await shot('dialog-tickets');
    await part('Budget');
    assert.match(await dialog.locator('.guest-budget').innerText(), /You need 70 tickets to break even, but only 60 can be sold/);
    await shot('dialog-budget');
    await part('Guests');
    await dialog.getByLabel('Rose garden').selectOption('location');
    await dialog.getByLabel('Security team').selectOption('behind');
    await shot('dialog-guests');
    assert.ok(await page.evaluate(() => { const d = document.querySelector('.guest-dialog'); return d.scrollWidth <= d.clientWidth; }), 'nothing runs off the side');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.match(await panel(page).innerText(), /\$50 per person[\s\S]*you now need \$65 a ticket to break even/);
    assert.equal(await page.locator('.compact-card').count(), 3, 'the host still has every item');
    assert.match(await page.locator('.plan-status[data-plan-status-id="recB"][data-place="tile"]').innerText(), /Confirmed/i);
    assert.ok(await page.locator('#presentation-collab-board-toggle').isVisible());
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
    assert.match(text, /\$65 per person\s+Tickets aren’t on sale right now/);
    assert.doesNotMatch(text, /Giant games|Rose garden/);
    // Each item says what it is to a guest, on its tile and when opened.
    const tile = id => page.locator(`.plan-status[data-plan-status-id="${id}"][data-place="tile"]`);
    assert.match(await tile('recA').innerText(), /Included/i);
    assert.match(await tile('recB').innerText(), /Location/i);
    assert.equal(await page.locator('#presentation-collab-board-toggle').isVisible(), false);
    assert.equal(await page.locator('[data-completion-item-id]:visible').count(), 0, 'not “Open” as well');
    await tile('recB').scrollIntoViewIfNeeded();
    await shot('items');
    assert.equal(await panel(page).getByRole('button').count(), 0, 'no settings for guests');
    assert.equal(await total(page).isVisible(), false, 'the price is with the tickets, and the event’s total isn’t shown');
    assert.equal(await page.locator('.compact-card-price:visible').count(), 0);
    await shot('ticket');
    assert.equal(await page.locator('#event-ticket-bar').isVisible(), false, 'nothing to buy, no bar');
    await page.evaluate(async () => (await import('/components/modal.js')).showCheckoutModal({}));
    assert.equal(await checkoutOpen(page), 0, 'nor from anywhere else');
    await page.evaluate(async () => { const m = await import('/components/modal.js'); await m.showDetailModal(window.appState.records.all[0]); });
    await page.locator('#detail-modal-overlay.active').waitFor();
    assert.equal(await page.locator('#modal-footer-price').isVisible(), false);
    assert.doesNotMatch(await page.locator('#detail-modal-overlay').innerText(), /\$\d/);
    assert.match(await page.locator('#detail-modal-overlay').innerText(), /Included/i);
    await shot('item');
    await done();
}

async function freeGuest(browser, who, options, { rsvps, opens }) {
    const { page, done } = await open(browser, { who, options, rsvps });
    assert.equal(await panel(page).isVisible(), false, 'nothing new on a plan without guest settings');
    await page.waitForFunction(() => import('/utils/planRsvps.js').then(({ rsvpsOpen }) => rsvpsOpen() !== null));
    assert.equal(await total(page).innerText(), opens ? '$2000.00' : '', 'only someone who may be paying for it sees the total');
    assert.ok(await page.locator('.compact-card-price:visible').count() > 0);
    assert.match(await page.locator('.plan-status[data-place="tile"]').first().innerText(), /Confirmed/i);
    if (opens) {
        await total(page).click();
        await page.locator('#checkout-modal-overlay.active').waitFor();
    } else {
        // A host can show it. It still isn't theirs to pay.
        await page.evaluate(() => { window.appState.session.guestPage = { join: 'rsvp', items: {}, showTotal: true }; window.dispatchEvent(new CustomEvent('plan-remote-applied', { detail: {} })); });
        await page.waitForFunction(() => document.getElementById('presentation-header-total').textContent === '$2000.00');
        await total(page).click();
        await page.getByText('The host takes care of this balance.').waitFor();
        assert.equal(await checkoutOpen(page), 0);
    }
    await done();
}

/** A guest of a plan with nothing on it isn't shown the store's idea board, even when that is known only later. */
async function emptyPlan(browser, options) {
    const { page, done } = await open(browser, { who: 'guest', options });
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        const access = state.planAccess;
        state.planAccess = null;
        state.cart.lockedItems = new Map();
        await (await import('/components/presentation/itemRendering.js')).renderAllItems();
        window.sawBoard = !!document.querySelector('.collab-board');
        state.planAccess = access;
        window.dispatchEvent(new CustomEvent('plan-access-changed', { detail: { planId: 'recPlanA', role: 'guest', before: null } }));
    });
    await page.getByText('Nothing to show here yet.').waitFor();
    assert.equal(await page.evaluate(() => window.sawBoard), true);
    assert.equal(await page.locator('.collab-board').count(), 0);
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
        await emptyPlan(browser, computer);
        await freeGuest(browser, 'guest', computer, { rsvps: true, opens: false });
        await freeGuest(browser, 'visitor', computer, { rsvps: true, opens: false });
        await freeGuest(browser, 'visitor', phone, { rsvps: false, opens: true });
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });

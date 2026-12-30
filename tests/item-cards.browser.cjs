// The cards of a plan's items: whole names and times, in the order things happen, without the hosts' marks for guests.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const { open } = require('./helpers/event-page.cjs');

const NAMES = { recA: 'Bushcraft & Survivalist Immersion Dinner', recB: 'Wilderness Survival Skills Workshop', 'manual-add-1': 'Campfire' };

async function run(browser, who, options) {
    const guestPage = { join: 'rsvp', items: {}, tickets: {} };
    const { page, shot, done } = await open(browser, { who, options, guestPage });
    await page.evaluate(async names => {
        const { invalidateRecordsIndex } = await import('/state.js');
        const state = window.appState;
        state.records.all = Object.entries(names).map(([id, Name]) => ({ id, isManual: id.startsWith('manual'), fields: { Name, Description: 'Fixture.', Price: 30, 'Item Type': 'Bookable Item', ...(id.startsWith('manual') && { 'Duration (hours)': 1.5 }) } }));
        invalidateRecordsIndex();
        state.session.planItemOrder = [];
        state.cart.lockedItems = new Map([['manual-add-1', { quantity: 1 }], ['recA', { quantity: 1, itemStartTime: '5:00 PM', itemEndTime: '7:30 PM' }], ['recB', { quantity: 1, itemStartTime: '3:00 PM', itemEndTime: '5:00 PM' }]]);
        state.eventDetails.combined.set('_taskStatuses', { 'item:recA': 'needs-attention' });
        await (await import('/components/presentation.js')).showPresentationView();
        await (await import('/components/presentation/itemRendering.js')).renderAllItems();
    }, NAMES);
    const cards = page.locator('#itinerary-items-list .compact-card, .board-view .compact-card');
    const names = () => page.locator('.compact-card-name').allInnerTexts();
    assert.deepEqual(await names(), [NAMES.recB, NAMES.recA, NAMES['manual-add-1']], 'in the order they happen');
    assert.deepEqual((await page.locator('.compact-card-when').allInnerTexts()).map(text => text.replace(/^\W+/, '')), ['3 – 5 PM', '5 – 7:30 PM', '1 hr 30 min']);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.compact-card-name, .compact-card-when')].every(node => node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1)), 'nothing is cut off');
    assert.doesNotMatch((await cards.allInnerTexts()).join(' '), /✏️/);
    assert.equal(await page.locator('.compact-badge-task, .compact-card-status').count() > 0, who === 'host', 'the hosts’ task is theirs');
    assert.equal(await page.locator('.compact-card [data-completion-item-id]:visible').count() > 0, who === 'host');
    await cards.first().scrollIntoViewIfNeeded();
    await shot('cards');
    // An order made by hand is kept.
    await page.evaluate(async () => {
        window.appState.session.planItemOrder = ['recA', 'manual-add-1', 'recB'];
        await (await import('/components/presentation/itemRendering.js')).renderAllItems();
    });
    assert.deepEqual(await names(), [NAMES.recA, NAMES['manual-add-1'], NAMES.recB]);
    await page.locator('.compact-card-name').first().click();
    await page.locator('#detail-modal-overlay.active').waitFor();
    await page.waitForTimeout(500);
    const seen = selector => page.locator(`#detail-modal-overlay ${selector}`).isVisible();
    const guest = who === 'guest';
    const when = await page.locator('#modal-item-time-container .modal-row-value').innerText();
    assert.equal(when, guest ? '5 – 7:30 PM' : '5:00 PM');
    assert.deepEqual([await seen('#modal-quantity-selector'), await seen('#modal-notes-container'), await seen('.in-plan-title')], [!guest, !guest, !guest], 'guests get no planning controls');
    assert.equal(await page.locator('#modal-time-toggle').isDisabled(), guest);
    await shot('opened');
    await done();
}

(async () => {
    const browser = await chromium.launch();
    try {
        for (const options of [{ viewport: { width: 1280, height: 850 } }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) for (const who of ['guest', 'host']) await run(browser, who, options);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

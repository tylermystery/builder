// Run against Netlify dev (or any static server) on :8889. All reads and writes use fixture data.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.PANEL_SHOTS;

async function run(browser, { name, options, labels, word, words }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { records: [] } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async (cartLabels) => {
        document.getElementById('loading-message').hidden = true;
        document.getElementById('boot-skeleton')?.remove();
        document.documentElement.classList.remove('app-booting');
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        const ui = await import('/ui.js');
        const { initializeEventListeners } = await import('/events.js');
        state.stores.all = [{ id: 'recShop', fields: { Name: 'Fixture shop', CartLabels: cartLabels && JSON.stringify(cartLabels),
            'Store Details json': JSON.stringify({ catalog: { pillars: ['Fishing'] } }), Pillars: ['Fishing'] } }];
        state.ui.activeShopId = 'recShop';
        const item = (id, Name, extra = {}) => ({ id, fields: { Name, Description: 'Fixture.', Price: 30, Categories: ['Fishing'], 'Item Type': 'Bookable Item' }, ...extra });
        state.records.all = [item('recA', 'Guided fly fishing adventure'), item('manual-add-1', 'Fly tying workshops', { isManual: true }),
            item('recI1', 'Local accommodation add-on'), ...[2, 3, 4, 5, 6].map(n => item(`recI${n}`, `Idea ${n}`))];
        invalidateRecordsIndex();
        state.cart.lockedItems = new Map([['recA', { quantity: 1 }], ['manual-add-1', { quantity: 1 }]]);
        state.cart.items = new Map([['recI1', { quantity: 1 }]]);
        Object.assign(state.session, { id: 'recPlanA', isOwned: true, loadedCollaborators: ['me'], user: { ...state.session.user, id: 'me', name: 'Me', isAuthenticated: true } });
        initializeEventListeners(new Map(), null, { enabledFilters: [], cartLabels: cartLabels || {} });
        ui.applyCartLabels(cartLabels || {});
        ui.updateHeader();
        ui.updateSidebarHeader();
        await ui.updateEventPlanSection();
        await ui.updateIdeasCarousel();
        ui.updateTotalCost();
        state.ui.isInitializing = false;
    }, labels);

    const mobile = options.viewport.width < 1000;
    if (mobile) {
        assert.equal(await page.locator('#mobile-view-plan-btn').innerText(), `View ${word}`);
        await page.locator('#mobile-view-plan-btn').click();
        assert.equal(await page.locator('#mobile-view-plan-btn').innerText(), `Close ${word}`);
        await page.waitForTimeout(400);
    }
    const nameInput = page.locator('#header-event-name');
    assert.equal(await nameInput.getAttribute('placeholder'), `Enter ${word} Name`);
    assert.equal(await nameInput.inputValue(), '', 'the hint is never stored as a name');
    assert.equal(await page.locator('label[for="event-date-picker"]').innerText().then(t => t.toLowerCase()), 'date');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-top.png` });

    const panel = page.locator('#event-plan-panel');
    const text = await panel.innerText();
    assert.doesNotMatch(text, /\bevents?\b/i);
    assert.doesNotMatch(text, /dig info|unsave|beta/i);
    if (word !== 'Plan') assert.doesNotMatch(text, /\bplans?\b/i);
    assert.match(text, new RegExp(`${word} Health: ✅ Well-Rounded!`));
    assert.match(text, /Move to Ideas/);

    // Name stays inside its card and clear of the buttons; arrows only when needed.
    const idea = await page.locator('.favorite-item').first().evaluate(card => {
        const box = el => card.querySelector(el).getBoundingClientRect();
        return { gap: box('.favorite-item-overlay').top - box('.card-actions').bottom, inside: box('.favorite-item-overlay').right <= card.getBoundingClientRect().right + 1 };
    });
    assert.ok(idea.gap >= 0 && idea.inside, JSON.stringify(idea));
    assert.equal(await page.locator('.carousel-nav.right').isVisible(), false);
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        for (const n of [2, 3, 4, 5, 6]) state.cart.items.set(`recI${n}`, { quantity: 1 });
        await (await import('/ui.js')).updateIdeasCarousel();
    });
    await page.locator('.carousel-nav.right').click();
    await page.waitForFunction(() => document.getElementById('favorites-carousel').scrollLeft > 0);

    // The subtotal only shows when it differs from the total due.
    assert.equal(await page.locator('.subtotal-row').isVisible(), false);
    await page.evaluate(async () => {
        (await import('/state.js')).state.session.user.amountReceived = 10;
        (await import('/ui.js')).updateTotalCost();
    });
    assert.match(await page.locator('.subtotal-row').innerText(), /Subtotal\s+\$60\.00/);

    // Messages clear the bottom bar, and an earlier one does not cut a later one short.
    await page.evaluate(async () => {
        const ui = await import('/ui.js');
        ui.showToast('First', 300, 'info');
        ui.showToast('"Local accommodation add-on" moved to Ideas', 1500, 'info');
    });
    await page.waitForTimeout(700);
    const toast = page.locator('#toast-notification');
    assert.ok(await toast.isVisible());
    if (mobile) {
        const [t, bar] = [await toast.boundingBox(), await page.locator('#mobile-summary-bar').boundingBox()];
        assert.ok(t.y + t.height <= bar.y, 'message sits above the bar');
    }
    if (SHOTS) { await page.locator('#cart-footer').scrollIntoViewIfNeeded(); await page.screenshot({ path: `${SHOTS}/${name}-bottom.png` }); }
    await toast.waitFor({ state: 'hidden' });

    // The menu and its pop-ups use the same word.
    await page.evaluate(async () => { document.getElementById('share-menu-btn').scrollIntoView({ block: 'center' }); });
    await page.locator('#share-menu-btn').click();
    const menu = await page.locator('#share-menu-dropdown').innerText();
    assert.match(menu, new RegExp(`Duplicate ${word}[\\s\\S]*Archive ${word}`));
    await page.locator('#share-menu-dropdown .plan-menu-more > summary').click();
    assert.match(await page.locator('#share-menu-dropdown').innerText(), new RegExp(`New ${word}`));
    assert.match(menu, new RegExp(`Archive ${word}`));
    if (word !== 'Plan') assert.doesNotMatch(menu, /\bplans?\b/i);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-menu.png` });
    await page.locator('#plan-archive-btn').click();
    const dialog = page.locator('.confirm-dialog-overlay');
    assert.match(await dialog.innerText(), new RegExp(`Archive ${word}\\?`));
    if (word !== 'Plan') assert.doesNotMatch(await dialog.innerText(), /\bplans?\b/i);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    const phone = { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
    try {
        const results = await Promise.allSettled([
            run(browser, { name: 'phone-trip', options: phone, word: 'Trip', words: 'Trips',
                labels: { planTitle: 'Trip', cartNamePlaceholder: 'Reason for trips', notesLabel: 'any special requests?' } }),
            run(browser, { name: 'phone-default', options: phone, word: 'Plan', words: 'Plans', labels: null }),
            run(browser, { name: 'desktop-cart', options: { viewport: { width: 1360, height: 900 } }, word: 'Cart', words: 'Carts', labels: { planTitle: 'Cart' } })
        ]);
        const failed = results.filter(r => r.status === 'rejected');
        failed.forEach(r => console.error(r.reason));
        process.exitCode = failed.length ? 1 : 0;
    } finally { await browser.close(); }
})();

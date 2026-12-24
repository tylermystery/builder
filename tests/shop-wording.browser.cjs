// Tiles, the detail modal and the checkout windows use the shop's "Plan button text".
// Run against Netlify dev (or any static server) on :8889. All reads and writes use fixture data.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.WORDING_SHOTS;

async function run(browser, { name, options, labels, word }) {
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
        if (url.pathname === '/api/plan-packages') return route.fulfill({ json: { available: true, name: 'Weekend bundle', discount: 0,
            includedItems: [{ id: 'one', itemId: 'recB', quantity: 1, fields: {} }], addOnItems: [], packages: [], choices: [] } });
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
        localStorage.setItem('jwt', 'fixture');
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        const ui = await import('/ui.js');
        state.stores.all = [{ id: 'recShop', fields: { Name: 'Fixture shop', CartLabels: cartLabels && JSON.stringify(cartLabels) } }];
        state.ui.activeShopId = 'recShop';
        const item = (id, Name, type = 'Bookable Item') => ({ id, fields: { Name, Description: 'Fixture.', Price: 30, Status: 'Available', Stores: ['recShop'], 'Item Type': type } });
        state.records.all = [item('recA', 'Sunset paddle'), item('recB', 'Picnic'), item('recI', 'Fire dancers'), item('recP', 'Weekend bundle', 'Package')];
        invalidateRecordsIndex();
        state.cart.lockedItems = new Map([['recA', { quantity: 1 }]]);
        state.cart.items = new Map([['recI', { quantity: 1 }]]);
        state.eventDetails.combined.set('eventName', 'Birthday');
        Object.assign(state.session, { id: 'recSessionA', isOwned: true, user: { ...state.session.user, id: 'me', name: 'Me', isAuthenticated: true,
            amountReceived: 10, paymentHistory: [{ amount: 10, date: '2026-12-01T00:00:00Z', type: 'Deposit' }] } });
        ui.applyCartLabels(cartLabels || {});
        (await import('/components/collab/collabControl.js')).initCollabControl();
        const { createInteractiveCard } = await import('/components/card.js');
        const holder = document.getElementById('catalog-container');
        for (const record of state.records.all) holder.append(await createInteractiveCard(record, state.records.all, new Map()));
        state.ui.isInitializing = false;
    }, labels);

    // Everything a person can read, hover or hear in the area.
    const wording = (selector) => page.locator(selector).evaluateAll(roots => roots.flatMap(root => {
        const shown = el => el.checkVisibility?.() ?? true;
        return [root.innerText.trim() || root.textContent, ...[root, ...root.querySelectorAll('*')].filter(shown).flatMap(el =>
            ['title', 'aria-label', 'data-tooltip', 'data-tippy-content', 'placeholder'].map(a => el.getAttribute(a)).filter(Boolean))];
    }));
    const clean = async (area, selector) => {
        const lines = await wording(selector);
        assert.ok(lines.join('').trim(), `${area} is showing`);
        if (word !== 'Plan') assert.deepEqual(lines.flatMap(l => l.split('\n')).filter(l => /\bplans?\b/i.test(l)), [], `${area} never says “plan”`);
        return lines.join('\n');
    };
    const shot = async (label) => { if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${SHOTS}/${name}-${label}.png` }); } };
    const escaped = word.replace(/[^a-z]/gi, '\\$&');

    const tiles = await clean('Tiles', '.event-card, .package-card');
    assert.match(tiles, new RegExp(`Add to ${escaped}`));
    assert.match(tiles, new RegExp(`Update ${escaped}`));
    await shot('tiles');

    const open = (id) => page.evaluate(async (recordId) => {
        const { getRecordById } = await import('/state.js');
        await (await import('/components/modal.js')).showDetailModal(getRecordById(recordId));
    }, id);
    await open('recB');
    assert.equal((await page.locator('#modal-add-to-plan-btn').innerText()).trim(), `Add to ${word}`);
    await clean('Detail (new item)', '#detail-modal-overlay');
    await shot('detail-new');
    await open('recA');
    await page.locator('#modal-in-plan-summary').waitFor();
    await page.locator('.in-plan-instance-menu summary').click();
    const detail = await clean('Detail (added item)', '#detail-modal-overlay');
    assert.match(detail, new RegExp(`In your ${escaped}`, 'i'));
    assert.match(detail, new RegExp(`Remove from ${escaped}`));
    await shot('detail-added');
    await page.keyboard.press('Escape');
    await page.locator('#modal-in-plan-summary button.plan-status').click();
    await page.locator('.plan-status-option', { hasText: 'Move to another' }).waitFor();
    assert.match(await clean('Status menu', '.plan-status-menu'), new RegExp(`Move to another ${escaped}`, 'i'));
    await page.locator('.plan-status-option', { hasText: 'Move to another' }).click();
    await page.locator('#move-item-dialog').waitFor();
    await clean('Move dialog', '#move-item-dialog');
    await page.locator('#move-item-dialog [data-close]').click();
    await page.evaluate(() => document.getElementById('modal-close-btn').click());

    await page.evaluate(async () => {
        await (await import('/components/modal.js')).showCheckoutModal({ paymentOptions: 'DepositOnly', terms: 'Terms.', enabledFilters: [], cartLabels: {} }).catch(() => {});
    });
    const checkout = await clean('Checkout', '#checkout-modal-overlay');
    assert.match(checkout, new RegExp(`${escaped} Ideas`));
    assert.match(checkout, new RegExp(`Save ${escaped}`, 'i'));
    await shot('checkout');
    const popup = page.waitForEvent('popup');
    await page.evaluate(async () => {
        (await import('/state.js')).state.eventDetails.combined.delete('eventName');
        (await import('/components/receipt.js')).showReceiptModal(0);
    });
    const receiptPage = await popup;
    await receiptPage.locator('.receipt-items').waitFor();
    const receipt = await receiptPage.locator('body').innerText();
    assert.match(receipt, new RegExp(`${escaped} Items`));
    assert.match(receipt, new RegExp(`Untitled ${escaped}`));
    if (word !== 'Plan') assert.doesNotMatch(receipt, /\bplans?\b/i);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    const phone = { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true };
    const desktop = { viewport: { width: 1360, height: 900 } };
    try {
        const results = await Promise.allSettled([
            run(browser, { name: 'phone-trip', options: phone, word: 'Trip', labels: { planTitle: 'Trip' } }),
            run(browser, { name: 'desktop-cart', options: desktop, word: 'Cart', labels: { planTitle: 'Cart' } }),
            run(browser, { name: 'desktop-default', options: desktop, word: 'Plan', labels: null })
        ]);
        const failed = results.filter(r => r.status === 'rejected');
        failed.forEach(r => console.error(r.reason));
        process.exitCode = failed.length ? 1 : 0;
    } finally { await browser.close(); }
})();

// Run against Netlify dev (or any static server) on :8889. All reads and writes use fixture data.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.STATUS_SHOTS;

async function run(browser, { name, options }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const shot = async (label) => { if (SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `${SHOTS}/${name}-${label}.png` }); } };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const dialogs = [];
    let accept = true;
    page.on('dialog', d => { dialogs.push(d.message()); return accept ? d.accept() : d.dismiss(); });
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        const isData = url.pathname.startsWith('/api/airtable-data/');
        if (url.hostname === 'localhost' && !isData) {
            if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
            if (url.pathname === '/api/task-archives') return route.fulfill({ json: { archived: [], itemLinks: {} } });
            if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
            return route.continue();
        }
        if (isData) return route.fulfill({ json: { records: [] } });
        return route.abort();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async () => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        localStorage.setItem('jwt', 'fixture');
        await import('/chat.js'); // the app's own load order
        const { state, invalidateRecordsIndex } = await import('/state.js');
        Object.assign(state.session, {
            id: 'recPlanA', isOwned: true, user: { id: 'me', name: 'Me', isAuthenticated: true }, userProfiles: new Map(), reactions: new Map(),
            completedItems: new Set(), archivedItems: new Set(), goalItems: new Set(['recIdea']),
            planItemOrder: ['recB', 'recA', 'recIdea', 'plan-instance-1'], relatedGroups: [{ id: 'group-1', name: 'Dinner options', items: ['recG1', 'recG2'] }]
        });
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        state.cart.lockedItems = new Map([['recA', { quantity: 2 }], ['recB', { quantity: 1 }], ['plan-instance-1', { quantity: 1 }], ['recG1', { quantity: 1 }], ['recG2', { quantity: 1 }]]);
        state.cart.items = new Map([['recIdea', { quantity: 1 }]]);
        const item = (id, Name, extra = {}) => ({ id, fields: { Name, Description: 'Fixture.', Price: 40, 'Item Type': 'Bookable Item' }, ...extra });
        state.records.all = [item('recA', 'Sunset kayak tour with a very long descriptive name'), item('recB', 'Picnic'), item('recIdea', 'Fire dancers'),
            item('plan-instance-1', 'Picnic', { planSourceId: 'recB' }), item('recG1', 'Tacos'), item('recG2', 'Pizza'), item('recCatalog', 'Not in the plan')];
        invalidateRecordsIndex();
        (await import('/components/collab/collabControl.js')).initCollabControl();
        document.getElementById('right-sidebar')?.classList.remove('visible', 'open', 'active');
        await (await import('/components/presentation.js')).showPresentationView();
    });
    const tile = (id) => page.locator(`.compact-card[data-record-id="${id}"]`);
    const badge = (id) => tile(id).locator('.plan-status');
    const menu = page.locator('.plan-status-menu');
    const option = (text) => menu.locator('.plan-status-option', { hasText: text });
    const plan = (id) => page.evaluate(async (i) => {
        const { state } = await import('/state.js');
        const { getPlanItemStatus } = await import('/utils/planItemStatus.js');
        return getPlanItemStatus(state, i);
    }, id);
    const until = (id, status) => page.waitForFunction(async ([i, s]) => {
        const { state } = await import('/state.js');
        return (await import('/utils/planItemStatus.js')).getPlanItemStatus(state, i) === s;
    }, [id, status]);
    const detailOpen = () => page.evaluate(() => !!document.getElementById('detail-modal-overlay')?.classList.contains('active'));
    const choose = async (id, text) => { await badge(id).click(); await option(text).click(); };

    await tile('recA').waitFor();
    await page.waitForTimeout(500);
    await badge('recA').scrollIntoViewIfNeeded();
    await shot('tiles');
    const fits = await page.evaluate(() => [...document.querySelectorAll('.compact-card[data-record-id] .plan-status')].map(e => {
        const r = e.getBoundingClientRect(), c = e.closest('.compact-card').getBoundingClientRect();
        const p = e.parentElement.querySelector('.compact-card-price').getBoundingClientRect();
        return { inside: r.left >= c.left && r.right <= c.right, gap: Math.round(p.left - r.right) };
    }));
    assert.ok(fits.length === 4 && fits.every(f => f.inside && f.gap >= 0), JSON.stringify(fits) + 'status fits the tile and clears the price');
    assert.match(await badge('recA').innerText(), /confirmed/i);
    assert.match(await badge('recIdea').innerText(), /idea/i);
    assert.equal(await tile('recIdea').locator('.compact-card-goal-badge').count(), 1, 'a goal keeps its star');
    const order = await page.$$eval('.compact-card[data-record-id]', els => els.map(e => e.dataset.recordId));
    assert.ok(order.indexOf('recB') < order.indexOf('recA'), 'saved order is kept');
    assert.equal(await page.locator('.compact-card-group').count(), 1, 'combined items stay combined');

    // No dragging, no sideways swipe.
    const box = await tile('recB').locator('.compact-card-name').boundingBox();
    await page.mouse.move(box.x + 5, box.y + 5);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 8, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => document.body.classList.contains('ucp-panel-open')), false, 'a sideways drag opens nothing');
    assert.equal(await page.locator('.sortable-chosen, .sortable-ghost, .buckets-shown').count(), 0);
    if (await detailOpen()) await page.locator('#modal-close-btn').click();

    // The menu from the keyboard; the tile under it never opens.
    await badge('recA').focus();
    await page.keyboard.press('Enter');
    await menu.waitFor();
    assert.equal(await detailOpen(), false);
    assert.deepEqual(await menu.locator('.plan-status-text').allTextContents(), ['Idea', 'Confirmed', 'Done', 'Archived', 'Move to another plan', 'Remove from plan']);
    assert.match(await menu.locator('[aria-checked="true"]').innerText(), /Confirmed/);
    const inView = await menu.evaluate(e => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; });
    assert.ok(inView, 'menu stays on screen');
    await shot('menu');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.ok(await page.evaluate(() => document.body.classList.contains('presentation-active')), 'Escape closes only the menu');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.planStatusId), 'recA');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await until('recA', 'done');
    await tile('recA').and(page.locator('[data-item-status="completed"]')).waitFor();

    // Every status, and back.
    await choose('recA', 'Archived'); await until('recA', 'archived');
    await choose('recA', 'Confirmed'); await until('recA', 'confirmed');
    await choose('recA', 'Idea'); await until('recA', 'idea');
    await tile('recA').and(page.locator('[data-item-type="favorites"]')).waitFor();
    await choose('recA', 'Confirmed'); await until('recA', 'confirmed');
    await badge('plan-instance-1').click();
    assert.equal(await option('Idea').getAttribute('aria-disabled'), 'true');
    await option('Idea').click({ force: true });
    assert.equal(await plan('plan-instance-1'), 'confirmed');
    await page.keyboard.press('Escape');

    // Remove asks once, and can be declined.
    accept = false;
    await choose('recB', 'Remove'); await page.waitForTimeout(200);
    assert.equal(await plan('recB'), 'confirmed');
    accept = true;
    await choose('plan-instance-1', 'Remove'); await until('plan-instance-1', null);
    await tile('plan-instance-1').waitFor({ state: 'detached' });
    assert.equal(dialogs.length, 2);

    // Detail view over the plan: the status sits in the "In your plan" block; "…" is unchanged.
    await tile('recB').locator('.compact-card-name').click();
    const detail = page.locator('#detail-modal-overlay');
    const inDetail = detail.locator('.plan-status');
    await inDetail.waitFor();
    assert.equal(await detail.locator('#modal-in-plan-summary .plan-status').count(), 1);
    await detail.locator('.in-plan-instance-menu summary').click();
    assert.deepEqual(await detail.locator('.in-plan-menu-dropdown button').allTextContents(), ['Add another instance', 'Move to Ideas', 'Remove from Plan']);
    await page.keyboard.press('Escape');
    await inDetail.scrollIntoViewIfNeeded();
    await shot('detail');
    await inDetail.click();
    assert.deepEqual(await menu.locator('.plan-status-text').allTextContents(), ['Idea', 'Confirmed', 'Done', 'Archived', 'Move to another plan']);
    await shot('detail-menu');
    await option('Idea').click();
    await until('recB', 'idea');
    await detail.locator('#modal-plan-status .plan-status').waitFor();
    assert.equal(await detail.locator('#modal-in-plan-summary').count(), 0);
    assert.equal((await detail.locator('#modal-add-to-plan-btn').textContent()).trim(), 'Add to Plan');
    await shot('detail-idea');
    await inDetail.click(); await option('Confirmed').click();
    await detail.locator('#modal-in-plan-summary').waitFor();
    assert.equal((await detail.locator('#modal-add-to-plan-btn').textContent()).trim(), 'Update plan');
    await inDetail.click(); await option('Done').click(); await until('recB', 'done');
    await page.waitForFunction(() => /done/i.test(document.querySelector('#modal-in-plan-summary .plan-status')?.innerText));
    // "…" Remove now confirms, like the tile.
    await detail.locator('.in-plan-instance-menu summary').click();
    await detail.locator('.in-plan-menu-remove').click();
    await until('recB', null);
    assert.equal(dialogs.length, 3);
    await inDetail.waitFor({ state: 'detached' });
    await page.locator('#modal-close-btn').click();
    await tile('recB').waitFor({ state: 'detached' });

    // The conversations panel.
    await tile('recA').locator('.collab-sup-chat').click();
    const inPanel = page.locator('#ucp-content .plan-status');
    await inPanel.waitFor();
    assert.equal(await page.locator('#ucp-content .ucp-item-collab .collab-menu-action').count(), 0, 'one status, not a row of buttons');
    await inPanel.click();
    assert.equal(await option('Remove from plan').count(), 1);
    await shot('panel-menu');
    await option('Archived').click();
    await until('recA', 'archived');
    await page.waitForFunction(() => /archived/i.test(document.querySelector('#ucp-content .plan-status')?.innerText));
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.place), 'panel', 'focus returns after the panel is redrawn');
    await page.evaluate(async () => (await import('/components/unifiedChatPanel.js')).setUCPItemScope('recCatalog'));
    await page.waitForTimeout(200);
    assert.equal(await inPanel.count(), 0, 'no plan status for an item outside the plan');

    // From the catalog, with the plan view closed.
    await page.evaluate(async () => {
        (await import('/components/presentation.js')).hidePresentationView();
        document.body.classList.remove('ucp-panel-open');
        const { getRecordById } = await import('/state.js');
        await (await import('/components/modal.js')).showDetailModal(getRecordById('recIdea'));
    });
    await inDetail.click(); await option('Confirmed').click();
    await until('recIdea', 'confirmed');
    // Quantity 0 asks; Remove from there doesn't ask again.
    const quantity = detail.locator('#modal-quantity-selector .quantity-input');
    await detail.locator('#modal-in-plan-summary').waitFor();
    await quantity.fill('0');
    await quantity.dispatchEvent('change');
    await detail.locator('.zero-qty-remove').click();
    await until('recIdea', null);
    assert.equal(dialogs.length, 3);
    await page.locator('#modal-close-btn').click();

    // View-only: plain labels.
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        state.session.isArchived = true;
        await (await import('/components/presentation.js')).showPresentationView();
    });
    await tile('recA').locator('.plan-status.is-static').waitFor();
    assert.equal(await page.locator('button.plan-status').count(), 0);

    // A guest is asked for a name once, then the change goes through.
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        state.session.isArchived = false;
        state.session.user = { id: 'guest-1', name: 'Guest', isAuthenticated: false };
        await (await import('/components/presentation/itemRendering.js')).renderAllItems();
    });
    await choose('recA', 'Confirmed');
    await page.locator('#guest-name-prompt-dialog .guest-name-input').fill('Pat');
    await page.keyboard.press('Enter');
    await until('recA', 'confirmed');
    assert.deepEqual(errors, []);
    await context.close();
}

(async () => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const results = await Promise.allSettled([
        run(browser, { name: 'desktop', options: { viewport: { width: 1280, height: 900 } } }),
        run(browser, { name: 'mobile', options: { viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true } })
    ]);
    await browser.close();
    const failed = results.map((r, i) => r.status === 'rejected' ? `${['desktop', 'mobile'][i]}: ${r.reason.stack}` : null).filter(Boolean);
    if (failed.length) { console.error(failed.join('\n\n')); process.exit(1); }
    console.log('Passed status dropdown, shared Move to Ideas and Remove, and gestures-off checks (desktop and mobile).');
})();

// Run against any static server on :8889. All reads and writes use fixture data.
// Ordering a catalog item's client quotes: in Edit Item, with the item window and full page following,
// and on the store dashboard.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const SHOTS = process.env.QUOTE_SHOTS;
const STORE = 'recStore111111111', ITEM = 'recCatalog1111111';

async function run(browser, { name, options }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [], sent = [];
    let refuse = false;
    let quotes = Array.from({ length: 7 }, (_, i) => ({ id: `q${i + 1}`, text: `Quote number ${i + 1}. We had a wonderful afternoon together.`, credit: 'Company client', general: i === 6, hidden: false }));
    page.on('pageerror', error => errors.push(error.message));
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const head = fs.readFileSync('store-dashboard.html', 'utf8').match(/<head>[\s\S]*<\/head>/)[0].replace(/<script[\s\S]*?<\/script>/g, '');
    await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/dashboard') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en">${head}<body><div id="dashboard-wrapper"><div class="dashboard-section"><div id="here"></div></div></div>` });
        if (url.pathname === '/api/item-quotes') {
            if (request.method() === 'GET') return route.fulfill({ json: { quotes } });
            if (refuse) return route.fulfill({ status: 503, json: { error: 'Try again shortly.' } });
            const body = request.postDataJSON();
            sent.push(body);
            quotes = body.order.map(id => ({ ...quotes.find(quote => quote.id === id), hidden: body.hidden.includes(id) }));
            return route.fulfill({ json: { ok: true } });
        }
        if (url.pathname === '/api/client-quotes') return route.fulfill({ json: { quotes: quotes.filter(quote => !quote.hidden), faqs: [] } });
        if (url.pathname === '/api/email-insights') return route.fulfill({ json: { configured: true, mailboxes: [], scans: [], items: [{ id: 'recZ', name: 'Another' }, { id: ITEM, name: 'Fort Battle' }], insights: quotes.map(({ id, text }) => ({ id, text, original_text: text, kind: 'quote', status: 'approved', permission: 'not_asked', item_id: ITEM, sources: [] })) } });
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { id: ITEM, records: [], fields: {} } });
        if (url.pathname === '/api/item-maturity') return route.fulfill({ json: { maturity: null, maturities: {} } });
        if (url.pathname.startsWith('/api/public-catalog')) return route.fulfill({ json: { items: [], viewerIsPublisher: true } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ([STORE, ITEM]) => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        localStorage.setItem('jwt', 'fixture');
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        Object.assign(state.session, { id: 'recPlanA', isOwned: true, user: { id: 'me', name: 'Me', isAuthenticated: true }, userProfiles: new Map(), reactions: new Map(), completedItems: new Set(), archivedItems: new Set(), goalItems: new Set(), planItemOrder: [] });
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        state.ui.activeShopId = STORE;
        state.stores.all = [{ id: STORE, fields: { Name: 'Test store', PublishPermission: ['me'] } }];
        state.records.all = [{ id: ITEM, fields: { Name: 'Fort Battle', Description: 'Something fun', Price: 40, 'Item Type': 'Bookable Item', Stores: [STORE] } }];
        invalidateRecordsIndex();
    }, [STORE, ITEM]);
    const show = () => page.evaluate(async id => { await (await import('/components/modal.js')).showDetailModal((await import('/state.js')).getRecordById(id)); }, ITEM);
    const rows = page.locator('.quote-arranger li');
    const order = () => rows.locator('blockquote').evaluateAll(nodes => nodes.map(node => Number(node.textContent.match(/number (\d)/)[1])));
    const button = (index, label) => rows.nth(index).getByRole('button', { name: label });
    const saves = count => page.waitForFunction(() => /^Saved/.test(document.querySelector('.quote-arranger-status').textContent)).then(() => assert.equal(sent.length, count));
    const shown = selector => page.locator(selector).evaluateAll(nodes => nodes.filter(node => node.offsetParent).map(node => Number(node.textContent.match(/number (\d)/)[1])));

    await show();
    await page.locator('blockquote', { hasText: 'number 1.' }).first().waitFor();
    await page.evaluate(() => document.getElementById('modal-edit-item-btn').click());
    await rows.first().waitFor();
    assert.deepEqual(await order(), [1, 2, 3, 4, 5, 6, 7]);
    await button(3, /^Lead with/).click();
    await saves(1);
    assert.deepEqual(await order(), [4, 1, 2, 3, 5, 6, 7]);
    await button(1, /^Hide/).click();
    await saves(2);
    await button(2, /^Move down/).click();
    await saves(3);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.do), 'down', 'the arrow keeps the keyboard');
    if (!options.isMobile) { await rows.nth(5).dragTo(rows.nth(4)); await saves(4); } else { await button(5, /^Move up/).click(); await saves(4); }
    const wanted = [4, 1, 3, 2, 6, 5, 7];
    assert.deepEqual(await order(), wanted);
    assert.deepEqual(sent.at(-1), { storeId: STORE, itemId: ITEM, order: wanted.map(n => `q${n}`), hidden: ['q1'] });
    assert.deepEqual(await rows.locator('.quote-arranger-badge').allTextContents(), ['Leads', 'Hidden']);
    if (SHOTS) await page.locator('.item-edit-quotes label').scrollIntoViewIfNeeded().then(() => page.screenshot({ path: `${SHOTS}/${name}-edit.png` }));

    // A refused change goes back to what was saved. Hiding the leading one makes the next one lead.
    refuse = true;
    await button(0, /^Hide/).click();
    await page.getByText('Not saved: Try again shortly.').waitFor();
    assert.equal(await rows.locator('.quote-arranger-badge').first().textContent(), 'Leads');
    refuse = false;
    await page.evaluate(() => document.getElementById('modal-edit-item-btn').click());
    await page.locator('.item-edit-quotes').waitFor({ state: 'detached' });

    // The item window and full page follow.
    await show();
    await page.waitForFunction(() => /number 4/.test([...document.querySelectorAll('#detail-modal-overlay blockquote')].find(node => node.offsetParent)?.textContent || ''));
    assert.deepEqual((await shown('#detail-modal-overlay blockquote')).slice(0, 3), [4, 3, 2]);
    await page.evaluate(() => document.getElementById('modal-full-view-btn').click());
    await page.locator('.fv-quotes figure').first().waitFor();
    assert.deepEqual(await shown('.fv-quotes figure'), [4, 3, 2, 6, 5]);
    await page.locator('.fv-more-quotes').scrollIntoViewIfNeeded();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-full.png` });
    await page.locator('.fv-more-quotes').click();
    assert.deepEqual(await shown('.fv-quotes figure'), [4, 3, 2, 6, 5, 7]);

    // The store dashboard has the same list.
    await page.goto('http://localhost:8889/dashboard');
    await page.evaluate(async store => { (await import('/components/emailInsights.js')).mountEmailInsights(document.getElementById('here'), { storeId: store, storeName: 'Test' }); }, STORE);
    await page.getByRole('button', { name: /^Quotes on the site/ }).click();
    await page.getByText('Put an activity’s quotes in order').click();
    await page.locator('.email-insights-arrange select').selectOption({ label: 'Fort Battle (7 of its own)' });
    await rows.first().waitFor();
    assert.deepEqual(await order(), wanted);
    await button(1, /^Show/).click();
    await saves(5);
    assert.deepEqual(sent.at(-1).hidden, []);
    if (SHOTS) await page.locator('.email-insights-arrange').screenshot({ path: `${SHOTS}/${name}-dashboard.png` });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 0, `${wide}px wider than the screen`);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    try {
        await run(browser, { name: 'computer', options: { viewport: { width: 1280, height: 900 } } });
        await run(browser, { name: 'phone', options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } });
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });

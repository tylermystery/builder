// Run against Netlify dev (or any static server) on :8889. All reads and writes use fixture data.
// Covers: Dig Info, Apply to Item, Save to Catalog and Generate AI image keep Edit Item open,
// Save Changes keeps their results, and Cancel Edit discards them.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.EDIT_SHOTS;
const STORE = 'recStore111111111';
const CATALOG = 'recCatalog1111111';
const OPTIONS = '[Size]\nSmall\nLarge [price: +5]';
const RESEARCH = {
    name: 'Researched class', description: 'Researched text', confidence: 0.93,
    price: { estimate: 75, pricingType: 'per person' }, location: { serviceArea: 'Honolulu', type: 'mobile' },
    availability: { leadTime: '2 weeks' }, goodToKnow: 'Wear shoes', rankings: { Fun: 8 }, imageKeywords: ['glass']
};

async function run(browser, { name, options }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const errors = [], sent = {}, maturity = {};
    let maturityFails = false, releaseImage;
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', d => { errors.push(`dialog: ${d.message()}`); return d.accept(); });
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const fn = url.pathname.split('/').at(-1);
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (request.method() === 'POST') sent[fn] = request.postDataJSON();
        if (fn === 'dig-solution-details') return route.fulfill({ json: { success: true, research: RESEARCH } });
        if (fn === 'generate-top-options') return route.fulfill({ json: { success: true, options: OPTIONS } });
        if (fn === 'generate-ai-image') {
            if (sent[fn].source !== 'edit-item') return route.fulfill({ status: 500, json: {} });
            await new Promise(resolve => { releaseImage = resolve; });
            return route.fulfill({ json: { success: true, imageUrl: 'https://img.test/ai.png', prompt: 'p' } });
        }
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { id: CATALOG, records: [], fields: {} } });
        if (url.pathname === '/api/item-maturity') {
            const ids = url.searchParams.getAll('itemIds');
            if (ids.length) return route.fulfill({ json: { maturities: Object.fromEntries(ids.map(id => [id, maturity[id] ?? null])) } });
            const id = url.searchParams.get('itemId');
            if (request.method() === 'PUT') {
                if (maturityFails) return route.fulfill({ status: 404, json: { error: 'Item is not in this plan' } });
                maturity[id] = request.postDataJSON().maturity;
            }
            return route.fulfill({ json: { maturity: maturity[id] ?? null } });
        }
        if (url.pathname.startsWith('/api/public-catalog') && request.method() === 'GET') return route.fulfill({ json: { items: [], viewerIsPublisher: true } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ([STORE, CATALOG]) => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        localStorage.setItem('jwt', 'fixture');
        localStorage.setItem('aiHelp', '{"guest":"yes"}'); // what this browser said to AI help
        await import('/chat.js'); // the app's own load order
        const { state, invalidateRecordsIndex } = await import('/state.js');
        Object.assign(state.session, { id: 'recPlanA', isOwned: true, user: { id: 'me', name: 'Me', isAuthenticated: true }, userProfiles: new Map([['me', { name: 'Me' }]]),
            reactions: new Map(), completedItems: new Set(), archivedItems: new Set(), goalItems: new Set(), planItemOrder: [] });
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        state.ui.activeShopId = STORE;
        state.stores.all = [{ id: STORE, fields: { Name: 'Test store', PublishPermission: ['me'] } }];
        const item = (id, Name, extra = {}) => ({ id, fields: { Name, Description: 'First thought', Price: 40, 'Item Type': 'Bookable Item', Stores: [STORE] }, ...extra });
        state.records.all = [item(CATALOG, 'Skateboards'), item('manual-add-1', 'Glass class', { isManual: true }), item('ai-search-2', 'Kite class')];
        state.cart.lockedItems = new Map([['manual-add-1', { quantity: 1 }]]);
        state.cart.items = new Map();
        invalidateRecordsIndex();
    }, [STORE, CATALOG]);

    const show = (id) => page.evaluate(async (i) => {
        const { getRecordById } = await import('/state.js');
        await (await import('/components/modal.js')).showDetailModal(getRecordById(i));
    }, id);
    const toggleEdit = () => page.evaluate(() => document.getElementById('modal-edit-item-btn').click());
    const edit = async (id) => {
        await show(id);
        await toggleEdit();
        await page.waitForFunction(() => document.getElementById('item-edit-maturity')?.disabled === false);
    };
    const save = async () => { await page.locator('.item-edit-save-btn').click(); await page.waitForFunction(() => !document.querySelector('.item-edit-save-btn')); };
    const record = (id) => page.evaluate(async (i) => {
        const { fields, _researchData } = (await import('/state.js')).getRecordById(i);
        return { fields, researched: !!_researchData };
    }, id);
    const value = (selector) => page.locator(selector).inputValue();
    // Longer than the old redraw delays (0.5s and 1s).
    const stillEditing = async (step) => {
        await page.waitForTimeout(1300);
        assert.ok(await page.locator('.item-edit-save-btn').isVisible(), `${step} keeps Edit Item open`);
    };
    const dig = async () => { await page.locator('#modal-dig-info-btn').click(); await page.waitForFunction(() => document.querySelector('.item-edit-name-input').value === 'Researched class'); };
    const tools = page.locator('.item-edit-ai-tools .ai-top-options-container').filter({ hasText: 'Estimate Options' });
    const estimate = async () => { await tools.locator('.ai-top-options-btn').click(); await page.waitForFunction(() => [...document.querySelectorAll('.ai-options-editor')].some(e => e.value.includes('Large'))); };

    // Dig Info fills in the form. Cancel discards it.
    await edit('manual-add-1');
    await dig();
    await stillEditing('Dig Info');
    assert.equal(await value('.item-edit-price-input'), '75');
    assert.equal(await value('select.item-edit-pricing-type-select >> nth=0'), 'per guest');
    assert.equal(await value('#item-edit-detail-location'), 'Honolulu (mobile service)');
    assert.equal(await value('#item-edit-maturity'), '93');
    assert.equal(await page.locator('.item-edit-publish-toggle').isChecked(), false, 'research never ticks the catalog box');
    await toggleEdit();
    assert.equal((await record('manual-add-1')).fields.Name, 'Glass class');
    assert.deepEqual(maturity, {});

    // Dig Info, options and an AI image together, with a redraw arriving mid-way.
    await edit('manual-add-1');
    await dig();
    await page.locator('.item-edit-ai-generate-btn').click();
    await estimate();
    assert.equal(sent['generate-top-options'].name, 'Researched class', 'options are estimated from the form');
    await tools.locator('.ai-options-apply-btn').click();
    await show('manual-add-1');
    await stillEditing('Apply to Item');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-applied.png` });
    releaseImage();
    await page.locator('.photo-preview-item.is-ai-generated').waitFor();
    await stillEditing('Generate AI image');
    assert.equal(await value('#item-edit-options'), OPTIONS);
    await save();
    const saved = await record('manual-add-1');
    assert.equal(saved.fields.Name, 'Researched class');
    assert.equal(saved.fields.Options, OPTIONS);
    assert.equal(saved.fields._customImages[0].url, 'https://img.test/ai.png');
    assert.equal(saved.fields['Additional Information'], 'Booking: 2 weeks\n\nGood to Know: Wear shoes');
    assert.equal(JSON.parse(saved.fields.Rankings).Fun, 8);
    assert.ok(saved.researched);
    assert.equal(maturity['manual-add-1'], 93);
    await page.waitForFunction(() => document.querySelectorAll('#modal-options-container .option-btn').length === 2);
    assert.equal(await page.locator('#modal-item-name').textContent(), 'Researched class');

    // An item whose maturity cannot be shared still saves its research.
    maturityFails = true;
    await edit('ai-search-2');
    await dig();
    await save();
    assert.equal((await record('ai-search-2')).fields.Name, 'Researched class');

    // Save to Catalog keeps other unsaved edits; cancelling then shows the saved options.
    await edit(CATALOG);
    await page.locator('.item-edit-desc-input').fill('Half-finished edit');
    await estimate();
    const saveCatalog = tools.locator('.ai-options-save-catalog-btn');
    assert.equal(await saveCatalog.count(), 1);
    await saveCatalog.click();
    await page.waitForFunction(() => document.getElementById('item-edit-options').value.includes('Large'));
    await stillEditing('Save to Catalog');
    assert.equal(await value('.item-edit-desc-input'), 'Half-finished edit');
    await toggleEdit();
    await page.waitForFunction(() => document.querySelectorAll('#modal-options-container .option-btn').length === 2);
    assert.equal((await record(CATALOG)).fields.Description, 'First thought');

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
    console.log('Passed Edit Item AI tool checks (desktop and mobile).');
})();

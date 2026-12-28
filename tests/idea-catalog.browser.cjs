// Run against Netlify dev (or any static server) on :8889. All reads and writes use fixture data.
// Covers: catalog items start at 100% maturity, maturity alone can be saved, ideas graduate
// into the catalog with their latest edits, and plan copies never stand in for published versions.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.IDEA_SHOTS;
const STORE = 'recStore111111111';
const CATALOG = 'recCatalog1111111';

async function run(browser, { name, options }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const shot = async (label) => { if (SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `${SHOTS}/${name}-${label}.png` }); } };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const errors = [], dialogs = [], writes = [], maturity = {};
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', d => { dialogs.push(d.message()); return d.accept(); });
    const row = (id, over) => ({ id, storeId: STORE, source: 'custom', catalogItemId: null, originItemId: null, authorId: 'me', description: '', imageUrl: null,
        price: null, data: null, hidden: false, catalogStatus: 'recommended', currentVariationId: null, reactions: {}, comments: [], variations: [], ...over });
    const rows = [
        row(7, { name: 'Old published name', description: 'Mirrored before editing', catalogStatus: 'published', originItemId: 'manual-add-7',
            currentVariationId: 70, variations: [{ id: 70, publicItemId: 7, status: 'approved', hidden: false, authorId: 'me', name: 'Published name', description: 'Published text', price: '80', reactions: {}, comments: [] }] }),
        row(8, { name: 'Community idea', description: 'As suggested' })
    ];
    let nextId = 100;
    const catalog = (path, body) => {
        writes.push({ path, body });
        const addVersion = (target, sent) => {
            const variation = { id: nextId++, publicItemId: target.id, status: 'approved', hidden: false, authorId: 'me', name: sent.name, description: sent.description, price: sent.price, imageUrl: sent.imageUrl, data: sent.data || null };
            target.variations.push({ ...variation, reactions: {}, comments: [] });
            return variation;
        };
        const bare = ({ variations, reactions, comments, ...rest }) => rest;
        if (path === 'variations') {
            let target = rows.find(r => r.id === body.publicItemId || (body.catalogItemId && r.catalogItemId === body.catalogItemId));
            if (!target) rows.push(target = row(nextId++, { name: body.name, catalogItemId: body.catalogItemId, catalogStatus: 'none' }));
            const variation = addVersion(target, body);
            if (body.makeCurrent) target.currentVariationId = variation.id;
            return { variation, item: bare(target) };
        }
        if (path === 'publish') {
            let target = rows.find(r => r.id === body.publicItemId);
            if (!target) rows.push(target = row(nextId++, { name: body.name, description: body.description, price: body.price, data: body.data, originItemId: body.originItemId }));
            target.catalogStatus = 'published';
            return { item: bare(target) };
        }
        return {};
    };
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { records: [] } });
        if (url.pathname === '/api/item-maturity') {
            const ids = url.searchParams.getAll('itemIds');
            if (ids.length) return route.fulfill({ json: { maturities: Object.fromEntries(ids.map(id => [id, maturity[id] ?? null])) } });
            const id = url.searchParams.get('itemId');
            if (request.method() === 'PUT') { maturity[id] = request.postDataJSON().maturity; writes.push({ path: 'maturity', id, value: maturity[id] }); }
            return route.fulfill({ json: { maturity: maturity[id] ?? null } });
        }
        if (url.pathname.startsWith('/api/public-catalog')) {
            if (request.method() === 'GET') return route.fulfill({ json: { items: rows, viewerIsPublisher: true } });
            return route.fulfill({ json: catalog(url.pathname.split('/').at(-1), request.postDataJSON()) });
        }
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ([STORE, CATALOG]) => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        localStorage.setItem('jwt', 'fixture');
        await import('/chat.js'); // the app's own load order
        const { state, invalidateRecordsIndex } = await import('/state.js');
        Object.assign(state.session, { id: 'recPlanA', isOwned: true, user: { id: 'me', name: 'Me', isAuthenticated: true }, userProfiles: new Map([['me', { name: 'Me' }]]),
            reactions: new Map(), completedItems: new Set(), archivedItems: new Set(), goalItems: new Set(), planItemOrder: [] });
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        state.ui.activeShopId = STORE;
        state.stores.all = [{ id: STORE, fields: { Name: 'Test store', PublishPermission: ['me'] } }];
        const item = (id, Name, Description, extra = {}) => ({ id, fields: { Name, Description, Price: 40, 'Item Type': 'Bookable Item', Stores: [STORE] }, ...extra });
        state.records.all = [item(CATALOG, 'Skateboards', 'A catalog item.'),
            item('manual-add-7', 'Plan copy name', 'Plan copy text', { isManual: true }),
            item('manual-add-9', 'Glass class', 'First thought', { isManual: true, _researchData: { confidence: 0.6, confidenceNotes: 'n' } })];
        state.cart.lockedItems = new Map([['manual-add-7', { quantity: 1 }], ['manual-add-9', { quantity: 1 }]]);
        state.cart.items = new Map();
        invalidateRecordsIndex();
        await (await import('/components/publicCatalog.js')).loadPublicIdeasForStore(STORE);
    }, [STORE, CATALOG]);
    const open = async (id) => {
        await page.evaluate(async (i) => {
            const { getRecordById } = await import('/state.js');
            await (await import('/components/modal.js')).showDetailModal(getRecordById(i));
        }, id);
        await page.waitForFunction(() => document.getElementById('detail-modal-overlay').classList.contains('active'));
    };
    const edit = async (id) => {
        await open(id);
        await page.evaluate(() => document.getElementById('modal-edit-item-btn').click());
        await page.waitForFunction(() => document.getElementById('item-edit-maturity') && !document.getElementById('item-edit-maturity').disabled);
    };
    const slider = page.locator('#item-edit-maturity');
    const slide = (value) => slider.evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
    const save = async () => { await page.locator('.item-edit-save-btn').click(); await page.waitForFunction(() => !document.querySelector('.item-edit-save-btn')); };
    const toggle = page.locator('.item-edit-publish-toggle');
    const title = () => page.locator('#modal-item-name').textContent();

    // A catalog item starts at 100%, and moving the slider alone can be saved.
    await edit(CATALOG);
    assert.equal(await slider.inputValue(), '100');
    assert.equal(await toggle.isChecked(), true);
    assert.equal(await page.locator('.modal-idea-label').count(), 0);
    await slider.scrollIntoViewIfNeeded();
    await shot('catalog-edit');
    await slide(85);
    await save();
    assert.deepEqual(writes, [{ path: 'maturity', id: CATALOG, value: 85 }]);
    await edit(CATALOG);
    assert.equal(await slider.inputValue(), '85');
    // Saving with nothing changed makes no version.
    await save();
    assert.equal(writes.length, 1);
    // A publisher's options-only edit reaches the catalog, as every other edit does.
    await edit(CATALOG);
    await page.locator('#item-edit-options').fill('[Size]\nSmall\nLarge [price: +5]');
    await save();
    assert.equal(writes.at(-1).path, 'variations');
    assert.equal(writes.at(-1).body.makeCurrent, true);
    assert.match(writes.at(-1).body.data.options, /Large/);
    // Unticked, the edit is only a saved version.
    await edit(CATALOG);
    await toggle.uncheck();
    await page.locator('.item-edit-desc-input').fill('Draft wording');
    await save();
    assert.equal(writes.at(-1).body.makeCurrent, false);

    // An idea carries a small label: no percentage, no handwriting.
    await open('manual-add-9');
    assert.equal(await page.locator('.modal-idea-label').textContent(), 'Idea');
    assert.equal(await page.locator('.modal-shared-maturity, .modal-accuracy-badge').count(), 0);
    assert.doesNotMatch(await page.locator('.modal-sidebar-column').innerText(), /\d%|Maturity|Accuracy/i);
    assert.doesNotMatch(await page.locator('#detail-modal-overlay').getAttribute('class'), /confidence/);
    await shot('idea');

    // Reaching 90% offers the catalog; saving publishes the edited item.
    await edit('manual-add-9');
    assert.equal(await slider.inputValue(), '60');
    assert.equal(await toggle.isChecked(), false);
    await slide(89);
    assert.equal(await toggle.isChecked(), false);
    await slide(92);
    assert.equal(await toggle.isChecked(), true);
    await page.locator('.item-edit-desc-input').fill('Refined by the publisher');
    await slider.scrollIntoViewIfNeeded();
    await shot('graduate');
    await save();
    const published = writes.find(w => w.path === 'publish');
    assert.equal(published.body.description, 'Refined by the publisher');
    await page.waitForFunction(() => !document.querySelector('.modal-idea-label'));
    const newRow = rows.find(r => r.originItemId === 'manual-add-9');
    assert.equal(maturity[`public-${newRow.id}`], 92);
    assert.equal(maturity['manual-add-9'], undefined);

    // An idea opened by a publisher: edits are saved for everyone, without publishing it.
    await edit('public-8');
    await page.locator('.item-edit-desc-input').fill('Improved for everyone');
    await save();
    assert.equal(writes.at(-1).path, 'variations');
    assert.equal(writes.at(-1).body.publicItemId, 8);
    assert.equal(writes.at(-1).body.makeCurrent, true);
    assert.equal(rows.find(r => r.id === 8).catalogStatus, 'recommended');
    // Ticking the box by hand marks it finished, and publishing keeps the saved version.
    await edit('public-8');
    await toggle.check();
    assert.equal(await slider.inputValue(), '100');
    await save();
    assert.equal(rows.find(r => r.id === 8).catalogStatus, 'published');
    assert.equal(await page.evaluate(async () => (await import('/state.js')).getRecordById('public-8').fields.Description), 'Improved for everyone');

    // The published version wins over the plan's older copy, which is kept and can be published.
    await open('manual-add-7');
    assert.equal(await title(), 'Published name');
    const kept = await page.evaluate(async () => (await import('/state.js')).getRecordById('manual-add-7')._planCopyFields.Name);
    assert.equal(kept, 'Plan copy name');
    await edit('manual-add-7');
    assert.equal(await slider.inputValue(), '100');
    const copy = page.locator('.variation-plan-copy');
    await copy.scrollIntoViewIfNeeded();
    await shot('plan-copy');
    // The original is listed with its own details, not the current version's.
    assert.match(await page.locator('.variation-card').first().innerText(), /Old published name/);
    await copy.locator('button').click();
    await copy.waitFor({ state: 'detached' });
    assert.equal(writes.at(-1).body.name, 'Plan copy name');
    await page.evaluate(async (s) => (await import('/components/publicCatalog.js')).loadPublicIdeasForStore(s), STORE);
    // Opening an item that is being edited keeps its form, so leave Edit Item first.
    await page.evaluate(() => document.getElementById('modal-edit-item-btn').click());
    await open('manual-add-7');
    assert.equal(await title(), 'Plan copy name');

    assert.deepEqual(dialogs, []);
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
    console.log('Passed maturity, idea-to-catalog and published-version checks (desktop and mobile).');
})();

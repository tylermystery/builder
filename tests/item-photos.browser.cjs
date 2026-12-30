// Run against Netlify dev (or any static server) on :8889. All reads and writes use fixture data.
// Covers: arranging, hiding and restoring a catalog item's photos in Edit Item; the item window, the
// full-screen page and a plan's cover following along; and the minimum of 2 at Union Machine Works.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.PHOTO_SHOTS;
const STORE = 'recStore111111111', ITEM = 'recCatalog1111111', HQ = 'recHQ111111111111';
const photo = n => `https://res.cloudinary.com/demo/image/upload/v1/shop/p${n}.jpg`;
const svg = n => `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="hsl(${n * 26} 60% 45%)"/><text x="300" y="250" font-size="160" text-anchor="middle" fill="#fff">${n}</text></svg>`;

async function run(browser, { name, options }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const errors = [], sent = [];
    let publisher = true, refuse = false;
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', d => { errors.push(`dialog: ${d.message()}`); return d.accept(); });
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const fn = url.pathname.split('/').at(-1);
        if (url.hostname === 'res.cloudinary.com') return route.fulfill({ contentType: 'image/svg+xml', body: svg(Number(url.pathname.match(/p(\d+)\./)?.[1] || 0)) });
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (fn === 'cloudinary') return route.fulfill({ json: { resources: Array.from({ length: url.searchParams.get('all') ? 14 : 10 }, (_, i) => ({ secure_url: photo(i + 1), format: 'jpg' })) } });
        if (fn === 'cloudinary-upload') return route.fulfill({ json: { secure_url: photo(50) } });
        if (fn === 'item-photos') {
            if (request.method() !== 'POST') return route.fulfill({ json: { choices: {} } });
            if (refuse) return route.fulfill({ status: 503, json: { error: 'Try again shortly.' } });
            const body = request.postDataJSON();
            sent.push(body);
            return route.fulfill({ json: { choice: { order: body.order, hidden: body.hidden, base: sent[0].base } } });
        }
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { id: ITEM, records: [], fields: {} } });
        if (url.pathname === '/api/item-maturity') return route.fulfill({ json: { maturity: null, maturities: {} } });
        if (url.pathname.startsWith('/api/public-catalog') && request.method() === 'GET') return route.fulfill({ json: { items: [], viewerIsPublisher: publisher } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ([STORE, ITEM, HQ]) => {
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
        const item = (id, Name, extra) => ({ id, fields: { Name, Description: 'Something fun', Price: 40, 'Item Type': 'Bookable Item', Stores: [STORE], ...extra } });
        state.records.all = [item(ITEM, 'Fort Battle', { 'Media Tags': 'fort', 'Headcount min': 8, Capacity: '8-200' }), item(HQ, 'Union Machine Works', {})];
        state.cart.lockedItems = new Map();
        state.cart.items = new Map();
        invalidateRecordsIndex();
    }, [STORE, ITEM, HQ]);

    const show = (id = ITEM) => page.evaluate(async i => {
        const { getRecordById } = await import('/state.js');
        await (await import('/components/modal.js')).showDetailModal(getRecordById(i));
    }, id);
    const edit = async () => {
        await show();
        await page.evaluate(() => document.getElementById('modal-edit-item-btn').click());
        await page.waitForFunction(() => document.getElementById('item-edit-maturity')?.disabled === false);
    };
    const save = () => page.locator('.item-edit-save-btn').click();
    const saved = () => page.waitForFunction(() => !document.querySelector('.item-edit-save-btn'));
    const tiles = page.locator('.photo-preview-item');
    const numbers = selector => page.locator(selector).evaluateAll(nodes => nodes.map(node => Number((node.querySelector('img')?.src || node.style.backgroundImage).match(/p(\d+)\./)?.[1])));
    const strip = () => numbers('#modal-thumbnail-strip .thumbnail-img');
    const count = n => page.waitForFunction(want => document.querySelectorAll('.photo-preview-item').length === want, n);
    const button = (tile, text) => tiles.nth(tile).getByRole('button', { name: text });
    const lock = info => page.evaluate(async ([id, value]) => { (await import('/state.js')).state.cart.lockedItems = new Map(value ? [[id, value]] : []); }, [ITEM, info]);

    // The library appears as visitors see it: ten photos, with the rest there to add.
    await show();
    assert.deepEqual(await strip(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    await edit();
    await count(14);
    assert.equal(await page.locator('.photo-preview-item.is-hidden').count(), 4);
    assert.match(await page.locator('#item-edit-photos-hint').textContent(), /4 hidden\. Applies in every shop/);

    // Order with the arrows, a cover, hiding and showing; and by dragging where there is a mouse.
    await button(0, /later$/).click();
    assert.deepEqual((await numbers('.photo-preview-item')).slice(0, 3), [2, 1, 3]);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.move), 'later', 'the arrow keeps the keyboard');
    await button(4, /the cover$/).click({ force: true });
    await button(1, /^Hide/).click();
    await button(10, /^Show/).click();
    if (name === 'desktop') await tiles.nth(3).dragTo(tiles.nth(2));
    else await button(3, /earlier$/).click();
    const wanted = [5, 2, 3, 1, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14];
    assert.deepEqual(await numbers('.photo-preview-item'), wanted);
    assert.equal(await page.locator('.photo-cover-badge').count(), 1);
    if (SHOTS) await page.locator('.item-edit-photos-container').screenshot({ path: `${SHOTS}/${name}-organizer.png` });

    // A save that fails keeps everything as it is on screen.
    refuse = true;
    await save();
    await page.waitForFunction(() => document.querySelector('.item-edit-save-btn')?.textContent.includes('Save Changes'));
    assert.deepEqual(await numbers('.photo-preview-item'), wanted);
    refuse = false;
    await save();
    await saved();
    const key = n => `shop/p${n}`;
    assert.deepEqual(sent[0], { itemId: ITEM, storeId: STORE, order: wanted.map(key), hidden: [2, 12, 13, 14].map(key), base: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(key), lead: sent[0].lead });
    assert.match(sent[0].lead, /p5\.jpg/);
    const shown = [5, 3, 1, 4, 6, 7, 8, 9, 10, 11];
    await page.waitForFunction(() => document.querySelectorAll('#modal-thumbnail-strip .thumbnail-img').length === 10);
    assert.deepEqual(await strip(), shown);

    // Plans: an older cover stays on its photo; one that was hidden gives way to the item's.
    const cover = () => page.locator('#modal-thumbnail-strip .thumbnail-img').evaluateAll(nodes => nodes.findIndex(node => node.classList.contains('is-cover')));
    for (const [info, position] of [[{ quantity: 9, selectedImageIndex: 3 }, 3], [{ quantity: 9, selectedImageIndex: 1 }, 0], [{ quantity: 9 }, 0]]) {
        await lock(info);
        await show();
        assert.equal(await cover(), position, JSON.stringify(info));
    }
    await page.locator('#modal-thumbnail-strip .thumbnail-img').nth(4).click();
    await page.evaluate(() => document.getElementById('set-cover-photo-btn').click());
    assert.deepEqual(await page.evaluate(async id => { const { selectedImageIndex, selectedImageKey } = (await import('/state.js')).state.cart.lockedItems.get(id); return [selectedImageIndex, selectedImageKey]; }, ITEM), [4, 'shop/p6']);
    await lock(null);

    // An upload joins the library instead of replacing it, and showing all of them fills the full page.
    await edit();
    await count(14);
    await page.locator('#item-edit-photo-input').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    await count(15);
    for (const n of [11, 12, 13]) await button(n, /^Show/).click();
    await save();
    await saved();
    assert.equal(sent.length, 2);
    assert.equal(sent[1].order.at(-1), 'shop/p50');
    await page.waitForFunction(() => document.querySelectorAll('#modal-thumbnail-strip .thumbnail-img').length === 14);
    assert.deepEqual((await strip()).at(-1), 50);
    await page.evaluate(() => document.getElementById('modal-full-view-btn').click());
    const all = page.locator('.fv-all-photos');
    await all.waitFor();
    assert.equal(await all.textContent(), 'Show all 14 photos');
    assert.equal(await page.locator('.fv-gallery-photo').count(), 11);
    assert.deepEqual(await numbers('.fv-photo'), [5], 'the cover leads the page');
    await all.scrollIntoViewIfNeeded();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-full.png` });
    await all.click();
    await page.waitForFunction(() => document.querySelectorAll('.fv-gallery-photo').length === 13);
    assert.equal(await all.isVisible(), false);
    assert.ok(!(await numbers('.fv-gallery-photo')).includes(2), 'a hidden photo stays off the page');
    await page.evaluate(() => document.getElementById('modal-full-view-btn').click());

    // The minimum is the item's own, or 2 at Union Machine Works.
    const minimum = () => page.locator('#modal-quantity-selector .quantity-input, .quantity-selector[data-record-id] .quantity-input').first().getAttribute('min');
    await show();
    assert.equal(await minimum(), '8');
    assert.match(await page.locator('#modal-minimum-note').textContent(), /to lower the 8-person minimum to 2\./);
    assert.doesNotMatch(await page.locator('#modal-key-facts').textContent(), /minimum/);
    const venue = await page.evaluate(async ([ITEM, HQ]) => {
        const { state } = await import('/state.js');
        const { handleUmwAddition } = await import('/events.js');
        state.cart.lockedItems = new Map([[ITEM, { quantity: 8, lastAttemptedQuantity: 1 }], [HQ, { quantity: 1 }]]);
        handleUmwAddition();
        const lowered = state.cart.lockedItems.get(ITEM).quantity;
        state.cart.lockedItems.delete(ITEM);
        return lowered;
    }, [ITEM, HQ]);
    assert.equal(venue, 2);
    await show();
    assert.equal(await minimum(), '2');
    assert.match(await page.locator('#modal-minimum-note').textContent(), /minimum lowered from 8 to 2 people/);

    // People who can't publish for the shop don't see the organizer.
    await page.evaluate(async () => { (await import('/state.js')).state.stores.all[0].fields.PublishPermission = []; });
    await show();
    assert.equal(await page.evaluate(() => !!document.querySelector('.photo-hide-btn')), false);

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
    console.log('Passed item photo and headcount checks (desktop and mobile).');
})();

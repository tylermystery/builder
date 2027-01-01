// Run against any static server on :8889. All reads and writes use fixture data.
// An event's photos, links and ticket prices on its full-screen page, and the publisher's page settings
// that change them; then the same settings on an ordinary item with options.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const SHOTS = process.env.EVENT_SHOTS;
const STORE = 'recStore111111111', EVENT = 'recEvent111111111', PLAN = 'recPlanE111111111', KARAOKE = 'recKaraoke1111111';
const photo = (name, size) => `https://res.cloudinary.com/demo/image/upload/v1/${name}_${size}.jpg`;
const PHOTOS = [photo('wide', '1600x900'), photo('poster', '900x1400'), photo('square', '1000x1000'), photo('table', '1500x1000'), photo('band', '1500x1000')];
const COLOURS = { wide: '#7a2e3a', poster: '#2e5f7a', square: '#3a7a2e', table: '#7a662e', band: '#5a2e7a', added: '#c2410c' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP4z8DwHwQZ/v//zwAAP+wH+WcFsXsAAAAASUVORK5CYII=', 'base64');

const text = async locator => (await locator.innerText()).replace(/\s+/g, ' ');

async function run(browser, { name, options }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const posts = [];
    let photos = PHOTOS, uploads = 0;
    const data = { lockedInItems: {}, guestPage: { join: 'ticket', tickets: { general: { price: 50, onSale: true }, pair: { name: 'Pair', price: 100 }, table: { name: 'Table', price: 150 } } } };
    const plan = { id: PLAN, fields: { Name: 'Garden party', 'Items with Variations': JSON.stringify(data), Collaborators: ['me'] } };
    const event = { id: EVENT, fields: { Name: 'Garden party', Description: 'Join **Resilient Peeps** (<https://peeps.example/>) for:\n- supper\n- a [quiz](https://quiz.example/a)', 'Item Type': 'Event', Status: 'Available', Date: '2099-03-13', Stores: [STORE], LinkedSession: [PLAN], Categories: 'Events', _customImages: PHOTOS.map(url => ({ url })) } };
    const item = (id, Name, fields) => ({ id, fields: { Name, Description: 'Fixture.', Price: 70, 'Pricing Type': 'Per guest', 'Item Type': 'Bookable Item', Status: 'Available', Stores: [STORE], Categories: 'Events', ...fields } });
    const others = [item(KARAOKE, 'Bandaroke', { Options: '[Stage] (Required)\nSmall [price: +0]\nLarge [price: +25]' }), item('recB1111111111111', 'Mocktails'), item('recC1111111111111', 'Trivia')];
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    await page.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.hostname === 'res.cloudinary.com') {
            const [, kind, width, height] = /([a-z]+)_(\d+)x(\d+)/.exec(url.pathname) || [0, 'added', 1200, 800];
            return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${COLOURS[kind]}"/><text x="50%" y="50%" font-size="120" text-anchor="middle" fill="#fff">${kind}</text></svg>` });
        }
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname.includes('cloudinary-upload')) return route.fulfill({ json: { success: true, secure_url: photo(`added${uploads += 1}`, '1200x800').replace(/added\d/, 'added') } });
        if (url.pathname.includes('event-cover-image')) {
            if (request.method() === 'POST') { const body = request.postDataJSON(); posts.push(body); photos = body.photos; return route.fulfill({ json: { photos } }); }
            return route.fulfill({ json: { photos: { [EVENT]: photos } } });
        }
        if (url.pathname === '/api/item-display') {
            if (request.method() === 'POST') { const { itemId, ...display } = request.postDataJSON(); posts.push({ itemId, ...display }); return route.fulfill({ json: { display } }); }
            return route.fulfill({ json: { items: {} } });
        }
        if (url.pathname.includes(`/Sessions/${PLAN}`)) return route.fulfill({ json: plan });
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { records: [] } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/?full=1');
    await page.evaluate(async ([STORE, records]) => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(link => { link.rel = 'stylesheet'; });
        localStorage.setItem('jwt', 'fixture');
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        Object.assign(state.session, { id: 'recOther', isOwned: true, user: { id: 'me', name: 'Me', isAuthenticated: true }, userProfiles: new Map(), reactions: new Map(), completedItems: new Set(), archivedItems: new Set(), goalItems: new Set(), planItemOrder: [] });
        state.ui.activeShopId = STORE;
        state.stores.all = [{ id: STORE, fields: { Name: 'Test store', PublishPermission: ['me'], 'Store Details json': '{}' } }];
        state.records.all = records;
        invalidateRecordsIndex();
        history.replaceState({}, '', `/item/garden-party-${records[0].id}?full=1`);
        window.modalUnderTest = await import('/components/modal.js');
        await window.modalUnderTest.showDetailModal(records[0]);
    }, [STORE, [event, ...others]]);
    const shot = async part => { if (SHOTS) { await page.waitForTimeout(700); await page.screenshot({ path: `${SHOTS}/${name}-${part}.png` }); } };

    // Links and lists in the description.
    const lead = page.locator('.fv-lead');
    await lead.getByRole('link', { name: 'https://peeps.example/' }).waitFor();
    assert.equal(await lead.getByRole('link', { name: 'quiz' }).getAttribute('href'), 'https://quiz.example/a');
    assert.equal(await lead.getByRole('listitem').count(), 2);
    assert.doesNotMatch(await text(lead), /[<*]/);

    // Three kinds of ticket show as a range.
    const facts = page.locator('.fv-facts');
    assert.match(await text(facts), /^\$50 – \$150/);

    // The first photo opens the page; the others are in a row, whole, whatever their shape.
    const row = page.getByRole('group', { name: 'Photos' });
    await row.locator('img').nth(3).waitFor();
    assert.match(await page.locator('.fv-photo img').getAttribute('src'), /wide_/);
    await shot('opening');
    await row.scrollIntoViewIfNeeded();
    const shapes = await row.locator('img').evaluateAll(images => images.map(image => [image.clientWidth / image.clientHeight, image.naturalWidth / image.naturalHeight]));
    assert.equal(shapes.length, 4);
    for (const [shown, own] of shapes) assert.ok(Math.abs(shown - own) < 0.05 || options.isMobile, `shown ${shown}, is ${own}`);
    const back = row.getByRole('button', { name: 'Previous photos' }), next = row.getByRole('button', { name: 'More photos' });
    const at = () => row.locator('.fv-row').evaluate(node => node.scrollLeft);
    assert.equal(await back.isDisabled(), true);
    await next.click();
    await page.waitForFunction(() => document.querySelector('.fv-row').scrollLeft > 40);
    await shot('row');
    for (let turn = 0; turn < 6 && await next.isEnabled(); turn += 1) { await next.click(); await page.waitForTimeout(450); }
    assert.equal(await next.isDisabled(), true);
    await back.click();
    const end = await at();
    await page.waitForFunction(before => document.querySelector('.fv-row').scrollLeft < before || document.querySelector('.fv-row').scrollLeft === 0, end + 1);
    const wide = await page.evaluate(() => { const c = document.querySelector('#detail-modal-overlay .modal-content'); return c.scrollWidth - c.clientWidth; });
    assert.ok(wide <= 0, `${wide}px wider than the screen`);

    // Similar offerings start open.
    const similar = page.locator('#modal-similar-offerings-toggle');
    await similar.waitFor();
    assert.equal(await similar.getAttribute('aria-expanded'), 'true');

    // A publisher adds a photo, makes it the main one, takes one away, and changes both settings.
    const openSettings = async () => {
        await page.locator('#modal-header-menu-toggle').click();
        await page.locator('#modal-page-settings-btn').click();
        await page.locator('#page-settings-dialog fieldset:not(:disabled)').waitFor();
        return page.locator('#page-settings-dialog');
    };
    let dialog = await openSettings();
    assert.equal(await dialog.locator('.photo-preview-item').count(), 5);
    await dialog.locator('input[type="file"]').setInputFiles([{ name: 'added.png', mimeType: 'image/png', buffer: PNG }, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
    await dialog.getByText('notes.txt isn’t a photo.').waitFor();
    await dialog.getByRole('button', { name: 'Make photo 6 the main photo' }).click();
    await dialog.getByRole('button', { name: 'Remove photo 3' }).click();
    await dialog.getByRole('button', { name: 'Move photo 2 later' }).click();
    await dialog.getByLabel('When there are several prices').selectOption('from');
    await dialog.getByLabel('Similar offerings').selectOption('collapsed');
    await shot('settings');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(posts, [
        { eventId: EVENT, photos: [photo('added', '1200x800'), photo('square', '1000x1000'), photo('wide', '1600x900'), photo('table', '1500x1000'), photo('band', '1500x1000')] },
        { itemId: EVENT, price: 'from', similar: 'collapsed' }
    ]);
    await page.locator('.fv-photo img[src*="added_"]').waitFor();
    assert.match(await text(facts), /^From \$50/);
    await page.waitForFunction(() => document.getElementById('modal-similar-offerings-toggle')?.offsetParent && document.getElementById('modal-similar-offerings-toggle').getAttribute('aria-expanded') === 'false');

    // An ordinary item with options: a range in the headline, its own price in the booking card, and
    // similar offerings off for the whole store.
    await page.evaluate(async id => {
        const { state } = await import('/state.js');
        state.stores.all[0].fields['Store Details json'] = JSON.stringify({ catalog: { similarOfferings: 'off' } });
        history.replaceState({}, '', `/item/bandaroke-${id}?full=1`);
        await window.modalUnderTest.showDetailModal(state.records.all.find(record => record.id === id));
    }, KARAOKE);
    await page.locator('.fv-title', { hasText: 'Bandaroke' }).waitFor();
    await facts.getByText('$70 – $95 per guest').waitFor();
    assert.match(await text(page.locator('#modal-item-price')), /^\$70\.00/);
    await page.waitForTimeout(400);
    assert.equal(await page.locator('#modal-similar-offerings').isVisible(), false);
    dialog = await openSettings();
    assert.equal(await dialog.locator('input[type="file"]').count(), 0);
    assert.match(await text(dialog.getByLabel('Similar offerings').locator('option').first()), /Store default: Off/);
    await dialog.getByLabel('Similar offerings').selectOption('expanded');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await page.waitForFunction(() => document.getElementById('modal-similar-offerings-toggle')?.offsetParent);
    assert.deepEqual(posts.at(-1), { itemId: KARAOKE, price: '', similar: 'expanded' });
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    try {
        await Promise.all([
            run(browser, { name: 'computer', options: { viewport: { width: 1280, height: 900 } } }),
            run(browser, { name: 'phone', options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } })
        ]);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });

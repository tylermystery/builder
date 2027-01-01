// 21+ listings stay out of the catalog and can't be opened until someone gives a date of birth.
// Run against a static server on :8889. All data is fixtures.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.AGE_SHOTS;
const STORE = 'recStore111111111', BAR = 'recHostedBar11111', SONGS = 'recKaraoke1111111';

async function run(browser, name, options, act) {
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
    const load = async () => {
        await page.goto('http://localhost:8889/');
        await page.evaluate(async ([STORE, BAR, SONGS]) => {
            document.getElementById('loading-message').hidden = true;
            document.querySelectorAll('link[as="style"]').forEach(link => { link.rel = 'stylesheet'; });
            await import('/chat.js'); // the app's own load order
            const { state } = await import('/state.js');
            const { applyFiltersAndSort } = await import('/filtering.js');
            const item = (id, Name, Description, more) => ({ id, fields: { Name, Description, Price: 40, 'Item Type': 'Bookable Item', Status: 'Available', Stores: [STORE], Categories: 'Food & Drink', ...more } });
            state.stores.all = [{ id: STORE, fields: { Name: 'Shop' } }];
            state.ui.activeShopId = STORE;
            state.records.all = [item('recFood1111111111', 'Food & Drink', 'Catered Meals, Happy Hour, Hosted Bar', { 'Item Type': 'Grouping' }), item(BAR, 'Hosted Bar', 'Bartender to host a bar'), item(SONGS, 'Karaoke', 'Songs at cafés and breweries')];
            const draw = () => applyFiltersAndSort(new Map());
            window.addEventListener('age:passed', draw);
            window.openItem = async id => (await import('/components/modal.js')).showDetailModal(state.records.all.find(record => record.id === id));
            window.addToPlan = id => state.cart.lockedItems.set(id, { quantity: 1 });
            await draw();
        }, [STORE, BAR, SONGS]);
        await page.locator('#catalog-container').getByText('Karaoke').first().waitFor();
    };
    await load();
    const born = async (month, day, year) => { const box = page.getByRole('dialog', { name: 'How old are you?' }); await box.getByLabel('Month').fill(month); await box.getByLabel('Day').fill(day); await box.getByLabel('Year').fill(year); await box.getByRole('button', { name: 'Continue' }).click(); };
    await act({ page, load, born, catalog: page.locator('#catalog-container'), notice: page.locator('#age-notice'), dialog: page.getByRole('dialog', { name: 'How old are you?' }), shot: async step => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${step}.png` }); } });
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    try {
        await Promise.all([
            run(browser, 'adult', { viewport: { width: 1280, height: 850 } }, async ({ page, load, born, catalog, notice, dialog, shot }) => {
                assert.doesNotMatch(await catalog.innerText(), /hosted bar|happy hour|breweries/i);
                await shot('before');
                await notice.getByRole('button').click();
                await born('2', '30', '1990');
                await dialog.getByText('Enter your full date of birth').waitFor();
                await shot('dialog');
                await born('4', '23', '1990');
                await dialog.waitFor({ state: 'detached' });
                await catalog.getByText('Hosted Bar').first().waitFor();
                assert.equal(await notice.isVisible(), false);
                assert.doesNotMatch(await page.evaluate(() => JSON.stringify({ ...localStorage })), /1990/, 'the date is not kept');
                await load();
                await catalog.getByText('Hosted Bar').first().waitFor();
            }),
            run(browser, 'too-young', { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true }, async ({ page, born, catalog, notice, dialog, shot }) => {
                await notice.getByRole('button').click();
                const box = await dialog.boundingBox();
                assert.ok(box.x >= 0 && box.x + box.width <= 360, 'fits on a phone');
                await born('1', '31', String(new Date().getFullYear() - 20));
                await dialog.getByText('You need to be 21 or older.').waitFor();
                await shot('refused');
                assert.equal(await dialog.getByLabel('Year').isVisible(), false, 'no second try with an older date');
                await dialog.getByRole('button', { name: 'Go back' }).click();
                assert.doesNotMatch(await catalog.innerText(), /hosted bar/i);
                const opened = page.evaluate(id => window.openItem(id), BAR);
                await dialog.getByRole('button', { name: 'Go back' }).click();
                assert.equal(await opened, false);
                assert.equal(await page.locator('#detail-modal-overlay.active').count(), 0);
            }),
            run(browser, 'direct-link', { viewport: { width: 1280, height: 850 } }, async ({ page, born }) => {
                const opened = page.evaluate(id => window.openItem(id).then(result => result !== false), BAR);
                await born('4', '23', '1990');
                assert.equal(await opened, true);
                await page.locator('#detail-modal-overlay.active').waitFor();
            }),
            run(browser, 'in-plan', { viewport: { width: 1280, height: 850 } }, async ({ page, dialog }) => {
                await page.evaluate(id => { window.addToPlan(id); return window.openItem(id); }, BAR);
                assert.equal(await dialog.count(), 0, 'what is already in the plan opens as before');
                await page.locator('#detail-modal-overlay.active').waitFor();
            })
        ]);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

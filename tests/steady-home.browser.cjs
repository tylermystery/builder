// Run against any static server on :8889. All reads and writes use fixture data.
// The home page stays put while it loads, asks only for small pictures, and always fills completely.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

const STORE = 'recStore111111111';
const id = (kind, n) => `rec${kind}${String(n).padStart(14 - kind.length, '0')}`;
const ROWS = 12;
const ORIGINAL = 'https://v5.airtableusercontent.com/v3/u/1/2/photo';
const records = Array.from({ length: ROWS }, (_, row) => [
    { id: id('Group', row), fields: { Name: `Row ${row}`, 'Item Type': 'Grouping', Stores: [STORE] } },
    ...[0, 1, 2].map(n => ({ id: id('Item', row * 3 + n), fields: {
        Name: `Item ${row}-${n}`, Description: 'Fun.', Price: 40, 'Pricing Type': 'Flat', 'Item Type': 'Bookable Item', Status: 'Available',
        Categories: `Row ${row}`, Stores: [STORE], 'Media Tags': `tag ${row}-${n}`, 'Curated Images': [{ id: 'att1', url: ORIGINAL, type: 'image/jpeg', filename: 'a.jpg' }]
    } }))
]).flat();
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

async function open(browser, viewport) {
    const page = await (await browser.newContext({ viewport })).newPage();
    const errors = [], originals = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
        window.shifts = [];
        new PerformanceObserver(list => list.getEntries().forEach(entry => { if (!entry.hadRecentInput) window.shifts.push(entry.value); })).observe({ type: 'layout-shift', buffered: true });
    });
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.href.startsWith(ORIGINAL)) { originals.push(url.href); return route.abort(); }
        if (url.hostname !== 'localhost') return route.request().resourceType() === 'script' && route.request().method() === 'GET' ? route.continue() : route.abort();
        if (url.pathname === '/.netlify/images') {
            await new Promise(resolve => setTimeout(resolve, 60));
            return route.fulfill({ contentType: 'image/gif', body: PIXEL });
        }
        if (url.pathname === '/api/airtable-data/Stores') return route.fulfill({ json: { records: [{ id: STORE, fields: { Name: 'Steady Shop', 'Shop Title': 'Steady Shop' } }] } });
        if (url.pathname.startsWith('/api/airtable-data')) return route.fulfill({ json: { records } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ status: 503, json: {} });
        return route.continue();
    });
    await page.goto(`http://localhost:8889/?shopId=${STORE}`, { waitUntil: 'domcontentloaded' });
    return { page, errors, originals };
}
const filled = page => page.waitForFunction(rows => document.querySelectorAll('.grouping-carousel-section').length === rows, ROWS, { timeout: 25000 });

async function steady(browser, name, viewport) {
    const { page, errors, originals } = await open(browser, viewport);
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('main-header')).position), 'fixed', 'the header is in its final place before the app starts');
    await filled(page);
    const shift = await page.evaluate(() => window.shifts.reduce((sum, value) => sum + value, 0));
    assert.ok(shift < 0.1, `layout shift on ${name} is ${shift.toFixed(3)}`);
    assert.deepEqual(originals, [], 'full-size originals are not downloaded');
    assert.deepEqual(errors, []);
    await page.context().close();
    console.log(`steady on ${name}: ok (${shift.toFixed(3)})`);
}

// Newer data, or a new sort order, can arrive while the rows are still being drawn.
async function interrupted(browser) {
    const { page, errors } = await open(browser, { width: 1280, height: 900 });
    await page.locator('.grouping-carousel-section').first().waitFor({ timeout: 25000 });
    await page.evaluate(() => {
        const sort = document.getElementById('sort-by');
        sort.value = 'name-asc';
        sort.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await filled(page);
    assert.deepEqual(errors, []);
    await page.context().close();
    console.log('a redraw part-way still shows every row: ok');
}

(async () => {
    const browser = await chromium.launch();
    try {
        await steady(browser, 'a phone', { width: 412, height: 823 });
        await steady(browser, 'a computer', { width: 1280, height: 900 });
        await interrupted(browser);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

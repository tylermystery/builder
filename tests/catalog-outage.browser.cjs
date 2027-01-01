// Run against any static server on :8889. All reads and writes use fixture data.
// Airtable is down and this is a first visit: the whole app starts from the server's backup.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

const STORE = 'recStore111111111';
const backup = {
    items: [{ id: 'recItem1111111111', fields: { Name: 'Saved Fort Battle', Description: 'From the backup.', Price: 40, 'Pricing Type': 'Flat', 'Item Type': 'Bookable Item', Status: 'Available', Stores: [STORE] } }],
    stores: [{ id: STORE, fields: { Name: 'Saved Shop', 'Shop Title': 'Saved Shop' } }], backupTimestamp: Date.now() - 36e5, backupAge: 36e5
};

async function run(browser, name, down, saved) {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    const errors = [];
    let asked = 0;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.request().resourceType() === 'script' && route.request().method() === 'GET' ? route.continue() : route.abort();
        if (url.pathname.startsWith('/api/airtable-data')) return down(route);
        if (url.pathname === '/api/catalog-backup') { asked += 1; return saved ? route.fulfill({ json: backup }) : route.fulfill({ status: 404, json: {} }); }
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ status: 503, json: {} });
        return route.continue();
    });
    await page.goto(`http://localhost:8889/?shopId=${STORE}`, { waitUntil: 'domcontentloaded' });
    if (saved) {
        await page.getByText('Saved Fort Battle').first().waitFor({ timeout: 25000 });
        await page.getByText('Showing a saved copy of the catalog').waitFor();
        assert.equal(asked, 1, 'one request serves the items and the stores');
    } else await page.getByText('Unable to Load Catalog').waitFor({ timeout: 25000 });
    assert.deepEqual(errors, []);
    await page.context().close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    try {
        await Promise.all([
            run(browser, 'answers with an error', route => route.fulfill({ status: 502, json: { error: 'down' } }), true),
            run(browser, 'does not answer', route => route.abort(), true),
            run(browser, 'no backup either', route => route.fulfill({ status: 502, json: {} }), false)
        ]);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

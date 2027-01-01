// Run against any static server on :8889. All reads and writes use fixture data.
// Finished events leave the store's rows, categories and search, but not their link or the visitor's
// RSVPs; and the dashboard's "Needs attention" list marks items as fine and takes it back.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

const id = name => `rec${name.padEnd(14, '0')}`;
const [SHOP, ME] = [id('Shop'), id('Me')];
const event = (key, Name, fields) => ({ id: id(key), fields: { Name, Description: 'A fixture party.', 'Item Type': 'Event', Status: 'Available', Categories: 'Events', Stores: [SHOP], RSVPs: [ME], ...fields } });
const items = [
    event('Old', 'Makers Party Old', { Date: '2020-07-19' }), event('Next', 'Makers Party Next', { Date: '2099-07-19' }), event('Weekly', 'Makers Party Weekly'),
    { id: id('Tacos'), fields: { Name: 'Taco Party', Price: 20, 'Item Type': 'Bookable Item', Status: 'Available', Categories: 'Food', Date: '2020-01-01', Stores: [SHOP] } }
];
const token = `x.${Buffer.from(JSON.stringify({ userId: ME, name: 'Me', email: 'me@example.com', exp: 4102444800 })).toString('base64url')}.x`;

async function open(browser, address) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.addInitScript(value => localStorage.setItem('jwt', value), token);
    const page = await context.newPage();
    page.errors = [];
    page.on('pageerror', error => page.errors.push(error.message));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (!/^\/(api|\.netlify)\//.test(url.pathname)) return url.pathname.startsWith('/item/') ? route.fulfill({ contentType: 'text/html', body: require('node:fs').readFileSync(`${__dirname}/../index.html`, 'utf8') }) : route.continue();
        const table = url.pathname.split('/')[3];
        let json = {};
        if (url.pathname.startsWith('/api/airtable-data/')) json = { records: table === 'Stores' ? [{ id: SHOP, fields: { Name: 'Union Works' } }] : table.startsWith('tbl') && !url.searchParams.get('filterByFormula') ? items : [] };
        return route.fulfill({ json }).catch(() => {});
    });
    await page.goto(`http://localhost:8889${address}`);
    return page;
}
const names = page => page.evaluate(() => [...new Set([...document.querySelectorAll('#catalog-container [data-record-id]')].map(card => card.textContent.match(/Makers Party \w+|Taco Party/)?.[0]).filter(Boolean))].sort());
const wait = (page, text) => page.locator('#catalog-container').getByText(text).first().waitFor({ state: 'attached', timeout: 25000 });

async function store(browser) {
    const on = ['Makers Party Next', 'Makers Party Weekly'];
    for (const [address, expected] of [['', [...on, 'Taco Party']], ['&category=events', on], ['&view=rsvp-events', ['Makers Party Next', 'Makers Party Old', 'Makers Party Weekly']]]) {
        const page = await open(browser, `/?shopId=${SHOP}${address}`);
        await wait(page, 'Makers Party Weekly');
        await page.waitForTimeout(600);
        assert.deepEqual(await names(page), expected, address || 'home');
        if (!address) {
            await page.locator('#name-filter').evaluate(box => { box.value = 'makers'; box.dispatchEvent(new Event('input', { bubbles: true })); });
            await page.waitForTimeout(1500);
            assert.deepEqual(await names(page), on, 'search');
        }
        assert.deepEqual(page.errors, []);
        await page.context().close();
    }
    const page = await open(browser, `/?shopId=${SHOP}&openItem=${id('Old')}`);
    await page.locator('#detail-modal-overlay').getByText('Makers Party Old').first().waitFor({ timeout: 25000 });
    await page.context().close();
}

async function dashboard(browser) {
    for (const canEdit of [true, false]) {
        const page = await browser.newPage();
        const saved = [];
        let fails = false;
        await page.route('**/attention-page', route => route.fulfill({ contentType: 'text/html', body: '<div id="s"></div>' }));
        await page.route('**/api/catalog-attention*', route => {
            if (route.request().method() === 'POST') {
                if (fails) return route.fulfill({ status: 503, json: { error: 'Try again in a moment.' } });
                saved.push(route.request().postDataJSON());
                return route.fulfill({ json: { fine: saved.at(-1).fine } });
            }
            return route.fulfill({ json: { canEdit, checked: 40, unchecked: 0,
                items: [{ key: 'recA', name: 'No <b>Extras</b> Needed', type: 'Bookable Item', problems: ['price', 'photo'], fine: [] }, { key: 'recB', name: 'Town Hall', type: 'Event', planId: 'recP', problems: ['date'], fine: ['date'] }],
                finished: [{ key: 'recC', name: 'Makers Fest', type: 'Event', date: '2026-07-19', planId: 'recQ', problems: [], fine: [] }] } });
        });
        await page.goto('http://localhost:8889/attention-page');
        await page.evaluate(async () => (await import('/components/catalogAttention.js')).mountCatalogAttention(document.getElementById('s'), { storeId: 'recS' }));
        const text = value => page.getByText(value);
        await text('1 of 40 items could use a look.').waitFor();
        assert.equal(await page.locator('b').count(), 0, 'names are text');
        await text('Finished events (1)').click();
        await text('Jul 19, 2026').waitFor();
        assert.equal(await page.getByRole('link', { name: 'Open plan: Makers Fest' }).getAttribute('href'), '/?session=recQ');
        if (!canEdit) {
            assert.equal(await page.getByRole('button', { name: /fine|again:/ }).count(), 0);
            await text('on the live site only').waitFor();
            await page.close();
            continue;
        }
        await text('No price (1)').click();
        const fine = page.getByRole('button', { name: /is fine with this: No price/ });
        fails = true;
        await fine.click();
        await text('Try again in a moment.').waitFor();
        fails = false;
        await fine.click();
        await text('Marked as fine (2)').waitFor();
        assert.equal(await text('No price (1)').count(), 0);
        await text('1 of 40').waitFor(); // its photo is still missing
        await text('No photo (1)').click();
        await page.getByRole('button', { name: /is fine with this: No photo/ }).click();
        await text('Nothing needs attention among 40 items.').waitFor();
        await text('Marked as fine (3)').click();
        await page.getByRole('button', { name: 'List Town Hall again: Event without a date' }).click();
        await text('Event without a date (1)').waitFor();
        assert.deepEqual(saved.map(({ itemId, problem, fine: value }) => [itemId, problem, value]), [['recA', 'price', true], ['recA', 'photo', true], ['recB', 'date', false]]);
        await page.close();
    }
}

(async () => {
    const browser = await chromium.launch();
    try {
        await Promise.all([store(browser), dashboard(browser)]);
        console.log('finished events and needs attention: ok');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

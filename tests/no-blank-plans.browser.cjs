// Run against any static server on :8889. All reads and writes use fixture data.
// Looking around saves no plan. The first thing worth keeping saves one, exactly once.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

const STORE = 'recStore111111111';
const PLAN = 'recPlan1111111111';
const record = (id, fields) => ({ id, fields: { Stores: [STORE], ...fields } });
const records = [
    record('recGroup111111111', { Name: 'Games', 'Item Type': 'Grouping' }),
    ...[1, 2].map(n => record(`recItem111111111${n}`, { Name: `Fort Battle ${n}`, Description: 'Fun.', Price: 40, 'Pricing Type': 'Flat', 'Item Type': 'Bookable Item', Status: 'Available', Categories: 'Games' }))
];

async function open(browser, query = '') {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    const errors = [], writes = [];
    let plan = null;
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    await page.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url()), method = request.method();
        const own = url.hostname === 'localhost';
        if (!own && url.hostname !== 'api.airtable.com') return request.resourceType() === 'script' && method === 'GET' ? route.continue() : route.abort();
        const table = url.pathname.split('/').find(part => ['Sessions', 'Messages', 'Tasks', 'Stores'].includes(part));
        if (url.pathname === '/api/plan-write') {
            const { table, data: body } = JSON.parse(request.postData());
            writes.push({ method, table, body });
            await new Promise(resolve => setTimeout(resolve, 150));
            const fields = body.records?.[0].fields || body.fields;
            if (table === 'Sessions') plan = { id: PLAN, fields: { ...plan?.fields, ...fields } };
            const answer = table === 'Sessions' ? plan : { id: `recNew${String(writes.length).padStart(11, '0')}`, fields };
            return route.fulfill({ json: body.records ? { records: [answer] } : answer });
        }
        if (table === 'Stores') return route.fulfill({ json: { records: [{ id: STORE, fields: { Name: 'Draft Shop', 'Shop Title': 'Draft Shop' } }] } });
        if (table === 'Sessions') return plan ? route.fulfill({ json: plan }) : route.fulfill({ status: 404, json: {} });
        if (table) return route.fulfill({ json: { records: [] } });
        if (url.pathname.startsWith('/api/airtable-data')) return route.fulfill({ json: { records } });
        if (!own || url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ status: 503, json: {} });
        return route.continue();
    });
    await page.goto(`http://localhost:8889/?shopId=${STORE}${query}`, { waitUntil: 'domcontentloaded' });
    await page.locator('.event-card').first().waitFor({ timeout: 25000 });
    await page.waitForFunction(() => document.documentElement.classList.contains('app-booting') === false, null, { timeout: 25000 });
    await page.waitForTimeout(800);
    const saves = (method = 'POST') => writes.filter(write => write.table === 'Sessions' && write.method === method);
    const finish = async name => { assert.deepEqual(errors, []); await page.context().close(); console.log(`${name}: ok`); };
    return { page, writes, saves, finish, saved: () => page.waitForFunction(id => new URLSearchParams(location.search).get('session') === id, PLAN, { timeout: 10000 }) };
}
const keepName = page => page.locator('.guest-name-keep-btn').click();
const add = page => page.locator('.event-card .add-to-plan-btn, .event-card .card-action-btn:has-text("Add to")').first().click();

const checks = {
    async 'looking around saves nothing'({ page, writes }) {
        await page.locator('.event-card h3').first().click();
        await page.locator('#detail-modal-overlay.active').waitFor();
        await page.waitForTimeout(400);
        await page.locator('#modal-close-btn').click();
        await page.locator('#chat-toggle-button').click();
        await page.getByText('No messages in this').waitFor();
        await page.fill('#name-filter', 'Fort');
        await page.waitForTimeout(2500);
        assert.equal(await page.evaluate(() => new URLSearchParams(location.search).get('session')), null);
        assert.deepEqual(writes, []);
    },
    async 'adding an item saves one plan and keeps the address'({ page, saves, saved }) {
        await add(page);
        await keepName(page);
        await saved();
        await page.waitForTimeout(2500);
        assert.equal(saves().length, 1);
        assert.match(JSON.stringify(saves()[0].body), /recItem111111111/);
        assert.equal(new URL(page.url()).searchParams.get('category'), 'games');
    },
    async 'naming the plan saves it'({ page, saves, saved }) {
        const field = page.locator('#header-event-name');
        await field.click();
        await field.pressSequentially('Summer party at the lake house', { delay: 20 });
        await field.press('Tab'); // it is taken when the field is left
        await saved();
        assert.equal(await field.inputValue(), 'Summer party at the lake house');
        assert.equal(saves().length, 1);
        assert.match(JSON.stringify((saves('PATCH').at(-1) || saves()[0]).body), /Summer party at the lake house/);
    },
    async 'the first chat message saves the plan, then the message'({ page, writes, saves, saved }) {
        await page.locator('#chat-toggle-button').click();
        await page.locator('#ucp-message-input').click();
        await keepName(page);
        assert.equal(writes.length, 0, 'opening the chat is only looking');
        await page.locator('#ucp-message-input').fill('Who is in?');
        await page.locator('#ucp-message-input').press('Enter');
        await saved();
        await page.waitForTimeout(2000);
        assert.equal(saves().length, 1);
        assert.match(JSON.stringify(writes.filter(write => write.table === 'Messages').map(write => write.body)), /Who is in\?/);
    },
    async 'the plan view of a draft: details save it and another open editor stays'({ page, writes, saves, saved }) {
        await page.evaluate(() => { const url = new URL(location.href); url.searchParams.set('view', 'present'); history.pushState({}, '', url); dispatchEvent(new PopStateEvent('popstate')); });
        await page.locator('[data-opens="about"]').click();
        await page.locator('#summary-event-notes .event-edit-btn, [data-edit="goals"]').first().waitFor();
        assert.equal(writes.length, 0, 'the plan view alone saves nothing');
        const [notes, day] = [page.locator('.event-edit-btn').nth(1), page.locator('.event-edit-btn').nth(0)];
        await notes.click();
        await day.click();
        await page.locator('input[name="day"]').fill('2027-08-14');
        await page.locator('form:has(input[name="day"]) button[type="submit"]').click();
        await saved();
        await page.waitForTimeout(600);
        assert.equal(saves().length, 1);
        assert.equal(new URL(page.url()).searchParams.get('view'), 'present');
        assert.equal(await page.locator('.event-editor-message').count(), 1, 'the description is still being edited');
    },
    async 'choosing from the share menu saves the draft'({ page, saves, saved }) {
        await page.locator('#share-menu-btn').click();
        await page.waitForTimeout(300);
        assert.equal(saves().length, 0, 'opening the menu is only looking');
        await page.locator('#share-copy-link-btn').click();
        await saved();
        assert.equal(saves().length, 1);
    }
};

(async () => {
    const browser = await chromium.launch();
    try {
        const results = await Promise.allSettled(Object.entries(checks).map(async ([name, check]) => {
            const it = await open(browser, name.includes('address') ? '&category=games' : '');
            try { await check(it); } catch (error) { await it.page.screenshot({ path: `/tmp/blank-${name.slice(0, 8)}.png` }); error.message = `${name}: ${error.message}`; throw error; }
            await it.finish(name);
        }));
        const failed = results.filter(result => result.status === 'rejected');
        for (const { reason } of failed) console.error(reason);
        if (failed.length) process.exitCode = 1;
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

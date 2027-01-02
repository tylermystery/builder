// The card that asks how often to email someone. Run against a static server on :8889; all data is fixtures.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const SHOTS = process.env.UPDATES_SHOTS;

async function run(browser, name, { viewport, dark = false, ask = true, fail = false }, act) {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(6000);
    const errors = [], calls = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html data-theme="${dark ? 'dark' : 'light'}"><head>${dark ? '<link rel="stylesheet" href="/css/dark/index.css">' : ''}</head><body style="font-family:sans-serif"></body></html>` });
        if (url.pathname === '/api/email-updates') {
            const body = route.request().postDataJSON();
            calls.push(body);
            if (body && fail) return route.fulfill({ status: 503, json: { error: 'That couldn’t be saved.' } });
            return route.fulfill({ json: body ? { frequency: body.choice } : { ask, frequency: 'Real-Time' } });
        }
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    const write = () => page.evaluate(async () => {
        const { state } = await import('/state.js');
        localStorage.setItem('jwt', 'x');
        state.session.user = { id: 'recA', isAuthenticated: true };
        await (await import('/components/emailUpdatesPrompt.js')).askAboutEmailUpdates();
    });
    await write();
    const card = page.locator('.email-updates-card');
    if (SHOTS && ask) await page.screenshot({ path: `${SHOTS}/${name}.png` });
    await act({ page, card, calls, write });
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    const phone = { width: 360, height: 640 }, desktop = { width: 1280, height: 800 };
    try {
        await Promise.all([
            run(browser, 'choose', { viewport: phone }, async ({ card, calls, write }) => {
                const box = await card.boundingBox();
                assert.ok(box.x >= 0 && box.x + box.width <= 360 && box.y + box.height <= 640, 'fits on a phone');
                await card.getByText('Now: Every message, right away.').waitFor();
                await card.getByRole('button', { name: /the rest daily/ }).click();
                await card.getByText('Saved: Mentions right away, the rest daily.').waitFor();
                await card.waitFor({ state: 'detached' });
                await write();
                assert.equal(await card.count(), 0, 'asked once');
                assert.deepEqual(calls, [null, { choice: 'Digest' }]);
            }),
            run(browser, 'close-dark', { viewport: desktop, dark: true }, async ({ page, card, calls }) => {
                assert.notEqual(await card.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
                await page.getByRole('button', { name: 'Keep the current setting' }).click();
                await card.waitFor({ state: 'detached' });
                await page.waitForTimeout(200);
                assert.deepEqual(calls, [null, { later: true }]);
            }),
            run(browser, 'not-asked', { viewport: desktop, ask: false }, async ({ card }) => { assert.equal(await card.count(), 0); }),
            run(browser, 'failed', { viewport: desktop, fail: true }, async ({ card }) => {
                await card.getByRole('button', { name: /^In the app only/ }).click();
                await card.getByText('That couldn’t be saved.').waitFor();
                assert.ok(await card.getByRole('button', { name: /^In the app only/ }).isEnabled());
            })
        ]);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

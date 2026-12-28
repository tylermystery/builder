// Run against Netlify dev (or any static server) on :8889. Nothing is written: only GET is allowed.
// The Auto / Light / Dark control, following the device, and remembering the choice.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const BASE = 'http://localhost:8889';

(async () => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const open = async (colorScheme, path = '/privacy-policy.html') => {
        const context = await browser.newContext({ colorScheme });
        const requests = [];
        context.on('request', request => requests.push(new URL(request.url()).pathname));
        await context.route('**/*', route => (route.request().method() === 'GET' ? route.continue() : route.abort()));
        const page = await context.newPage();
        await page.goto(BASE + path);
        return { context, page, requests };
    };
    const theme = page => page.evaluate(() => document.documentElement.dataset.theme || 'light');
    const isTheme = (page, want) => page.waitForFunction(value => (document.documentElement.dataset.theme || 'light') === value, want);
    const picked = page => page.locator('[data-theme-choice]:checked').first().inputValue();
    const pick = (page, value) => page.locator(`[data-theme-choice][value="${value}"]`).first().check();

    // A light device gets the light site and never downloads the dark colours.
    const light = await open('light');
    assert.equal(await theme(light.page), 'light');
    assert.equal(await picked(light.page), 'auto');
    assert.ok(!light.requests.some(path => path.startsWith('/css/dark/')));

    // The device changing its mind is followed at once; a choice is not.
    await light.page.emulateMedia({ colorScheme: 'dark' });
    await isTheme(light.page, 'dark');
    await light.page.emulateMedia({ colorScheme: 'light' });
    await isTheme(light.page, 'light');
    await pick(light.page, 'dark');
    await isTheme(light.page, 'dark');
    await light.page.emulateMedia({ colorScheme: 'dark' });
    await light.page.emulateMedia({ colorScheme: 'light' });
    assert.equal(await theme(light.page), 'dark');

    // Remembered on other pages, and other open tabs follow.
    const second = await light.context.newPage();
    await second.goto(`${BASE}/terms-of-service.html`);
    assert.equal(await theme(second), 'dark');
    assert.equal(await picked(second), 'dark');
    await pick(second, 'light');
    await isTheme(second, 'light');
    await isTheme(light.page, 'light');

    // A dark device: dark before the first paint, light if asked.
    const dark = await open('dark');
    assert.equal(await theme(dark.page), 'dark');
    assert.equal(await dark.page.locator('meta[name="theme-color"]').getAttribute('content'), '#16181c');
    await pick(dark.page, 'light');
    await isTheme(dark.page, 'light');
    assert.equal(await dark.page.locator('meta[name="theme-color"]').getAttribute('content'), '#007bff');

    // Arrow keys move the choice.
    await dark.page.locator('[data-theme-choice]:checked').focus();
    await dark.page.keyboard.press('ArrowRight');
    await isTheme(dark.page, 'dark');
    assert.equal(await picked(dark.page), 'dark');

    // Printing stays light.
    await dark.page.emulateMedia({ media: 'print' });
    assert.equal(await dark.page.locator('.container').first().evaluate(e => getComputedStyle(e).backgroundColor), 'rgba(255, 255, 255, 0.98)');

    await browser.close();
    console.log('dark theme: ok');
})().catch(error => { console.error(error); process.exit(1); });

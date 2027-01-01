// The page for getting chats by text. Run against a static server on :8889; the API is a stand-in.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const SHOTS = process.env.TEXT_SHOTS;

async function run(browser, name, { width = 360, dark = false, signedIn = true, state = { phone: null, on: false, stopped: false, approved: false }, reply }, act) {
    const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: dark ? 'dark' : 'light' });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [], calls = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(([on, theme]) => { if (on) localStorage.setItem('jwt', 'x'); if (theme) localStorage.setItem('theme', 'dark'); }, [signedIn, dark]);
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname !== '/api/phone-texts') return route.continue();
        const body = route.request().postDataJSON();
        calls.push(body);
        if (!body) return route.fulfill({ json: state });
        const { status = 200, ...json } = reply(body);
        return route.fulfill({ status, json });
    });
    await page.goto('http://localhost:8889/text-updates.html');
    await act({ page, calls, shot: step => SHOTS && page.screenshot({ path: `${SHOTS}/${name}-${step}.png`, fullPage: true }) });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off the side');
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    const on = { phone: '(•••) •••-0123', on: true, stopped: false, approved: false };
    try {
        await Promise.all([
            run(browser, 'signed-out', { signedIn: false, width: 1280 }, async ({ page, calls, shot }) => {
                await page.getByLabel('Mobile number').waitFor();
                const box = page.getByRole('checkbox', { name: /I agree to receive text messages from WTFun/ });
                assert.equal(await box.isChecked(), false);
                assert.equal(await page.getByRole('link', { name: 'Sign in to get texts' }).getAttribute('href'), '/?view=account');
                assert.equal(await page.getByRole('button', { name: 'Text me a code' }).isVisible(), false);
                assert.deepEqual(calls, []);
                await shot('page');
            }),
            run(browser, 'sign-up', { reply: body => body.action === 'start' ? { sent: true } : body.action === 'confirm' ? body.code === '123456' ? on : { status: 400, error: 'That isn’t the code we sent.' } : { ...on, on: body.action === 'on' } }, async ({ page, calls, shot }) => {
                await page.getByLabel('Mobile number').fill('(206) 555-0123');
                const born = async year => { await page.getByLabel('Month').fill('4'); await page.getByLabel('Day', { exact: true }).fill('23'); await page.getByLabel('Year').fill(year); };
                await page.getByRole('button', { name: 'Text me a code' }).click();
                await page.getByText('Enter your full date of birth').waitFor();
                await born('1990');
                await page.getByRole('button', { name: 'Text me a code' }).click();
                await page.getByText('Tick the box to agree to texts first.').waitFor();
                assert.equal(calls.length, 1, 'nothing is sent without consent');
                await page.getByRole('checkbox').check();
                await shot('form');
                await page.getByRole('button', { name: 'Text me a code' }).click();
                await page.getByText('Code sent.').waitFor();
                await page.getByLabel(/6-digit code/).fill('000000');
                await page.getByRole('button', { name: 'Confirm my number' }).click();
                await page.getByText('That isn’t the code we sent.').waitFor();
                await shot('code');
                await page.getByLabel(/6-digit code/).fill('123456');
                await page.keyboard.press('Enter');
                await page.getByText('Texts are on for (•••) •••-0123').waitFor();
                await page.getByText('chats keep coming by email').waitFor();
                await shot('on');
                await page.getByRole('button', { name: 'Turn texts off' }).click();
                await page.getByText('Texts are off for').waitFor();
                assert.equal(await page.getByRole('checkbox').isChecked(), false, 'consent is asked again');
                await page.getByRole('checkbox').check();
                await page.getByRole('button', { name: 'Turn texts on' }).click();
                await page.getByText('Texts are on for').waitFor();
                assert.deepEqual(calls.slice(1).map(body => body.action), ['start', 'confirm', 'confirm', 'off', 'on']);
            }),
            run(browser, 'too-young', { reply: () => ({}) }, async ({ page, calls }) => {
                await page.getByLabel('Mobile number').fill('(206) 555-0123');
                await page.getByRole('checkbox').check();
                for (const year of [String(new Date().getFullYear() - 20), '1990']) { // a second, older date changes nothing
                    await page.getByLabel('Month').fill('1'); await page.getByLabel('Day', { exact: true }).fill('31'); await page.getByLabel('Year').fill(year);
                    await page.getByRole('button', { name: 'Text me a code' }).click();
                    await page.getByText('You need to be 21 or older to get texts.').waitFor();
                }
                assert.deepEqual(calls, [null]);
            }),
            run(browser, 'dark', { dark: true, state: { ...on, on: false, stopped: true, approved: true } }, async ({ page, shot }) => {
                await page.getByText('You replied STOP.').waitFor();
                assert.equal(await page.getByRole('button', { name: 'Turn texts off' }).isVisible(), false);
                assert.equal(await page.locator('#phone-form').isVisible(), false);
                await shot('stopped');
            }),
            run(browser, 'expired', { state: { ...on } , reply: () => ({ status: 401, error: 'Sign in to get texts.' }) }, async ({ page }) => {
                await page.getByRole('button', { name: 'Remove my number' }).click();
                await page.getByRole('link', { name: 'Sign in to get texts' }).waitFor();
            })
        ]);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

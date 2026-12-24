// The account window and sign-in screen. Run against a static server on :8889; all data is fixtures.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.ACCOUNT_SHOTS;

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (userId, name, email) => `${encode({ alg: 'none' })}.${encode({ userId, name, email, exp: 9999999999 })}.x`;
const PHONE = { width: 360, height: 780 };
const DESKTOP = { width: 1280, height: 900 };

async function open(browser, name, { viewport = PHONE, signedIn = true, publisher = false, passkey = false, others = true, profile = {}, failSaves = false } = {}) {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(6000);
    const errors = [];
    const saves = [];
    page.on('pageerror', error => errors.push(error.message));
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const saved = { name: 'Pat Doe', notificationFrequency: 'Digest', ...profile };
    await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/api/update-user-prefs') {
            if (request.method() === 'GET') return route.fulfill({ json: { user: saved } });
            const { action, frequency, name: newName } = request.postDataJSON();
            saves.push(request.postDataJSON());
            assert.equal(action, 'update-prefs');
            if (failSaves) return route.fulfill({ status: 500, json: { error: 'Could not save that.' } });
            if (frequency) saved.notificationFrequency = frequency;
            if (newName) saved.name = newName;
            return route.fulfill({ json: { user: saved, ...(newName && { token: token('recA', newName, 'pat@example.test') }) } });
        }
        if (/^\/(api|\.netlify)\//.test(url.pathname)) return route.fulfill({ json: { records: [] } });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ({ signedIn, publisher, passkey, others, tokens }) => {
        document.getElementById('loading-message').hidden = true;
        document.getElementById('boot-skeleton')?.remove();
        document.documentElement.classList.remove('app-booting');
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        window.PublicKeyCredential = Object.assign(function () {}, { isUserVerifyingPlatformAuthenticatorAvailable: async () => true });
        if (passkey) localStorage.setItem('passkeyEmails', '["pat@example.test"]');
        const { rememberAccount } = await import('/utils/signInAccounts.js');
        if (others) rememberAccount({ id: 'recB', name: 'Sam Shop', email: 'sam@shop.test', token: tokens.b });
        if (signedIn) localStorage.setItem('jwt', tokens.a);
        await import('/chat.js');
        const { state } = await import('/state.js');
        const auth = await import('/auth.js');
        const ui = await import('/ui.js');
        state.stores.all = [{ id: 'recShop', fields: { Name: 'Shop', CartLabels: '{"planTitle":"Trip"}', PublishPermission: publisher ? ['recA'] : [] } }];
        state.ui.activeShopId = 'recShop';
        // As after a page reload: the token restores who is signed in, but not their settings.
        if (signedIn) Object.assign(state.session.user, { id: 'recA', name: 'Pat Doe', email: 'pat@example.test', isAuthenticated: true });
        ui.applyCartLabels({ planTitle: 'Trip' });
        auth.setupAuthEventListeners();
        await auth.initializeBiometricAuth();
        auth.updateUserProfileIcon();
        auth.showUserModal();
    }, { signedIn, publisher, passkey, others, tokens: { a: token('recA', 'Pat Doe', 'pat@example.test'), b: token('recB', 'Sam Shop', 'sam@shop.test') } });
    const modal = page.locator('.account-modal');
    await page.waitForTimeout(400);
    const fits = await modal.evaluate(el => el.scrollWidth <= el.clientWidth);
    assert.ok(fits, `${name}: nothing overflows sideways`);
    assert.doesNotMatch(await modal.innerText(), /\bplans?\b/i);
    return { page, modal, saves, shot: async label => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}${label ? `-${label}` : ''}.png` }); },
        done: async () => { assert.deepEqual(errors, []); await page.close(); console.log(`${name}: ok`); } };
}

const scenarios = {
    async settings(browser, name) {
        const { page, modal, saves, shot, done } = await open(browser, name, { publisher: true });
        const updates = page.getByLabel('Email updates');
        assert.equal(await updates.inputValue(), 'Digest', 'the saved choice survives a reload');
        await page.getByRole('link', { name: 'Store dashboard' }).waitFor();
        assert.doesNotMatch(await modal.innerText(), /Save|Groups|Sam Shop/);
        await shot();
        await updates.selectOption('Real-Time');
        await modal.getByText('Email updates saved.').waitFor();
        assert.deepEqual(saves, [{ action: 'update-prefs', frequency: 'Real-Time' }]);

        await page.getByText('Switch account').click();
        await modal.getByRole('button', { name: /Switch to Sam Shop/ }).waitFor();
        assert.equal(await modal.locator('#account-switcher-list li').count(), 1, 'the current account is not repeated');
        await shot('switch');

        await page.getByRole('button', { name: 'Edit your name' }).click();
        await page.locator('#edit-name-input').fill('Zoe Doe');
        await shot('name');
        await page.keyboard.press('Enter');
        await modal.getByText('Name saved.').waitFor();
        assert.equal(await page.locator('#profile-name').innerText(), 'Zoe Doe');
        assert.equal(await page.locator('#user-profile-button').textContent(), 'Z');
        assert.equal(await page.evaluate(() => JSON.parse(atob(localStorage.getItem('jwt').split('.')[1])).name), 'Zoe Doe');

        await page.getByRole('button', { name: 'Edit your name' }).click();
        await page.keyboard.press('Escape');
        assert.ok(await page.locator('#profile-name').isVisible(), 'Escape cancels the edit first');
        await page.keyboard.press('Escape');
        await modal.waitFor({ state: 'hidden' });
        await done();
    },
    async 'never-chose'(browser, name) {
        const { page, modal, shot, done } = await open(browser, name, { viewport: DESKTOP, profile: { notificationFrequency: null }, passkey: true });
        assert.equal(await page.getByLabel('Email updates').inputValue(), '');
        await modal.getByText('Off for now. Want to hear about chat and changes on your trips?').waitFor();
        await modal.getByText('On for this device').waitFor();
        await shot();
        await done();
    },
    async 'failed-save'(browser, name) {
        const { page, modal, done } = await open(browser, name, { failSaves: true });
        await page.getByLabel('Email updates').selectOption('None');
        await modal.getByText('Could not save that.').waitFor();
        assert.equal(await page.getByLabel('Email updates').inputValue(), 'Digest', 'goes back to what is saved');
        await done();
    },
    async 'sign-in'(browser, name) {
        const { page, modal, shot, done } = await open(browser, name, { signedIn: false, others: false });
        assert.ok(await page.getByLabel('Email', { exact: true }).isVisible());
        assert.ok(!await page.locator('#signin-divider').isVisible());
        assert.ok(!await page.locator('#biometric-login-btn').isVisible(), 'no passkey was set up here');
        await modal.getByRole('link', { name: 'Privacy Policy' }).waitFor();
        await shot();
        await done();
    },
    async 'sign-in-returning'(browser, name) {
        const { page, modal, shot, done } = await open(browser, name, { signedIn: false, passkey: true });
        const top = async selector => (await page.locator(selector).boundingBox()).y;
        assert.ok(await top('#biometric-login-btn') < await top('#signin-divider'));
        assert.ok(await top('#signin-divider') < await top('#signin-email'));
        await modal.getByRole('button', { name: /Switch to Sam Shop/ }).waitFor();
        await shot();
        await page.evaluate(async () => {
            localStorage.setItem('wtf.pendingEmailSignIn', JSON.stringify({ email: 'pat@example.test', channelId: 'a'.repeat(24), pollKey: 'k', startedAt: Date.now(), at: Date.now(), expiresAt: new Date(Date.now() + 6e5).toISOString() }));
            (await import('/auth.js')).showUserModal();
        });
        await page.getByLabel('6-digit code').waitFor();
        assert.ok(!await page.locator('#biometric-login-btn').isVisible(), 'the code step shows only the code');
        await shot('code');
        await done();
    },
};

(async () => {
    const browser = await chromium.launch();
    try {
        const results = await Promise.allSettled(Object.entries(scenarios).map(([name, run]) => run(browser, name)));
        const failed = results.filter(r => r.status === 'rejected');
        failed.forEach(r => console.error(r.reason));
        process.exitCode = failed.length ? 1 : 0;
    } finally { await browser.close(); }
})();

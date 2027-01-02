// The account window and sign-in screen. Run against a static server on :8889; all data is fixtures.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.ACCOUNT_SHOTS;

// The header is hidden behind the account window, so read what its icon is set to show.
const headerIcon = page => page.locator('#user-profile-button').evaluate(button => [...button.children]
    .filter(child => getComputedStyle(child).display !== 'none').map(child => child.tagName === 'IMG' ? 'photo' : child.textContent).join());

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (userId, name, email) => `${encode({ alg: 'none' })}.${encode({ userId, name, email, exp: 9999999999 })}.x`;
const PHONE = { width: 360, height: 780 };
const DESKTOP = { width: 1280, height: 900 };

async function open(browser, name, { viewport = PHONE, signedIn = true, photo = false, publisher = false, passkey = false, others = true, profile = {}, failSaves = false, deletion = null, platform = false } = {}) {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(6000);
    const errors = [];
    const saves = [];
    const photos = [];
    let picture = null;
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
        if (url.pathname === '/api/profile-photos') {
            if (request.method() === 'GET') return route.fulfill({ json: { photos: { recA: photo ? '/api/profile-photos/recA?v=1' : null } } });
            assert.match(request.headers().authorization, /^Bearer /);
            if (failSaves) return route.fulfill({ status: 503, json: { error: 'Your picture could not be saved.' } });
            if (request.method() === 'PUT') picture = request.postDataBuffer();
            photos.push({ method: request.method(), type: request.headers()['content-type'], bytes: picture });
            return route.fulfill({ json: { photo: request.method() === 'PUT' ? '/api/profile-photos/recA?v=2' : null } });
        }
        if (url.pathname === '/api/wtf-platform') return route.fulfill({ json: { statuses: {}, links: [], isWtfPublisher: platform } });
        if (url.pathname === '/api/account-deletion') return route.fulfill({ json: deletion(request.method() === 'POST' ? request.postDataJSON() : { action: url.searchParams.get('view') }) });
        if (url.pathname === '/api/profile-photos/recA') return picture ? route.fulfill({ contentType: 'image/jpeg', body: picture }) : route.fulfill({ status: 404, json: {} });
        if (url.pathname === '/api/my-calendar') return route.fulfill({ status: 503, json: { error: 'Not now.' } });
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
    return { page, modal, saves, photos, shot: async label => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}${label ? `-${label}` : ''}.png` }); },
        done: async () => { assert.deepEqual(errors, []); await page.close(); console.log(`${name}: ok`); } };
}

const scenarios = {
    async settings(browser, name) {
        const { page, modal, saves, shot, done } = await open(browser, name, { publisher: true, deletion: () => ({ request: null }) });
        await page.getByRole('link', { name: 'Store dashboard' }).waitFor();
        assert.doesNotMatch(await modal.innerText(), /Save|Groups|Sam Shop/);
        await shot();
        await modal.getByRole('button', { name: /^Notifications/ }).waitFor();
        for (const shortcut of [/My Trips/, /^.*Calendar/, /Updates/]) assert.ok(await modal.getByRole('button', { name: shortcut }).isVisible());
        assert.deepEqual(saves, []);

        await page.getByRole('button', { name: 'Switch account' }).click();
        await modal.getByRole('button', { name: /Switch to Sam Shop/ }).waitFor();
        assert.equal(await modal.locator('#account-switcher-list li').count(), 1, 'the current account is not repeated');
        await shot('switch');
        await modal.getByRole('button', { name: 'My account' }).click();
        assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Switch account', 'the keyboard is back where it was');

        for (const [row, title] of [[/^Appearance/, 'Appearance'], [/^Sign-in/, 'Sign-in & security']]) {
            await modal.getByRole('button', { name: row }).click();
            await modal.getByRole('heading', { name: title }).waitFor();
            await shot(title.slice(0, 4));
            await page.keyboard.press('Escape');
        }
        await modal.getByRole('button', { name: 'Edit profile' }).click();
        await modal.getByLabel('Your name', { exact: true }).fill('Zoe Doe');
        await shot('name');
        await page.keyboard.press('Enter');
        await modal.getByText('Name saved.').waitFor();
        assert.equal(await headerIcon(page), 'ZD', 'initials on a phone, where a name would not fit');
        assert.equal(await page.evaluate(() => JSON.parse(atob(localStorage.getItem('jwt').split('.')[1])).name), 'Zoe Doe');
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#profile-name').innerText(), 'Zoe Doe', 'Escape goes back a page first');
        await page.keyboard.press('Escape');
        await modal.waitFor({ state: 'hidden' });
        await done();
    },
    async 'asks-to-delete'(browser, name) {
        let mine = null;
        const sent = [];
        const { page, modal, shot, done } = await open(browser, name, { deletion: input => {
            if (input.action) sent.push(input);
            if (input.action === 'ask') mine = { status: 'waiting', at: Date.UTC(2027, 0, 2, 20), note: '' };
            if (input.action === 'cancel') mine = null;
            return { request: mine };
        } });
        assert.ok(!await page.locator('#account-requests-row').isVisible(), 'only for platform publishers');
        await modal.getByRole('button', { name: /^Sign-in/ }).click();
        await modal.getByRole('button', { name: 'Delete my account' }).click();
        await modal.getByLabel('Why are you leaving? (optional)').fill('Moving away');
        await shot();
        await modal.getByRole('button', { name: 'Ask to delete my account' }).click();
        await modal.getByText('You asked for this on January 2.').waitFor();
        await shot('asked');
        await modal.getByRole('button', { name: 'Keep my account' }).click();
        await modal.getByText('Nothing was deleted.').waitFor();
        assert.deepEqual(sent, [{ action: 'ask', reason: 'Moving away' }, { action: 'cancel' }]);
        await page.keyboard.press('Escape');
        await modal.getByRole('heading', { name: 'Sign-in & security' }).waitFor();
        await done();
    },
    async 'deletion-requests'(browser, name) {
        let waiting = [{ id: 'recOne', at: Date.now(), name: 'Ana <b>', email: 'ana@x.test', plans: 3, shop: false, reason: 'Done' }, { id: 'recTwo', at: Date.now(), name: 'Bo', email: 'bo@x.test', plans: 1, shop: true, reason: '' }];
        const { page, modal, shot, done } = await open(browser, name, { platform: true, deletion: input => {
            if (input.action === 'approve' || input.action === 'decline') waiting = waiting.filter(({ id }) => id !== input.id);
            return { waiting, practice: false };
        } });
        await page.locator('#account-requests-count', { hasText: '2' }).waitFor();
        await shot('row');
        await modal.getByRole('button', { name: /^Deletion requests/ }).click();
        await modal.getByText('Ana <b>').waitFor();
        await shot();
        assert.ok(await modal.getByRole('button', { name: 'Delete account' }).nth(1).isDisabled(), 'not while they own a shop');
        page.once('dialog', dialog => dialog.dismiss());
        await modal.getByRole('button', { name: 'Delete account' }).first().click();
        assert.equal(waiting.length, 2);
        page.once('dialog', dialog => dialog.accept());
        await modal.getByRole('button', { name: 'Delete account' }).first().click();
        await modal.getByText('The account is deleted.').waitFor();
        page.once('dialog', dialog => dialog.accept('Hand over the shop first'));
        await modal.getByRole('button', { name: 'Decline' }).click();
        await modal.getByText('They’re told by email.').waitFor();
        await done();
    },
    async shortcuts(browser, name) {
        const { page, modal, shot, done } = await open(browser, name, { viewport: DESKTOP });
        await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/css/dark/index.css' })); });
        await page.waitForTimeout(300);
        await shot('dark');
        await page.evaluate(() => Promise.all([import('/components/calendarView.js'), import('/components/notifications/openNotifications.js')]));
        const onTop = selector => page.waitForFunction(each => { const box = document.querySelector(each)?.getBoundingClientRect(); return box?.width && document.elementFromPoint(box.left + box.width / 2, box.top + 30)?.closest(each); }, selector);
        await modal.getByRole('button', { name: /Calendar/ }).click();
        await onTop('dialog:has(#mycal-title)');
        await page.keyboard.press('Escape');
        await page.locator('#mycal-title').waitFor({ state: 'detached' });
        assert.ok(await modal.isVisible(), 'closing it leads back to the account');
        await modal.getByRole('button', { name: /^Notifications/ }).click();
        await onTop('#notification-settings');
        await page.keyboard.press('Escape');
        await page.locator('#notification-settings').waitFor({ state: 'detached' });
        assert.ok(await modal.isVisible());
        await modal.getByRole('button', { name: /My Trips/ }).click();
        await modal.waitFor({ state: 'hidden' });
        await onTop('#wtf-plans-panel');
        await done();
    },
    async deleted(browser, name) {
        const { page, modal, done } = await open(browser, name, { profile: { name: '', deleted: true } });
        await modal.waitFor({ state: 'hidden' });
        assert.equal(await page.evaluate(() => localStorage.getItem('jwt')), null, 'signed out of an account that is gone');
        await done();
    },
    async photo(browser, name) {
        const { page, modal, photos, shot, done } = await open(browser, name, { viewport: DESKTOP });
        assert.equal(await headerIcon(page), 'Pat', 'a first name fits on a computer');
        assert.equal(await page.locator('#profile-avatar').innerText(), 'PD');
        await shot('home');
        await modal.getByRole('button', { name: 'Edit profile' }).click();
        assert.ok(!await page.getByRole('button', { name: 'Remove photo' }).isVisible());
        await shot('none');
        // A wide picture: red at the sides, green in the middle.
        const wide = Buffer.from(await page.evaluate(() => {
            const canvas = Object.assign(document.createElement('canvas'), { width: 900, height: 300 });
            const context = canvas.getContext('2d');
            context.fillStyle = 'red'; context.fillRect(0, 0, 900, 300);
            context.fillStyle = 'green'; context.fillRect(300, 0, 300, 300);
            return canvas.toDataURL('image/png').split(',')[1];
        }), 'base64');
        const choose = file => page.locator('#profile-photo-input').setInputFiles(file);
        await choose({ name: 'notes.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') });
        await modal.getByText('That picture couldn’t be opened.').waitFor();
        assert.equal(photos.length, 0);
        await choose({ name: 'wide.png', mimeType: 'image/png', buffer: wide });
        await modal.getByText('Photo saved.').waitFor();
        assert.equal(photos[0].type, 'image/jpeg');
        assert.ok(photos[0].bytes.length < 100_000);
        const pixel = await page.locator('#profile-avatar img').evaluate(async image => {
            await image.decode();
            const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 320 });
            const context = canvas.getContext('2d');
            context.drawImage(image, 0, 0);
            return { size: [image.naturalWidth, image.naturalHeight], edge: [...context.getImageData(4, 160, 1, 1).data] };
        });
        assert.deepEqual(pixel.size, [512, 512]);
        assert.ok(pixel.edge[1] > 90 && pixel.edge[0] < 60, 'only the middle is kept');
        assert.equal(await headerIcon(page), 'photo');
        await shot('saved');
        await page.getByRole('button', { name: 'Remove photo' }).click();
        await modal.getByText('Photo removed.').waitFor();
        assert.equal(photos[1].method, 'DELETE');
        assert.equal(await page.locator('#profile-avatar').innerText(), 'PD');
        assert.equal(await headerIcon(page), 'Pat');
        await done();
    },
    async 'photo-gone'(browser, name) {
        const { page, modal, done } = await open(browser, name, { photo: true });
        // The address is known but the picture no longer loads.
        await page.waitForFunction(() => !document.querySelector('img.profile-photo'));
        assert.equal(await headerIcon(page), 'PD');
        await modal.getByRole('button', { name: 'Edit profile' }).click();
        await modal.getByRole('button', { name: 'Add photo' }).waitFor();
        await done();
    },
    async passkey(browser, name) {
        const { modal, shot, done } = await open(browser, name, { viewport: DESKTOP, passkey: true });
        await modal.getByRole('button', { name: /^Sign-in/ }).click();
        await modal.getByText('On for this device').waitFor();
        await shot();
        await done();
    },
    async 'failed-save'(browser, name) {
        const { page, modal, done } = await open(browser, name, { failSaves: true });
        await page.getByRole('button', { name: 'Edit profile' }).click();
        await page.locator('#edit-name-input').fill('Zoe Doe');
        await page.keyboard.press('Enter');
        await modal.getByText('Could not save that.').waitFor();
        const png = await page.screenshot({ clip: { x: 0, y: 0, width: 20, height: 20 } });
        await page.locator('#profile-photo-input').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: png });
        await modal.getByText('Your picture could not be saved.').waitFor();
        assert.equal(await page.locator('#profile-avatar').innerText(), 'PD', 'the icon is unchanged');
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

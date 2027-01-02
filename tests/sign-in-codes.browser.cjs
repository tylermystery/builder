// The sign-in window: emojis or numbers, by email or text, and the sign-in rows of the account window.
// Run against a static server on :8889; the sign-in service is a stand-in.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.SIGN_IN_SHOTS;

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (userId, name, email) => `${encode({ alg: 'none' })}.${encode({ userId, name, email, exp: 9999999999 })}.x`;
const EMOJIS = [['🚀', 'Rocket'], ['🔥', 'Fire'], ['🗑️', 'Trash'], ['🍕', 'Pizza'], ['🎉', 'Party'], ['❤️', 'Heart'], ['🦷', 'Tooth'], ['👻', 'Ghost'], ['🌊', 'Wave'], ['🎲', 'Dice'], ['🏆', 'Trophy'], ['💯', 'Hundred'], ['🧊', 'Ice cube'], ['🦋', 'Butterfly'], ['🏀', 'Basketball'], ['🔮', 'Crystal ball'], ['☕', 'Coffee'], ['🎸', 'Guitar'], ['⚽', 'Soccer ball'], ['🌻', 'Sunflower']].map(([emoji, name]) => ({ emoji, name }));
const CODE = '🚀🎉🗑️';
const MASKED = '(•••)\u00a0•••-0123';
const soon = () => new Date(Date.now() + 900000).toISOString();

async function open(browser, name, { viewport = { width: 360, height: 780 }, dark = false, user = null, known = true, details = { email: '', phone: MASKED } } = {}) {
    const page = await browser.newPage({ viewport, reducedMotion: 'no-preference' });
    page.setDefaultTimeout(6000);
    const errors = [], starts = [], checks = [], changes = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace('<html', `<html ${dark ? 'data-theme="dark"' : ''}`);
    const signedIn = email => ({ status: 'ok', token: token('recA', 'Pat Doe', email), user: { id: 'recA', name: 'Pat Doe', email, signInPhone: MASKED }, ownerData: {} });
    const code = (kind, more) => ({ channelId: `c${starts.length + changes.length}`, pollKey: 'p1', expiresAt: soon(), kind, ...(kind === 'emoji' && { emojis: EMOJIS }), ...more });
    await page.route('**/*', route => {
        const request = route.request(), url = new URL(request.url()), body = request.method() === 'POST' ? request.postDataJSON() : null;
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/api/auth-start') {
            starts.push(body);
            if (body.phone === '12') return route.fulfill({ status: 400, json: { error: 'Enter a US or Canadian mobile number with its area code.' } });
            return route.fulfill({ json: body.phone ? code('verify', { phone: MASKED }) : code(body.emojis ? 'emoji' : 'digits', { sender: 'hi@example.test' }) });
        }
        if (url.pathname === '/api/auth-email') {
            if (body.action === 'status') return route.fulfill({ json: { status: 'pending' } });
            checks.push(body);
            if (body.action === 'new-account') return route.fulfill({ json: { ...signedIn(undefined), user: { id: 'recA', name: body.name, signInPhone: MASKED }, token: token('recA', body.name) } });
            if (body.code === '123456' && starts.at(-1).phone && !known) return route.fulfill({ json: { status: 'ok', newNumber: { proof: 'proof-1', phone: MASKED } } });
            if (body.code === CODE || body.code === '123456') return route.fulfill({ json: signedIn('pat@example.test') });
            return route.fulfill({ status: 400, json: { status: 'wrong', error: 'That code isn’t right. 2 tries left.', attemptsLeft: 2 } });
        }
        if (url.pathname === '/api/sign-in-details') {
            if (!body) return route.fulfill({ json: details });
            changes.push({ ...body, by: request.headers().authorization });
            if (body.action === 'send') return route.fulfill({ json: code(body.phone ? 'verify' : 'emoji', body.phone ? { phone: MASKED } : {}) });
            if (body.action === 'confirm') { if (body.code === CODE) details = { ...details, email: 'pat@example.test' }; else details = { ...details, phone: MASKED }; return route.fulfill({ json: { ...details, ...(body.code === CODE && { token: token('recA', 'Pat Doe', 'pat@example.test') }) } }); }
            if (body.action === 'remove-number') details = { ...details, phone: null };
            return route.fulfill({ json: details });
        }
        if (url.pathname === '/api/update-user-prefs') return route.fulfill({ json: { user: { name: user?.name || 'Pat Doe', notificationFrequency: 'Digest' } } });
        if (/^\/(api|\.netlify)\//.test(url.pathname)) return route.fulfill({ json: { records: [] } });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ({ user, jwt, dark }) => {
        document.getElementById('loading-message').hidden = true;
        document.getElementById('boot-skeleton')?.remove();
        document.documentElement.classList.remove('app-booting');
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        if (dark) document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/css/dark/index.css' }));
        if (jwt) localStorage.setItem('jwt', jwt);
        await import('/chat.js');
        const { state } = await import('/state.js');
        const auth = await import('/auth.js');
        if (user) Object.assign(state.session.user, user, { isAuthenticated: true });
        auth.setupAuthEventListeners();
        auth.showUserModal();
        window.signedIn = 0;
        document.addEventListener('userLoggedIn', () => { window.signedIn++; });
        window.testUser = async () => { const { id, name, email, isAuthenticated } = (await import('/state.js')).state.session.user; return { id, name, email, isAuthenticated }; };
    }, { user, jwt: user && token(user.id, user.name, user.email), dark });
    const modal = page.locator('.account-modal');
    await page.waitForTimeout(400);
    return { page, modal, starts, checks, changes, tile: label => modal.getByRole('button', { name: label, exact: true }),
        shot: async label => { assert.ok(await modal.evaluate(el => el.scrollWidth <= el.clientWidth), `${name} ${label}: nothing overflows sideways`); if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${label}.png` }); },
        done: async () => { assert.deepEqual(errors, []); await page.close(); console.log(`${name}: ok`); } };
}
const isIn = page => page.waitForFunction(() => window.signedIn === 1);

const scenarios = {
    async emojis(browser, name, options) {
        const { page, modal, starts, checks, tile, shot, done } = await open(browser, name, options);
        await shot('start');
        await modal.getByLabel('Email', { exact: true }).fill('pat@example.test');
        await modal.getByRole('button', { name: 'Email me a sign-in code' }).click();
        await modal.getByText('Pick the 3 emojis we emailed to pat@example.test').waitFor();
        assert.equal(starts[0].emojis, true);
        await tile('Rocket').waitFor();
        assert.equal(await modal.locator('.sign-emoji-tile').count(), 20);
        await tile('Rocket').click();
        await modal.locator('.sign-emoji-flash').getByText('+4.9 · Ecstatic').waitFor();
        await modal.locator('.sign-emoji-mood').getByText('+4.9 · Ecstatic').waitFor();
        await page.waitForTimeout(250);
        await shot('first');
        await tile('Trash').click();
        await modal.locator('.sign-emoji-flash').getByText('−4.8 · Panned').waitFor();
        assert.match(await modal.locator('.sign-emoji-mood').innerText(), /Together: \+0\.0 · Neutral/);
        await modal.getByRole('button', { name: 'Undo the last emoji' }).click();
        assert.match(await modal.locator('.sign-emoji-mood').innerText(), /so far: \+4\.9/);
        await tile('Heart').click();
        await tile('Fire').click(); // wrong, and it says no more than that
        await modal.getByText('That code isn’t right. 2 tries left.').waitFor();
        assert.equal(await modal.locator('.sign-emoji-slot.is-full').count(), 0);
        assert.equal(await modal.locator('.sign-emoji-tile[aria-pressed="true"]').count(), 0);
        await shot('wrong');
        // Closed and opened again, it still waits. With the keyboard this time.
        await page.keyboard.press('Escape');
        await modal.waitFor({ state: 'hidden' });
        await page.evaluate(() => import('/auth.js').then(auth => auth.showUserModal()));
        for (const label of ['Rocket', 'Party', 'Trash']) { await tile(label).focus(); await page.keyboard.press('Enter'); if (label === 'Party') await shot('two'); }
        await isIn(page);
        assert.equal(checks.at(-1).code, CODE);
        await done();
    },
    async 'numbers-instead'(browser, name, options) {
        const { page, modal, starts, shot, done } = await open(browser, name, options);
        await modal.getByLabel('Email', { exact: true }).fill('pat@example.test');
        await page.keyboard.press('Enter');
        await modal.getByRole('button', { name: 'Use numbers instead' }).click();
        await modal.getByText('Enter the 6-digit code we emailed').waitFor();
        assert.equal(starts[1].emojis, false);
        await shot('numbers');
        await modal.getByRole('button', { name: 'Use emojis instead' }).click();
        await modal.getByText('Pick the 3 emojis').waitFor();
        assert.equal(starts[2].emojis, true);
        await modal.getByRole('button', { name: 'Use numbers instead' }).click();
        await modal.getByLabel('6-digit code').fill('123456');
        await isIn(page);
        assert.equal(await page.evaluate(() => localStorage.getItem('wtf.signInNumbers')), '1', 'kept for next time');
        await done();
    },
    async 'by-text'(browser, name, options) {
        const { page, modal, starts, shot, done } = await open(browser, name, options);
        await modal.getByLabel('By text').check();
        await modal.getByText('Message and data rates may apply').waitFor();
        await modal.getByRole('button', { name: 'Text me a sign-in code' }).click();
        await modal.getByText('Enter your mobile number with its area code.').waitFor();
        await modal.getByLabel('Mobile number', { exact: true }).fill('12');
        await page.keyboard.press('Enter');
        await modal.getByText('Enter a US or Canadian mobile number').waitFor();
        await shot('phone');
        await modal.getByLabel('Mobile number', { exact: true }).fill('(206) 555-0123');
        await page.keyboard.press('Enter');
        await modal.getByText(`Enter the 6-digit code we texted to ${MASKED}.`).waitFor();
        assert.equal(await modal.getByRole('button', { name: /instead/ }).count(), 0);
        await shot('code');
        await modal.getByLabel('6-digit code').fill('123456');
        await isIn(page);
        assert.equal(starts.at(-1).email, undefined);
        assert.equal(await page.evaluate(() => localStorage.getItem('wtf.signInBy')), 'phone');
        await done();
    },
    async 'new-number'(browser, name, options) {
        const { page, modal, starts, changes, tile, shot, done } = await open(browser, name, { ...options, known: false });
        await modal.getByLabel('By text').check();
        await modal.getByLabel('Mobile number', { exact: true }).fill('(206) 555-0123');
        await page.keyboard.press('Enter');
        await modal.getByLabel('6-digit code').fill('123456');
        await modal.getByText(`${MASKED} is confirmed. One more thing.`).waitFor();
        await shot('email');
        assert.equal((await page.evaluate(() => window.testUser())).isAuthenticated, false);
        await modal.getByLabel('What’s your email?').fill('pat@example.test');
        await page.keyboard.press('Enter');
        await modal.getByText('Pick the 3 emojis we emailed').waitFor();
        for (const label of ['Rocket', 'Party', 'Trash']) await tile(label).click();
        await isIn(page);
        assert.equal(starts.at(-1).email, 'pat@example.test');
        assert.deepEqual(changes.map(({ action, proof }) => [action, proof]), [['attach', 'proof-1']]);
        assert.match(changes[0].by, /^Bearer /);
        await page.getByText('Next time you can sign in with your number too.').waitFor();
        await done();
    },
    async 'number-only'(browser, name, options) {
        const { page, modal, checks, shot, done } = await open(browser, name, { ...options, known: false });
        await modal.getByLabel('By text').check();
        await modal.getByLabel('Mobile number', { exact: true }).fill('(206) 555-0123');
        await page.keyboard.press('Enter');
        await modal.getByLabel('6-digit code').fill('123456');
        await modal.getByRole('button', { name: 'Skip for now' }).click();
        await modal.getByText('this number is the only way into your account').waitFor();
        await shot('name');
        await modal.getByLabel('What’s your name?').fill('Sam');
        await page.keyboard.press('Enter');
        await isIn(page);
        assert.deepEqual(checks.at(-1), { action: 'new-account', proof: 'proof-1', name: 'Sam' });
        await page.waitForTimeout(400);
        await page.evaluate(() => import('/auth.js').then(auth => auth.showUserModal()));
        await modal.locator('#profile-email').getByText(MASKED).waitFor();
        assert.doesNotMatch(await modal.innerText(), /undefined/);
        await done();
    },
    async account(browser, name, options) {
        const { page, modal, changes, tile, shot, done } = await open(browser, name, { ...options, user: { id: 'recA', name: 'Pat Doe' } });
        await modal.getByRole('button', { name: /^Sign-in/ }).click();
        await modal.getByText(`${MASKED} can get your sign-in codes`).waitFor();
        assert.equal(await modal.getByRole('button', { name: 'Remove your mobile number' }).isVisible(), false, 'the only way in');
        await shot('no-email');
        await modal.locator('#security-email-add').click();
        await modal.locator('#signin-details-to').fill('pat@example.test');
        await modal.getByRole('button', { name: 'Email me a code' }).click();
        await modal.locator('.sign-emoji-tile').first().waitFor();
        await shot('add-email');
        for (const label of ['Rocket', 'Party', 'Trash']) await tile(label).click();
        await modal.getByText('pat@example.test gets your sign-in codes').waitFor();
        assert.equal((await page.evaluate(() => window.testUser())).email, 'pat@example.test');
        await modal.getByRole('button', { name: 'Remove your mobile number' }).click();
        await modal.getByText('Your number was removed.').waitFor();
        await modal.locator('#security-phone-add').click();
        await modal.locator('#signin-details-to').fill('(206) 555-0123');
        await modal.getByRole('button', { name: 'Text me a code' }).click();
        await modal.locator('#signin-details-form').getByLabel('6-digit code').fill('123456');
        await modal.getByText(`${MASKED} can get your sign-in codes`).waitFor();
        await shot('both');
        assert.deepEqual(changes.map(({ action }) => action), ['send', 'confirm', 'remove-number', 'send', 'confirm']);
        await done();
    }
};

(async () => {
    const browser = await chromium.launch();
    const dark = { dark: true, viewport: { width: 1280, height: 900 } };
    try {
        const runs = await Promise.allSettled([...Object.entries(scenarios).map(([name, run]) => run(browser, name, {})), ...['emojis', 'new-number', 'account'].map(name => scenarios[name](browser, `${name}-dark`, dark))]);
        const failed = runs.filter(run => run.status === 'rejected');
        failed.forEach(run => console.error(run.reason));
        if (failed.length) process.exitCode = 1;
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

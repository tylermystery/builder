// The privacy page, the question before AI help, and sharing an idea. Run against a static server on :8889; all data is fixtures.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.PRIVACY_SHOTS;
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const TOKEN = `${encode({ alg: 'none' })}.${encode({ userId: 'recA', name: 'Pat Doe', email: 'pat@example.test', exp: 9999999999 })}.x`;
const STORE = 'recStore111111111';
const SIZES = { phone: { width: 360, height: 780 }, desktop: { width: 1280, height: 900 } };

async function open(browser, { size = 'phone', dark = false, signedIn = true, saved = {}, publisher = false } = {}) {
    const page = await browser.newPage({ viewport: SIZES[size], colorScheme: dark ? 'dark' : 'light' });
    page.setDefaultTimeout(8000);
    const errors = [], ai = [], catalog = [], asked = [];
    const choices = { ai: null, marketing: null, ...saved };
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => { asked.push(dialog.message()); return dialog.accept(); });
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b(?![^>]*theme\.js)[^>]*>[\s\S]*?<\/script>/gi, '');
    await page.route('**/*', route => {
        const request = route.request(), url = new URL(request.url()), write = request.method() !== 'GET';
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/api/privacy-choices') {
            if (write) Object.assign(choices, request.postDataJSON());
            return route.fulfill({ json: choices });
        }
        if (/^\/api\/(ai\/|generate-ai-image)/.test(url.pathname)) {
            ai.push({ path: url.pathname, said: request.headers()['x-ai-permission'], body: request.postDataJSON() });
            return route.fulfill({ json: { success: true, options: 'A\nB', Name: 'Kite school', Description: 'Learn to fly', itemType: 'Specific' } });
        }
        if (url.pathname.startsWith('/api/public-catalog')) {
            const kind = url.pathname.split('/').at(-1);
            if (!write) return route.fulfill({ json: { items: [], viewerIsPublisher: publisher } });
            const body = request.postDataJSON();
            catalog.push({ kind, body });
            return route.fulfill({ json: { item: { id: 41, storeId: STORE, authorId: 'recA', name: 'Roof picnic', originItemId: 'manual-add-1', hidden: false, catalogStatus: kind === 'unshare' ? 'private' : publisher ? 'recommended' : 'pending', data: body.data || null } } });
        }
        if (/^\/(api|\.netlify)\//.test(url.pathname)) return route.fulfill({ json: { records: [], items: [], fields: {} } });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ({ signedIn, publisher, TOKEN, STORE }) => {
        document.getElementById('loading-message').hidden = true;
        document.getElementById('boot-skeleton')?.remove();
        document.documentElement.classList.remove('app-booting');
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        if (signedIn) localStorage.setItem('jwt', TOKEN);
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        const auth = await import('/auth.js');
        const ui = await import('/ui.js');
        Object.assign(state.session, { id: 'recPlanA', isOwned: true, userProfiles: new Map(), reactions: new Map(), completedItems: new Set(), archivedItems: new Set(), goalItems: new Set(), planItemOrder: [] });
        if (signedIn) Object.assign(state.session.user, { id: 'recA', name: 'Pat Doe', email: 'pat@example.test', isAuthenticated: true });
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        state.stores.all = [{ id: STORE, fields: { Name: 'Shop', CartLabels: '{"planTitle":"Trip"}', PublishPermission: publisher ? ['recA'] : [] } }];
        state.ui.activeShopId = STORE;
        const item = (id, Name, more) => ({ id, fields: { Name, Description: 'On the roof', Price: 10, 'Item Type': 'Bookable Item', Stores: [STORE] }, isManual: true, ...more });
        state.records.all = [item('manual-add-1', 'Roof picnic', { addedById: 'recA' }), item('manual-add-2', 'Sam’s surprise', { addedById: 'recSam' })];
        state.cart.lockedItems = new Map([['manual-add-1', { quantity: 1 }], ['manual-add-2', { quantity: 1 }]]);
        invalidateRecordsIndex();
        ui.applyCartLabels({ planTitle: 'Trip' });
        auth.setupAuthEventListeners();
        auth.updateUserProfileIcon();
    }, { signedIn, publisher, TOKEN, STORE });
    const shot = async label => { if (SHOTS) { await page.waitForTimeout(350); await page.screenshot({ path: `${SHOTS}/${label}.png` }); } };
    return { page, ai, catalog, choices, asked, shot, done: async () => { assert.deepEqual(errors, []); await page.close(); } };
}
const openItem = (page, id) => page.evaluate(async i => {
    const { getRecordById } = await import('/state.js');
    await (await import('/components/modal.js')).showDetailModal(getRecordById(i));
}, id);

const scenarios = {
    async account(browser) {
        for (const [size, dark] of [['phone', false], ['desktop', false], ['phone', true]]) {
            const { page, choices, shot, done } = await open(browser, { size, dark });
            await page.evaluate(async () => (await import('/auth.js')).showUserModal());
            const modal = page.locator('.account-modal');
            await modal.getByRole('button', { name: /^Privacy/ }).click();
            await modal.getByRole('heading', { name: 'Privacy' }).waitFor();
            assert.match(await modal.innerText(), /used to run your trips\. Nothing else, unless you say yes\./);
            assert.doesNotMatch(await modal.innerText(), /\bplans?\b/i, 'the shop’s own words');
            const help = page.getByRole('switch', { name: /^AI help/ }), block = page.getByRole('switch', { name: /^Block all marketing/ });
            await page.waitForFunction(() => !document.getElementById('privacy-marketing').disabled);
            assert.equal(await help.isChecked(), false, 'AI help starts off');
            assert.equal(await modal.evaluate(el => el.scrollWidth <= el.clientWidth), true);
            await shot(`account-${size}${dark ? '-dark' : ''}`);
            await help.click();
            await modal.getByText('AI help is on.').waitFor();
            assert.equal(choices.ai, 'yes');
            await block.click();
            await modal.getByText('You won’t get marketing email').waitFor();
            assert.equal(choices.marketing, 'no');
            await modal.getByRole('link', { name: /copy of your data/ }).scrollIntoViewIfNeeded();
            await shot(`account-${size}${dark ? '-dark' : ''}-end`);
            await modal.getByRole('button', { name: 'Delete my account' }).click();
            await modal.getByRole('heading', { name: 'Delete my account' }).waitFor();
            await done();
        }
    },
    async ask(browser) {
        for (const [size, dark] of [['phone', false], ['desktop', true]]) {
            const { page, ai, shot, done } = await open(browser, { size, dark });
            await openItem(page, 'manual-add-1');
            await page.waitForTimeout(1000);
            assert.deepEqual(ai, [], 'opening an item asks AI for nothing');
            await page.evaluate(() => { window.answers = []; import('/api.js').then(api => { for (let i = 0; i < 2; i += 1) api.generateTopOptions({ fields: { Name: 'Roof picnic' } }).then(result => window.answers.push(result)); }); });
            const question = page.getByRole('dialog', { name: 'Turn on AI help?' });
            await question.waitFor();
            assert.equal(await page.evaluate(() => document.activeElement.id), 'ai-ask-title', 'Enter alone is not a yes');
            assert.equal(await page.locator('dialog.ai-ask').count(), 1, 'asked once for both');
            await shot(`ask-${size}`);
            await question.getByRole('button', { name: 'No thanks' }).click();
            await page.waitForFunction(() => window.answers.length === 2);
            assert.match(await page.evaluate(() => window.answers[0].error), /AI help is off/);
            assert.deepEqual(ai, [], 'a no sends nothing');
            await page.evaluate(() => { window.answers = []; import('/api.js').then(api => api.generateTopOptions({ fields: { Name: 'Roof picnic' } })).then(result => window.answers.push(result)); });
            await question.getByRole('button', { name: 'Turn on AI help' }).click();
            await page.waitForFunction(() => window.answers.length === 1);
            assert.equal(ai.length, 1);
            assert.equal(ai[0].said, 'yes');
            await page.evaluate(() => import('/api.js').then(api => api.generateTopOptions({ fields: { Name: 'Again' } })));
            assert.equal(ai.length, 2, 'not asked again');
            await done();
        }
    },
    async elsewhere(browser) {
        // Said yes on another device: known here without asking.
        const { page, ai, done } = await open(browser, { saved: { ai: 'yes' } });
        await page.evaluate(() => import('/api.js').then(api => api.generateTopOptions({ fields: { Name: 'Roof picnic' } })));
        assert.equal(ai.length, 1);
        assert.equal(await page.locator('dialog.ai-ask').count(), 0);
        await done();
    },
    async search(browser) {
        const { page, ai, shot, done } = await open(browser, { signedIn: false });
        await page.evaluate(async () => {
            const { aiSearchInvite } = await import('/utils/aiPermission.js');
            const box = Object.assign(document.createElement('div'), { id: 'try' });
            box.style.cssText = 'position:fixed;inset:0;background:#fff;z-index:99999;overflow:auto';
            box.append(aiSearchInvite(() => { window.again = true; }));
            document.body.append(box);
        });
        await shot('search');
        await page.locator('#try').getByRole('button', { name: 'No thanks' }).click();
        await page.locator('#try').getByText('AI ideas are off').waitFor();
        await shot('search-no');
        await page.locator('#try').getByRole('button', { name: 'Turn them on' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Turn on AI help' }).click();
        await page.waitForFunction(() => window.again);
        assert.deepEqual(ai, []);
        await done();
    },
    // The real search box: no word leaves before a yes, and the custom item form is there either way.
    async typing(browser) {
        const { page, ai, catalog, shot, done } = await open(browser, { size: 'desktop' });
        await page.evaluate(async () => {
            (await import('/events.js')).initializeEventListeners(new Map(), Object.assign(() => ({ destroy() {}, clear() {}, setDate() {} }), { formatDate: String }), { enabledFilters: [] });
        });
        const type = text => page.locator('#name-filter').evaluate((el, value) => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); }, text);
        await type('kite school');
        const results = page.locator('#catalog-container');
        await results.getByRole('heading', { name: 'Want ideas from AI too?' }).waitFor();
        await shot('typing');
        assert.deepEqual(ai, []);
        await results.getByText('It stays in your trip unless you share it.').waitFor();
        await results.locator('.manual-add-btn').click();
        await page.waitForFunction(() => import('/state.js').then(({ state }) => state.records.all.some(r => r.fields.Name === 'kite school')));
        assert.equal(await page.evaluate(() => import('/state.js').then(({ state }) => state.records.all.find(r => r.fields.Name === 'kite school').addedById)), 'recA');
        await page.waitForTimeout(500);
        assert.deepEqual(catalog, [], 'adding it told the store nothing');
        await results.getByRole('button', { name: 'Turn on AI help' }).click();
        await page.waitForFunction(() => !document.querySelector('#catalog-container .ai-ask'));
        await page.waitForTimeout(500);
        assert.deepEqual(ai.filter(({ path }) => /weblink/.test(path)).map(({ body, said }) => [body.query, said]), [['kite school', 'yes']]);
        await done();
    },
    async share(browser) {
        for (const publisher of [false, true]) {
            const { page, catalog, asked, shot, done } = await open(browser, { size: 'desktop', publisher });
            await openItem(page, 'manual-add-2');
            await page.waitForTimeout(300);
            assert.equal(await page.locator('#modal-suggest-to-catalog-btn').count(), 0, 'someone else’s idea is theirs to share');
            assert.equal(await page.locator('.publish-to-catalog-btn, #modal-publish-to-catalog-btn').count(), 0);
            await openItem(page, 'manual-add-1');
            const button = page.locator('#modal-suggest-to-catalog-btn');
            const audience = page.locator('.modal-idea-audience');
            assert.equal(await audience.textContent(), '🔒 Only people on this trip can see this idea.');
            const menu = async () => { if (!await button.isVisible()) await page.locator('#modal-header-menu-toggle').click(); };
            await menu();
            await button.getByText(publisher ? 'Share as a community idea' : 'Share with the store').waitFor();
            assert.deepEqual(catalog, [], 'nothing was sent before');
            await shot(`share-${publisher ? 'publisher' : 'person'}`);
            await button.click();
            await page.waitForFunction(text => document.getElementById('modal-suggest-to-catalog-btn').textContent.includes(text), publisher ? 'Shared with everyone' : 'Shared · awaiting review');
            assert.match(await audience.textContent(), publisher ? /Everyone browsing/ : /Shared with the store/);
            await menu();
            assert.match(asked[0], /Only people on this trip can see it now[\s\S]*Share it\?/);
            await button.click();
            await page.waitForFunction(() => /^💡 Share/.test(document.getElementById('modal-suggest-to-catalog-btn').textContent));
            assert.match(await audience.textContent(), /Only people on this trip/);
            assert.deepEqual(catalog.map(({ kind }) => kind), ['suggest', 'unshare']);
            await done();
        }
    },
    async policy(browser) {
        for (const dark of [false, true]) {
            const page = await browser.newPage({ viewport: SIZES.phone, colorScheme: dark ? 'dark' : 'light' });
            await page.goto('http://localhost:8889/privacy-policy.html');
            await page.getByText('AI help is off for you.').waitFor();
            await page.getByRole('button', { name: 'Turn on AI help' }).click();
            await page.getByText('AI help is on for you.').waitFor();
            await page.reload();
            await page.getByText('AI help is on for you.').waitFor();
            for (const link of await page.locator('a[href^="#"]').all()) assert.equal(await page.locator(await link.getAttribute('href')).count(), 1);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            if (SHOTS) { await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: `${SHOTS}/policy${dark ? '-dark' : ''}.png` }); await page.locator('#ai').scrollIntoViewIfNeeded(); await page.screenshot({ path: `${SHOTS}/policy-ai${dark ? '-dark' : ''}.png` }); }
            await page.close();
        }
    }
};

(async () => {
    const browser = await chromium.launch();
    const wanted = process.argv.slice(2);
    try {
        for (const [name, run] of Object.entries(scenarios)) if (!wanted.length || wanted.includes(name)) { await run(browser); console.log(`${name}: ok`); }
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

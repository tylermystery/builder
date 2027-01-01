// Run against any static server on :8889. All reads and writes use fixture data.
// A store's publishers: on its dashboard, in the shop list, and the partner page's request.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const shots = process.env.SHOTS;
const STORE = 'recStore111111111';

(async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
        page.setDefaultTimeout(10000);
        const posts = [], questions = [];
        let answer = true;
        page.on('dialog', dialog => { questions.push(dialog.message()); return answer ? dialog.accept() : dialog.dismiss(); });
        const shop = {
            storeId: STORE, name: 'Glow Bocce', canEdit: true, changes: [], publisherIds: ['me', 'mate'],
            publishers: [{ userId: 'me', name: 'Pat', email: 'pat@x.test', isYou: true }, { userId: 'mate', name: '<b>Mate</b>', email: 'mate@x.test', isOwner: true }],
            requests: [{ storeId: STORE, storeName: 'Glow Bocce', userId: 'asker', name: 'Ash', email: 'ash@x.test', at: '2027-01-01T10:00:00Z' }],
        };
        const answerApi = route => {
            const request = route.request();
            if (request.method() === 'GET') return route.fulfill({ json: request.url().includes('view=requests') ? { requests: shop.requests } : shop });
            const body = request.postDataJSON();
            posts.push(body);
            if (body.action === 'add' && !body.createAccount) return route.fulfill({ status: 404, json: { error: 'No account', noAccount: true } });
            if (body.action === 'add') shop.publishers.push({ userId: 'new', name: 'fresh', email: body.email });
            if (body.action === 'remove') shop.publishers = shop.publishers.filter(person => person.userId !== body.userId);
            if (body.action === 'approve') { shop.requests = []; shop.publisherIds = ['me', 'asker']; }
            return route.fulfill({ json: shop });
        };
        await page.route('**/api/**', route => route.fulfill({ status: 404, json: {} }));
        await page.route('**/api/store-publishers*', answerApi);
        await page.route('**/api/get-store-data-by-owner-id*', route => route.fulfill({ json: { store: { id: STORE, fields: { Name: 'Glow Bocce' } }, items: [] } }));

        await page.goto(`http://localhost:8889/store-dashboard.html?storeId=${STORE}`);
        const section = page.locator('#store-publishers-section');
        await section.getByText('Pat (you)').waitFor();
        await section.getByText('<b>Mate</b>').waitFor();
        assert.equal(await section.getByRole('button', { name: 'Remove Pat' }).count(), 0);
        if (shots) await section.screenshot({ path: `${shots}/dashboard.png` });
        assert.ok(await section.evaluate(node => node.scrollWidth <= node.clientWidth), 'fits a phone');

        answer = false;
        await section.getByRole('textbox').fill('Fresh@x.test');
        await section.getByRole('button', { name: 'Add publisher' }).click();
        await section.getByText('fresh@x.test was not added').waitFor();
        answer = true;
        await section.getByRole('button', { name: 'Add publisher' }).click();
        await section.getByText('No email was sent').waitFor();
        assert.deepEqual(posts.map(post => !!post.createAccount), [false, false, true]);
        await section.getByRole('button', { name: 'Remove <b>Mate</b>' }).click();
        await section.getByText('no longer publishes for').waitFor();
        assert.match(questions.at(-1), /linked as the shop’s owner/);

        // The shop list, for a platform publisher.
        const list = await browser.newPage({ viewport: { width: 390, height: 800 } });
        list.setDefaultTimeout(10000);
        list.on('dialog', dialog => dialog.accept());
        await list.route('**/list-page', route => route.fulfill({ contentType: 'text/html', body: '<div id="shop-switcher-overlay"><div class="checkout-modal-content"><h3></h3><button id="shop-switcher-close-btn"></button><div id="shop-list-container"></div></div></div>' }));
        await list.route('**/api/**', route => route.fulfill({ status: 404, json: {} }));
        let platform = true;
        await list.route('**/api/wtf-platform*', route => route.fulfill({ json: route.request().url().includes('view=publishers') ? { publishers: [] } : { statuses: {}, links: [], isWtfPublisher: platform, canEdit: true } }));
        let asked = 0;
        await list.route('**/api/store-publishers*', route => { asked++; return answerApi(route); });
        const open = () => list.evaluate(async STORE => {
            localStorage.setItem('jwt', 'x.y.z');
            const { state } = await import('/state.js');
            state.session.user = { ...state.session.user, id: 'me', isAuthenticated: true };
            state.stores.all = [{ id: STORE, fields: { Name: 'Glow Bocce', PublishPermission: ['me'] } }];
            await (await import('/utils/wtfPlatform.js')).loadWtfDirectory({ force: true });
            (await import('/ui.js')).showShopSwitcher();
        }, STORE);
        await list.goto('http://localhost:8889/list-page');
        await open();
        await list.getByRole('button', { name: 'Approve Ash' }).waitFor();
        await list.getByRole('button', { name: 'Publishers of Glow Bocce' }).click();
        await list.getByText('Pat (you)').waitFor();
        if (shots) await list.screenshot({ path: `${shots}/list.png`, fullPage: true });
        await list.getByRole('button', { name: 'Publishers of Glow Bocce' }).click();
        assert.equal(await list.locator('.shop-list-publishers').count(), 0);
        await list.getByRole('button', { name: 'Approve Ash' }).click();
        await list.getByText('Ash now publishes for Glow Bocce').waitFor();
        assert.deepEqual(await list.evaluate(async () => (await import('/state.js')).state.stores.all[0].fields.PublishPermission), ['me', 'asker']);
        platform = false;
        asked = 0;
        await list.goto('http://localhost:8889/list-page');
        await open();
        await list.getByRole('link', { name: 'Glow Bocce' }).waitFor();
        assert.equal(await list.getByRole('button', { name: /Publishers/ }).count(), 0);
        assert.equal(asked, 0, 'everyone else sees the plain list');

        // The partner page, when the store already exists.
        const partner = await browser.newPage();
        partner.setDefaultTimeout(10000);
        await partner.route('**/api/**', route => route.fulfill({ status: 404, json: {} }));
        await partner.route('**/api/ai/process-weblink', route => route.fulfill({ json: { item: { Name: 'Glow Bocce', Description: 'Night games' } } }));
        await partner.route('**/api/create-partner-store', route => route.fulfill({ json: { ok: true, isExisting: true, access: 'sign-in', message: 'This business already has a store.', storeId: STORE, storeName: 'Glow Bocce', storeUrl: `/?shopId=${STORE}` } }));
        await partner.goto('http://localhost:8889/partner.html', { waitUntil: 'domcontentloaded' });
        await partner.locator('#partner-url-input').fill('https://glow.test');
        await partner.locator('#partner-submit-btn').click();
        await partner.getByText('This business already has a store.').waitFor();
        assert.doesNotMatch(await partner.locator('#ingest-status').innerText(), /Dashboard/);
        await partner.getByRole('link', { name: 'See Glow Bocce' }).waitFor();
        assert.equal(await partner.locator('#partner-submit-btn').isEnabled(), true);
        if (shots) await partner.locator('#ingest-status').screenshot({ path: `${shots}/partner.png` });
        console.log('store publishers: ok');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

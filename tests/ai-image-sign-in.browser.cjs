// AI images need an account: signed-out visitors see no spinner and send no request.
// Run against any static server on :8889. Everything else is a fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');

(async () => {
    const browser = await chromium.launch();
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    for (const signedIn of [false, true]) {
        const page = await browser.newPage();
        page.setDefaultTimeout(8000);
        const asked = [];
        let limited = false;
        await page.route('**/*', async route => {
            const request = route.request(), url = new URL(request.url());
            if (url.hostname !== 'localhost') return route.abort();
            if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
            if (url.pathname === '/api/generate-ai-image') {
                asked.push(request.headers().authorization);
                return limited ? route.fulfill({ status: 429, body: 'Too many requests' }) : route.fulfill({ status: 500, json: { error: 'x' } });
            }
            if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: { records: [], items: [], fields: {} } });
            return route.continue();
        });
        await page.goto('http://localhost:8889/');
        await page.evaluate(async signedIn => {
            document.getElementById('loading-message').hidden = true;
            localStorage.setItem('aiHelp', '{"guest":"yes"}'); // what this browser said to AI help
            if (signedIn) localStorage.setItem('jwt', 'fixture');
            await import('/chat.js');
            const { state, invalidateRecordsIndex } = await import('/state.js');
            Object.assign(state.session, { id: 'recPlanA', isOwned: true, user: { id: signedIn ? 'me' : null, name: 'Me', isAuthenticated: signedIn }, reactions: new Map(), planItemOrder: [] });
            state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
            state.records.all = [{ id: 'ai-search-2', fields: { Name: 'Kite class', Description: 'Fly a kite', Price: 40 } }];
            state.cart.lockedItems = new Map([['ai-search-2', { quantity: 1 }]]);
            invalidateRecordsIndex();
            await (await import('/components/modal.js')).showDetailModal(state.records.all[0]);
        }, signedIn);
        await page.waitForTimeout(1500);
        assert.equal(asked.length, signedIn ? 1 : 0, `opening an AI item, signed ${signedIn ? 'in' : 'out'}`);
        if (signedIn) assert.equal(asked[0], 'Bearer fixture');
        assert.equal(await page.locator('.modal-ai-image-loading').count(), 0, 'no spinner is left behind');

        await page.evaluate(() => document.getElementById('modal-edit-item-btn').click());
        limited = true;
        await page.locator('.item-edit-ai-generate-btn').click();
        await page.waitForFunction(() => document.querySelector('.item-edit-ai-status').textContent && !document.querySelector('.item-edit-ai-generate-btn').disabled);
        const status = await page.locator('.item-edit-ai-status').textContent();
        if (signedIn) assert.match(status, /limited to a few at a time/);
        else { assert.equal(status, 'Sign in to generate AI images.'); assert.equal(asked.length, 0); }
        await page.close();
    }
    await browser.close();
    console.log('Passed AI image sign-in checks.');
})().catch(error => { console.error(error); process.exit(1); });

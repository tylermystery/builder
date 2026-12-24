// Checkout asks the server for its emails and only says "We emailed…" when they went out.
// Run against Netlify dev (or any static server) on :8889. Payments, reads and writes are fixtures.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');

async function run(browser, { name, submit, emailed, expected }) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    const requests = [];
    page.on('pageerror', error => errors.push(error.message));
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (request.method() !== 'GET') requests.push({ path: url.pathname, body: request.postDataJSON?.() });
        if (url.pathname === '/api/create-payment-intent') return route.fulfill({ json: { clientSecret: 'pi_test12345678_secret_x', paymentIntentId: 'pi_test12345678', processingFeeInCents: 100 } });
        if (/send-(payment-receipt|checkout-confirmation)$/.test(url.pathname)) {
            return emailed ? route.fulfill({ json: { ok: true, customerEmailed: true, storeEmailed: true } }) : route.fulfill({ status: 502, json: { error: 'x' } });
        }
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: { id: 'recSessionA', fields: {}, records: [] } });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async () => {
        document.getElementById('loading-message').hidden = true;
        document.getElementById('boot-skeleton')?.remove();
        document.documentElement.classList.remove('app-booting');
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        window.Stripe = () => ({
            elements: () => ({ create: () => ({ mount() {}, unmount() {}, on() {} }), submit: async () => ({}), update() {} }),
            confirmPayment: async () => ({ paymentIntent: { id: 'pi_test12345678', status: 'succeeded', amount: 3100 } }),
        });
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        const events = await import('/events.js');
        state.stores.all = [{ id: 'recShop', fields: { Name: 'Fixture shop' } }];
        state.ui.activeShopId = 'recShop';
        state.records.all = [{ id: 'recA', fields: { Name: 'Sunset paddle', Price: 30, Status: 'Available', Stores: ['recShop'], 'Item Type': 'Bookable Item' } }];
        invalidateRecordsIndex();
        state.cart.lockedItems = new Map([['recA', { quantity: 1 }]]);
        Object.assign(state.session, { id: 'recSessionA', isOwned: true, user: { ...state.session.user, id: 'me', name: 'Me', isAuthenticated: true, amountReceived: 0, paymentHistory: [] } });
        events.initializeEventListeners(new Map(), null, { enabledFilters: [] });
        state.ui.isInitializing = false;
        await (await import('/components/modal.js')).showCheckoutModal({ paymentOptions: 'FullOnly', terms: 'Terms.', enabledFilters: [], cartLabels: {} });
    });
    await page.fill('#customer-name', 'Pat');
    await page.fill('#customer-email', 'pat@example.test');
    await page.evaluate(id => (id === 'pay' ? document.getElementById('payment-form').requestSubmit() : document.getElementById('save-plan-checkout-btn').click()), submit);
    const message = page.locator('#payment-success-message');
    await message.getByText(expected).waitFor();
    if (!emailed) assert.doesNotMatch(await message.innerText(), /We emailed/);

    const sent = requests.filter(r => /send-(payment-receipt|checkout-confirmation)$/.test(r.path));
    assert.equal(sent.length, 1);
    if (submit === 'pay') {
        assert.deepEqual(sent[0], { path: '/api/send-payment-receipt', body: { paymentIntentId: 'pi_test12345678' } });
        const synced = requests.filter(r => r.path === '/api/create-payment-intent').at(-1).body;
        assert.equal(synced.sessionId, 'recSessionA');
        assert.equal(synced.customerEmail, 'pat@example.test');
    } else {
        assert.equal(sent[0].body.sessionId, 'recSessionA');
        assert.equal(sent[0].body.customerEmail, 'pat@example.test');
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    try {
        const results = await Promise.allSettled([
            run(browser, { name: 'paid', submit: 'pay', emailed: true, expected: 'We emailed your receipt to pat@example.test.' }),
            run(browser, { name: 'paid, email failed', submit: 'pay', emailed: false, expected: "Your payment went through, but we couldn't email your receipt." }),
            run(browser, { name: 'saved', submit: 'save', emailed: true, expected: 'We emailed pat@example.test a link' }),
            run(browser, { name: 'saved, email failed', submit: 'save', emailed: false, expected: "We couldn't send the confirmation email" })
        ]);
        const failed = results.filter(r => r.status === 'rejected');
        failed.forEach(r => console.error(r.reason));
        process.exitCode = failed.length ? 1 : 0;
    } finally { await browser.close(); }
})();

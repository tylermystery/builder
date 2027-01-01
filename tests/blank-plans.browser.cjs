// Run against any static server on :8889. All reads and writes use fixture data.
// The dashboard's "Blank plans": hidden unless allowed, lists first, deletes only after a yes.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

(async () => {
    const browser = await chromium.launch();
    try {
        for (const allowed of [false, true]) {
            const page = await browser.newPage();
            const deleted = [];
            let answer = false;
            page.on('dialog', dialog => (answer ? dialog.accept() : dialog.dismiss()));
            await page.route('**/blank-page', route => route.fulfill({ contentType: 'text/html', body: '<section id="s" hidden><div data-blank-plans></div></section>' }));
            await page.route('**/api/blank-plans*', route => {
                const url = new URL(route.request().url());
                if (!allowed) return route.fulfill({ status: 403, json: { error: 'No' } });
                if (route.request().method() === 'POST') { const { ids } = route.request().postDataJSON(); deleted.push(...ids); return route.fulfill({ json: { deleted: ids.length - 1, kept: 1 } }); }
                if (url.searchParams.has('check')) return route.fulfill({ json: { allowed: true } });
                const second = url.searchParams.has('offset');
                return route.fulfill({ json: { scanned: 800, offset: second ? null : 'next', plans: Array.from({ length: 30 }, (_, n) => ({ id: `rec${second}${n}`, createdAt: `2026-12-${String(n % 28 + 1).padStart(2, '0')}T10:00:00Z`, signedIn: n === 0 })) } });
            });
            await page.goto('http://localhost:8889/blank-page');
            await page.evaluate(async () => (await import('/components/blankPlans.js')).mountBlankPlans(document.getElementById('s')));
            assert.equal(await page.locator('#s').isVisible(), allowed);
            if (allowed) {
                await page.getByText('Find blank plans').click();
                await page.getByText('60 blank plans among 1,600 plans').waitFor();
                await page.getByText('See the list').click();
                assert.equal(await page.locator('li').count(), 60);
                await page.getByText('Delete 60 blank plans').click();
                assert.equal(deleted.length, 0, 'saying no deletes nothing');
                answer = true;
                await page.getByText('Delete 60 blank plans').click();
                await page.getByText('Deleted 58 blank plans. 2 were kept').waitFor();
                assert.equal(new Set(deleted).size, 60);
                assert.equal(await page.locator('li').count(), 0);
            }
            await page.close();
        }
        console.log('blank plans on the dashboard: ok');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

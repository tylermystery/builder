// Run against any static server on :8889. All reads and writes use fixture data.
// The whole app starting from an event's link: its cover is all anyone sees until the event is
// there, and what the page asks for early is what the app would have asked for.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

const id = (kind, number) => `rec${kind}${String(number).padStart(14 - kind.length, '0')}`;
const [PLAN, SHOP, OTHER, ME] = [id('Plan', 1), id('Shop', 1), id('Shop', 2), id('User', 1)];
const items = Array.from({ length: 150 }, (_, i) => ({ id: id('Item', i), fields: { Name: `Item ${i}`, Description: 'Fixture.', Price: 20, 'Pricing Type': 'Flat', 'Item Type': 'Bookable Item', Status: 'Available', Stores: [SHOP] } }));
const EMBER = { palette: 'ember', font: 'editorial', effect: 'aurora' };
const token = `x.${Buffer.from(JSON.stringify({ userId: ME, name: 'Me', email: 'me@example.com', exp: 4102444800 })).toString('base64url')}.x`;

async function visit(context, { address = `/?session=${PLAN}&view=present`, storeStyle = EMBER, style, broken = () => false } = {}) {
    const page = await context.newPage();
    page.setDefaultTimeout(25000);
    const asked = [], errors = [], alerts = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => { alerts.push(dialog.message()); void dialog.dismiss(); });
    const data = { lockedInItems: { [items[4].id]: { quantity: 1 }, [items[140].id]: { quantity: 1 } }, ideasItems: {}, eventDetails: { eventName: 'Disaster Dinner', date: '2027-06-05T19:00:00' }, guestCopy: true, guestPage: { join: 'rsvp', items: {}, ...(style && { style }) } };
    const plan = { id: PLAN, createdTime: '2026-01-01T00:00:00Z', fields: { Name: 'Disaster Dinner', Stores: [SHOP], Collaborators: [ME], 'Items with Variations': JSON.stringify(data) } };
    const stores = [{ id: OTHER, fields: { Name: "Tyler's Mystery Tours" } }, { id: SHOP, fields: { Name: 'Union Works', 'Store Details json': JSON.stringify({ style: storeStyle }) } }];
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        const path = url.pathname;
        if (!/^\/(api|\.netlify)\//.test(path)) return route.continue();
        if (route.request().method() === 'GET') asked.push(path + url.search);
        await new Promise(resolve => setTimeout(resolve, 150));
        if (broken(path + url.search)) return route.fulfill({ status: 404, json: { error: 'not found' } });
        const [, , , table, record] = path.split('/');
        let json = {};
        if (path.startsWith('/api/airtable-data/')) {
            json = { records: [] };
            if (table === 'Stores') json = { records: stores };
            else if (table === 'Sessions') json = record ? plan : { records: [plan] };
            else if (table.startsWith('tbl') && !url.searchParams.get('filterByFormula')) {
                const start = Number((url.searchParams.get('offset') || '').replace(/\D/g, ''));
                json = { records: items.slice(start, start + 100), ...(start + 100 < items.length && { offset: `itr${start + 100}` }) };
            }
        } else if (path === '/api/plan-rsvp') json = { open: true, canManage: false, counts: { yes: 0, maybe: 0, no: 0 }, mine: null, responses: [] };
        else if (path === '/api/plan-access') json = { role: 'guest', canManage: false, guests: [ME], members: [ME], shared: [] };
        return route.fulfill({ json }).catch(() => {});
    });
    // Every frame until the event is open: the cover, whole, or a note of what showed instead.
    await page.addInitScript(() => {
        window.frames_ = { uncovered: 0, covered: 0, first: null };
        const look = () => {
            const root = document.documentElement, cover = document.getElementById('event-cover');
            if (document.getElementById('main-header') && root.classList.contains('app-booting')) {
                const style = cover && getComputedStyle(cover);
                const whole = style && style.display !== 'none' && style.opacity === '1' && document.elementFromPoint(20, 20)?.closest('#event-cover') && document.elementFromPoint(innerWidth / 2, innerHeight - 30)?.closest('#event-cover');
                window.frames_[whole ? 'covered' : 'uncovered']++;
                if (whole) window.frames_.first ??= cover.classList.contains('is-coloured');
            }
            requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
    });
    await page.goto(`http://localhost:8889${address}`, { waitUntil: 'commit' });
    return { page, asked, errors, alerts, frames: () => page.evaluate(() => window.frames_),
        opened: () => page.waitForFunction(() => document.body?.classList.contains('presentation-active') && !document.documentElement.matches('.app-booting, .event-opening')) };
}
const colours = page => page.evaluate(() => document.documentElement.style.getPropertyValue('--event-cover'));

async function guest(browser, options, signedIn) {
    const context = await browser.newContext({ serviceWorkers: 'block', ...options });
    if (signedIn) await context.addInitScript(value => localStorage.setItem('jwt', value), token);
    const first = await visit(context);
    await first.page.locator('#event-cover').getByText('Disaster Dinner').waitFor();
    await first.page.locator('#event-cover').getByText('Saturday, June 5, 2027').waitFor();
    await first.page.locator('#event-cover.is-coloured').waitFor({ state: 'attached' });
    await first.opened();
    const seen = await first.frames();
    assert.ok(seen.covered > 0);
    assert.equal(seen.uncovered, 0, 'the store never shows first');
    assert.equal(seen.first, false, 'plain until the event’s colours are known, never someone else’s');
    assert.equal(await first.page.locator('#event-cover').isVisible(), false);
    assert.equal(await first.page.locator('#presentation-modal-overlay').getByText('Disaster Dinner').first().isVisible(), true);
    // What is asked for early is used, not asked for again: a changed field list would show here.
    const once = first.asked.filter(address => /airtable-data\/(Stores|Sessions|tbl|Tasks)/.test(address));
    assert.deepEqual(once.filter((address, i) => once.indexOf(address) !== i), []);
    assert.equal(once.filter(address => address.includes('/tbl') && !address.includes('filterByFormula')).length, 2, 'two pages of items');
    assert.equal(await first.page.evaluate(() => window.appState?.records?.all.length ?? 150), 150);
    assert.deepEqual([first.errors, first.alerts], [[], []]);
    const known = await colours(first.page);
    await first.page.close();

    const again = await visit(context);
    await again.opened();
    assert.equal((await again.frames()).first, true, 'the second time it starts in the event’s colours');
    assert.equal(await colours(again.page), known);
    await again.page.close();

    // The event's own look wins over its store's, and one without colours of its own stays plain.
    const own = await visit(context, { style: 'coastline' });
    await own.opened();
    const theirs = await colours(own.page);
    assert.ok(theirs && theirs !== known, 'the event’s own colours');
    await own.page.close();
    const plain = await visit(context, { storeStyle: '' });
    await plain.opened();
    assert.equal(await plain.page.evaluate(() => localStorage.getItem('eventCover')), null);
    await context.close();
    console.log(`${signedIn ? 'guest' : 'visitor'}: ok`);
}

/** The cover never stays in the way of a problem, or of the store. */
async function otherwise(browser, options) {
    const context = await browser.newContext({ serviceWorkers: 'block', ...options });
    const gone = await visit(context, { broken: address => address.includes('/Sessions/') });
    await gone.page.waitForFunction(() => window.__appBoot && document.body && !document.documentElement.matches('.app-booting, .event-opening'));
    assert.match(gone.alerts.join(), /Could not load the shared session/);
    assert.equal(await gone.page.locator('#event-cover').isVisible(), false);
    await gone.page.close();

    const shop = await visit(context, { address: `/?shopId=${SHOP}` });
    await shop.page.waitForFunction(() => window.__appBoot && !document.documentElement.classList.contains('app-booting'));
    assert.equal((await shop.frames()).covered, 0, 'a store opens as it always has');
    assert.equal(await shop.page.evaluate(() => window.__earlyData), undefined);
    assert.equal(await shop.page.locator('#main-header').isVisible(), true);
    assert.deepEqual(shop.errors, []);
    await context.close();
    console.log('otherwise: ok');
}

(async () => {
    const browser = await chromium.launch();
    try {
        const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
        await guest(browser, phone, false);
        await guest(browser, { viewport: { width: 1280, height: 850 }, colorScheme: 'dark' }, true);
        await otherwise(browser, phone);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });

// Run against any static server on :8889. All reads and writes use fixture data.
// A published event's full-screen page: its own look, what is planned, and RSVP, tickets or neither.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const SHOTS = process.env.EVENT_SHOTS;
const STORE = 'recStore111111111', EVENT = 'recEvent111111111', PLAN = 'recPlanE111111111';
const item = (id, Name) => ({ id, fields: { Name, Description: 'Fixture.', Price: 777, 'Item Type': 'Bookable Item', Stores: [STORE] } });
const LINEUP = [item('recA', 'Mocktail bar'), item('recB', 'Bandaroke'), item('recSecret', 'Surprise band')];

async function run(browser, { name, options, date = '2099-03-13', going = 14, tickets, hides = true, expect }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const data = {
        lockedInItems: { recA: { quantity: 1 }, ...(hides && { recSecret: { quantity: 1 } }) }, ideasItems: { recB: { quantity: 1 } },
        guestPage: { style: 'game-night', items: hides ? { recSecret: 'behind' } : {}, ...(tickets && { join: 'ticket', tickets }) }
    };
    const plan = { id: PLAN, fields: { Name: 'Garden party', 'Items with Variations': JSON.stringify(data), Collaborators: ['me'] } };
    const event = { id: EVENT, fields: { Name: 'Garden party', Description: 'Come along.', 'Item Type': 'Event', Status: 'Available', Date: date, Location: 'Atlanta', 'Location Details': '1 Secret Street', Stores: [STORE], LinkedSession: [PLAN], RSVPs: ['guest1'] } };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname.includes(`/Sessions/${PLAN}`)) return route.fulfill({ json: plan });
        if (url.pathname.includes('event-rsvp')) return route.fulfill({ json: { quantities: { guest1: going } } });
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { records: [] } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/?full=1');
    // The host is looking, and still gets the page the public gets.
    await page.evaluate(async ([STORE, event, lineup]) => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        localStorage.setItem('jwt', 'fixture');
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        Object.assign(state.session, { id: 'recOther', isOwned: true, user: { id: 'me', name: 'Me', isAuthenticated: true }, userProfiles: new Map([['guest1', 'Private Person']]), reactions: new Map(), completedItems: new Set(), archivedItems: new Set(), goalItems: new Set(), planItemOrder: [] });
        state.ui.activeShopId = STORE;
        state.stores.all = [{ id: STORE, fields: { Name: 'Test store', PublishPermission: ['me'] } }];
        state.records.all = [event, ...lineup];
        invalidateRecordsIndex();
        history.replaceState({}, '', `/item/garden-party-${event.id}?full=1`);
        const modal = await import('/components/modal.js');
        await modal.showDetailModal(event);
    }, [STORE, event, LINEUP]);

    await page.locator('.fv-hero').waitFor();
    await page.getByRole('heading', { name: expect.kind === 'ended' ? 'What was planned' : 'What’s happening' }).waitFor();
    const overlay = page.locator('#detail-modal-overlay');
    assert.equal(await overlay.getAttribute('data-event'), expect.kind);
    const hero = page.locator('.fv-hero');
    const counted = going >= 10 && expect.kind !== 'ended';
    if (counted) await hero.getByText(`${going} going`).waitFor();
    const opening = await hero.innerText();
    assert.match(opening, /Garden party/);
    assert.match(opening, /Test store/);
    if (!counted) assert.doesNotMatch(opening, /going/);
    for (const text of expect.opening) assert.ok(opening.includes(text), `the opening says “${text}”: ${opening}`);
    assert.equal(opening.includes('1 Secret Street'), !hides, 'the address shows only when nothing is hidden');

    // What is planned: no prices, nothing hidden, no names of people going.
    if (expect.kind !== 'ended') await page.getByRole('heading', { name: 'Still taking shape' }).waitFor();
    else await page.waitForTimeout(500);
    const planned = await page.locator('.fv-planned').allInnerTexts();
    assert.equal(planned.length, expect.kind === 'ended' ? 1 : 2);
    assert.match(planned[0], /Mocktail bar/);
    if (planned[1]) assert.match(planned[1], /Bandaroke/);
    const said = [opening, ...planned].join('\n');
    assert.doesNotMatch(said, /Surprise band|777|Private Person/);

    // The way to join.
    assert.equal(await hero.getByRole('button', { name: 'RSVP', exact: true }).count(), expect.kind === 'rsvp' ? 1 : 0);
    const buy = hero.getByRole('link', { name: 'Get tickets' });
    assert.equal(await buy.count(), expect.kind === 'ticket' ? 1 : 0);
    if (expect.kind === 'ticket') assert.match(await buy.getAttribute('href'), new RegExp(PLAN));

    // Its own look is worn while open, and leaves nothing behind.
    const look = () => page.evaluate(() => [document.documentElement.dataset.storePalette || '', document.getElementById('detail-modal-overlay').style.cssText.includes('--fv-')]);
    const worn = await look();
    assert.equal(worn[1], true);
    const wide = await page.evaluate(() => { const c = document.querySelector('#detail-modal-overlay .modal-content'); return c.scrollWidth - c.clientWidth; });
    assert.ok(wide <= 0, `${wide}px wider than the screen`);
    if (SHOTS) { await page.waitForTimeout(600); await page.screenshot({ path: `${SHOTS}/${name}.png` }); }
    await page.locator('#modal-close-btn').click();
    await page.locator('.fv-hero').waitFor({ state: 'detached' });
    const after = await look();
    assert.notEqual(after[0], worn[0]);
    assert.equal(after[1], false);
    assert.equal(await overlay.getAttribute('data-event'), null);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    const computer = { viewport: { width: 1280, height: 900 } }, phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
    try {
        await Promise.all([
            run(browser, { name: 'rsvp-computer', options: computer, expect: { kind: 'rsvp', opening: ['March 13, 2099'] } }),
            run(browser, { name: 'rsvp-phone', options: phone, going: 9, hides: false, expect: { kind: 'rsvp', opening: ['March 13, 2099'] } }),
            run(browser, { name: 'tickets-computer', options: computer, tickets: { general: { price: 25, onSale: true } }, expect: { kind: 'ticket', opening: ['$25'] } }),
            run(browser, { name: 'ended-phone', options: phone, date: '2020-03-13', expect: { kind: 'ended', opening: ['This event has ended'] } })
        ]);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });

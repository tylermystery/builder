// Run against any static server on :8889. All reads and writes use fixture data.
// The presentation view for a signed-out visitor, a signed-in guest and a host: the plan menu, the
// plan status line, and what clicking the date or description does.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const SHOTS = process.env.GUEST_SHOTS;

async function run(browser, { who, options }) {
    const name = `${who}-${options.isMobile ? 'phone' : 'computer'}`;
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const message = (id, Content, extra = {}) => ({ id, fields: { Content, SenderID: 'recHost', 'Session ID': 'recPlanA', Timestamp: '2026-12-01T00:00:00Z', ...extra } });
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { records: /message|chat/i.test(url.pathname) ? [message('recM1', 'Where do we park?'), message('recM2', 'What should we bring?')] : [] } });
        if (url.pathname === '/api/task-archives') return route.fulfill({ json: { archived: [], itemLinks: {} } });
        if (url.pathname === '/api/plan-access') return route.fulfill({ json: { role: who === 'host' ? 'owner' : 'guest', canManage: who === 'host', guests: ['recMe'], members: ['recHost', 'recMe'], shared: [] } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async role => {
        document.getElementById('loading-message').hidden = true;
        document.getElementById('boot-skeleton')?.remove();
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        if (role !== 'visitor') localStorage.setItem('jwt', 'fixture');
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        const planRole = await import('/utils/planRole.js');
        (await import('/auth.js')).setupAuthEventListeners();
        Object.assign(state.session, {
            id: 'recPlanA', isOwned: role === 'host', loadedCollaborators: ['recHost'], userProfiles: new Map([['recHost', 'Host']]), reactions: new Map(),
            user: { id: role === 'visitor' ? 'temp' : 'recMe', name: role === 'visitor' ? '' : 'Me', isAuthenticated: role !== 'visitor' },
            completedItems: new Set(['recA']), archivedItems: new Set(), goalItems: new Set(), planItemOrder: ['recA', 'recB', 'recC'], relatedGroups: []
        });
        state.permissions = { ...state.permissions, currentRole: role === 'host' ? 'Owner' : 'viewer', isLoading: false };
        const details = state.eventDetails.combined;
        details.set('eventName', 'Garden party').set('date', '2027-06-05T12:00:00').set('goals', 'An afternoon outside with games.').set('_taskStatuses', { 'detail:date': 'gtg', 'detail:goals': 'needs-attention' });
        state.cart.lockedItems = new Map(['recA', 'recB', 'recC'].map(id => [id, { quantity: 1 }]));
        state.records.all = ['recA', 'recB', 'recC'].map((id, i) => ({ id, fields: { Name: `Activity ${i + 1}`, Description: 'Fixture.', Price: 40, 'Item Type': 'Bookable Item' } }));
        state.tasks.byProject.set('recPlanA', []);
        invalidateRecordsIndex();
        planRole.initPlanRole();
        const presentation = await import('/components/presentation.js');
        presentation.setupPresentationEventListeners();
        await presentation.showPresentationView();
        await planRole.loadPlanRole('recPlanA');
        planRole.showPlanRole();
    }, who);
    const guest = who !== 'host';
    const signedIn = who !== 'visitor';
    const shot = async part => { if (SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `${SHOTS}/${name}-${part}.png` }); } };

    if (!guest) await page.getByRole('button', { name: 'Show or hide the details' }).click();
    // The status line: what's left, and how much is settled. It is for the hosts.
    assert.equal(await page.locator('.plan-completion-status').isVisible(), !guest);
    await page.waitForFunction(() => /% done/.test(document.querySelector('.plan-completion-status').textContent));
    assert.match(await page.locator('.plan-completion-status').textContent(), /^\d+ to do · \d+% done$/);
    assert.equal(await page.locator('.plan-completion-detail').isVisible(), false);

    // The date and description.
    const popup = page.locator('#task-detail-modal-overlay');
    const note = page.locator('.guest-detail-note');
    if (guest) {
        await page.locator('#summary-event-date .detail-content').click();
        assert.equal(await note.innerText(), 'Date and time: Confirmed');
        await page.locator('#summary-event-notes .detail-content').click();
        assert.deepEqual(await note.allInnerTexts(), ['Date and time: Confirmed', 'Description: TBD']);
        await shot('status');
        await page.locator('#summary-event-date .detail-content').click();
        assert.equal(await note.count(), 1, 'a second click hides it');
        assert.equal(await popup.count(), 0);
        assert.doesNotMatch(await page.locator('.itinerary-event-meta').innerHTML(), /Needs attention|To do|Done/);
    } else {
        await page.locator('#summary-event-date .task-status-btn').click();
        await popup.getByText('Task Details').waitFor();
        await page.locator('#task-detail-done-btn').click();
        await popup.waitFor({ state: 'detached' });
        assert.equal(await note.count(), 0);
    }

    // The menu.
    await page.evaluate(() => { document.body.classList.add('workspace-ready'); document.getElementById('main-header').style.display = 'block'; });
    await page.locator(guest ? '#event-menu-btn' : '#presentation-plan-menu-btn').click();
    const menu = page.locator('#presentation-plan-menu');
    const option = text => menu.getByRole('menuitem', { name: text });
    await shot('menu');
    assert.equal(await option('Invite Collaborator').count(), guest ? 0 : 1);
    if (guest) assert.equal(await option(/New Plan|Go Live/).count(), 0);
    else {
        await menu.getByText('More', { exact: true }).click();
        for (const text of ['New Plan', 'Go Live', 'Copy Link']) assert.equal(await option(text).isDisabled(), false, text);
        assert.equal(await option(/My Plans|Updates|My Calendar|My account/).count(), 0, 'those are behind their photo');
        await page.keyboard.press('Escape');
    }
    if (guest) await option(signedIn ? 'My account' : 'Sign in').click(); else await page.locator('#user-profile-button').click();
    await page.locator('#user-modal-overlay.active').waitFor();
    await page.waitForTimeout(400);
    assert.ok(await page.evaluate(() => !!document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('#user-modal-overlay')), 'sign-in opens above the plan');
    await shot('account');
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    const computer = { viewport: { width: 1280, height: 850 } };
    const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
    try {
        for (const [who, options] of [['visitor', phone], ['guest', computer], ['host', computer], ['visitor', computer]]) await run(browser, { who, options });
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });

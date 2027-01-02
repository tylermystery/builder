// Run against any static server on :8889. All reads and writes use fixture data.
// Changing one item's schedule leaves the others alone; a guest opening a plan or trying to change
// it never gets a pop-up; collaborators see the date and description under the plan status.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const SHOTS = process.env.EDIT_SHOTS;

async function run(browser, { who, options, server = 'ok' }) {
    const name = `${who}-${options.isMobile ? 'phone' : 'computer'}${server === 'ok' ? '' : `-${server}`}`;
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [], dialogs = [], writes = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', d => { dialogs.push(d.message()); return d.accept(); });
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const items = ['recA', 'recB', 'recC'];
    const stored = JSON.stringify({ ideasItems: {}, lockedInItems: Object.fromEntries(items.map(id => [id, { quantity: 2, selections: { group0: 0 }, selectedOptionIndex: 0 }])), eventDetails: { eventName: 'Garden party' }, itemReactions: {} });
    await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/api/plan-write') {
            writes.push(request.postDataJSON());
            if (server === 'refuses' || who === 'visitor') return route.fulfill({ status: 403, json: { error: 'You do not have permission to make this plan change' } });
            return route.fulfill({ json: { id: 'recPlanA', fields: {} } });
        }
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: /recPlanA$/.test(url.pathname) ? { id: 'recPlanA', fields: { Collaborators: ['recHost'], 'Items with Variations': stored } } : { records: [] } });
        if (url.pathname === '/api/task-archives') return route.fulfill({ json: { archived: [], itemLinks: {} } });
        if (url.pathname === '/api/plan-access') return route.fulfill({ json: { role: who === 'host' ? 'owner' : 'guest', canManage: who === 'host', guests: ['recMe'], members: ['recHost', 'recMe'], shared: [] } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ({ role, ids, unknownRole, stored }) => {
        document.getElementById('loading-message').hidden = true;
        document.getElementById('boot-skeleton')?.remove();
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        if (role !== 'visitor') localStorage.setItem('jwt', 'fixture');
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        const planRole = await import('/utils/planRole.js');
        const events = await import('/events.js');
        const api = await import('/api.js');
        (await import('/components/planSync.js')).initializePlanSync();
        window.triggerSave = events.triggerSave;
        // Stands in for the calendar, which is loaded from elsewhere.
        window.flatpickr = (input, config) => ({
            config, selectedDates: [], open() {}, redraw() {}, destroy() {},
            setDate(value, tell) {
                this.selectedDates = value ? [new Date(value)] : [];
                input.value = value ? this.selectedDates[0].toDateString() : '';
                if (tell) config.onChange(this.selectedDates, input.value, this);
            }
        });
        Object.assign(state.session, {
            id: 'recPlanA', isOwned: role === 'host', loadedCollaborators: ['recHost'], userProfiles: new Map([['recHost', 'Host']]), reactions: new Map(),
            user: { id: role === 'visitor' ? 'temp' : 'recMe', name: role === 'visitor' ? '' : 'Me', isAuthenticated: role !== 'visitor' },
            completedItems: new Set(), archivedItems: new Set(), goalItems: new Set(), planItemOrder: ids, relatedGroups: []
        });
        state.permissions = { ...state.permissions, currentRole: role === 'host' ? 'Owner' : 'viewer', isLoading: false };
        state.records.all = ids.map((id, i) => ({ id, fields: { Name: `Activity ${i + 1}`, Description: 'Fixture.', Price: 40, 'Item Type': 'Bookable Item', Options: 'Small, $40\nLarge, $50' } }));
        state.tasks.byProject.set('recPlanA', []);
        invalidateRecordsIndex();
        state.ui.isInitializing = false;
        await api.refreshSessionFromRemote({ force: true, reason: 'readonly' }); // the plan as stored
        planRole.initPlanRole();
        if (!unknownRole) await planRole.loadPlanRole('recPlanA');
        const presentation = await import('/components/presentation.js');
        events.initializeEventListeners(new Map(), null, { enabledFilters: [], cartLabels: {} });
        state.ui.isInitializing = false;
        await presentation.showPresentationView();
        window.fixture = { state, events, api };
    }, { role: who, ids: items, unknownRole: server === 'refuses', stored });
    const shot = async part => { if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${SHOTS}/${name}-${part}.png` }); } };
    const plan = () => page.evaluate(() => Object.fromEntries([...window.fixture.state.cart.lockedItems].map(([id, info]) => [id, { start: info.itemStartTime, duration: info.itemDuration, date: info.itemDate, option: JSON.stringify(info.selections) }])));
    const toast = page.locator('#toast-notification.show');
    const open = async id => {
        await page.evaluate(async i => (await import('/components/modal.js')).showDetailModal(window.fixture.state.records.all.find(r => r.id === i)), id);
        await page.locator('#detail-modal-overlay.active').waitFor();
        if (who === 'host' && await page.locator('#modal-time-toggle').getAttribute('aria-expanded') !== 'true') await page.locator('#modal-time-toggle').click();
    };

    // What the app does by itself as a plan opens: note who is here, and save.
    await page.evaluate(() => { window.fixture.state.session.userProfiles.set('temp-2', 'Someone'); window.fixture.events.triggerSave(); });
    await page.waitForTimeout(2300);
    if (who !== 'host') {
        assert.equal(await toast.count(), 0, 'nothing is said as a guest opens the plan');
        if (server === 'ok') assert.equal(writes.length, 0, 'a guest has nothing to save');
    }

    if (server === 'refuses') {
        assert.equal(writes.length, 1);
        assert.equal(await page.evaluate(() => document.body.classList.contains('plan-guest')), true, 'the page learns they are a guest');
    } else if (who === 'host') {
        // One item's schedule, after others were opened.
        await open('recA'); await open('recB');
        await page.locator('#modal-item-start-time').selectOption('7:00 PM');
        await page.locator('#modal-item-duration').selectOption('90');
        await page.locator('#modal-item-date').click();
        await page.waitForFunction(() => document.getElementById('modal-item-date')._flatpickr);
        await page.evaluate(() => document.getElementById('modal-item-date')._flatpickr.setDate('2027-06-05T12:00:00', true));
        await open('recC');
        assert.equal(await page.locator('#modal-item-date').inputValue(), '', 'another item doesn’t show that date');
        assert.equal(await page.locator('#modal-item-start-time').inputValue(), '');
        await page.locator('#modal-item-start-time').selectOption('9:00 AM');
        const after = await plan();
        assert.deepEqual([after.recA.start, after.recA.duration, after.recA.date], [undefined, undefined, undefined]);
        assert.deepEqual([after.recB.start, after.recB.duration], ['7:00 PM', 90]);
        assert.ok(after.recB.date?.startsWith('2027-06-05'));
        assert.deepEqual([after.recC.start, after.recC.date], ['9:00 AM', undefined]);
        // The button still updates everything.
        await open('recB');
        await page.locator('#modal-item-apply-all-btn').click();
        assert.deepEqual(Object.values(await plan()).map(item => item.start), ['7:00 PM', '7:00 PM', '7:00 PM']);
        assert.equal(dialogs.length, 1, 'it asks first');
        await page.evaluate(async () => (await import('/components/modal.js')).hideDetailModal());

        // The date and description count in the plan status, and each has its button in the details.
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('plan-messages-loaded', { detail: { sessionId: 'recPlanA', records: [] } })));
        await page.evaluate(async () => (await import('/components/presentation/headerGlance.js')).openHeader());
        const line = page.locator('.plan-completion-status');
        await page.waitForFunction(() => /% done/.test(document.querySelector('.plan-completion-status').textContent));
        assert.equal(await line.innerText(), '5 to do · 0% done', 'three items, the date and the description');
        assert.doesNotMatch(await page.locator('#plan-completion-summary').innerText(), /Event date|Description/);
        assert.match(await page.locator('#summary-event-notes').innerText(), /No description yet/);
        await shot('status');
        await page.locator('#summary-event-date .task-status-btn').click();
        const popup = page.locator('#task-detail-modal-overlay');
        await popup.getByRole('button', { name: /Done/ }).click();
        await page.locator('#task-detail-done-btn').click();
        await popup.waitFor({ state: 'detached' });
        assert.equal(await line.innerText(), '4 to do · 20% done');
        await shot('settled');
    } else {
        assert.doesNotMatch(await page.locator('.itinerary-header').innerText(), /No (?:date|description) yet/);
        const before = await plan();
        await open('recA');
        await page.waitForTimeout(700);
        assert.equal(await toast.count(), 0, 'nothing is said for only opening an item');
        await page.locator('#modal-options-container .option-btn').nth(1).click();
        await toast.waitFor();
        assert.match(await toast.innerText(), /You’re a guest on this/);
        await shot('option');
        const box = await toast.boundingBox();
        assert.ok(box.y > options.viewport.height * 0.6 && box.x >= 0 && box.x + box.width <= options.viewport.width, `the message is at the bottom: ${JSON.stringify(box)}`);
        assert.equal(await page.locator('#modal-item-start-time').isVisible(), false, 'guests have no schedule to set');
        await page.locator('#modal-item-start-time').evaluate(select => { select.value = '7:00 PM'; select.dispatchEvent(new Event('change', { bubbles: true })); });
        assert.equal(await page.locator('#modal-item-start-time').inputValue(), '', 'the saved schedule is shown again');
        await page.waitForTimeout(700);
        assert.deepEqual(await plan(), before);
        assert.equal(writes.length, 0);
        // A change made some other way is undone, with the same message.
        await page.waitForTimeout(3500);
        await page.evaluate(() => { window.fixture.state.cart.lockedItems.get('recB').quantity = 9; window.fixture.events.triggerSave(); });
        await page.waitForFunction(() => window.fixture.state.cart.lockedItems.get('recB').quantity === 2);
        assert.match(await toast.innerText(), /You’re a guest on this/);
    }
    if (who !== 'host') assert.deepEqual(dialogs, []);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    const computer = { viewport: { width: 1280, height: 850 } };
    const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
    try {
        // Two at a time: each has its own page and its own fixture data.
        const setups = [{ who: 'host', options: computer }, { who: 'host', options: phone }, { who: 'guest', options: computer }, { who: 'visitor', options: phone }, { who: 'guest', options: computer, server: 'refuses' }];
        const next = async () => { while (setups.length) await run(browser, setups.shift()); };
        await Promise.all([next(), next()]);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });

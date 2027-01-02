// Run against any static server on :8889. All data is made up; the calendar endpoint is the real one, with its sources and storage in memory.
// The calendar: months, weeks and lists, switches, tasks without a date, changing tasks, the link for Google, and visitors who aren't signed in.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const SHOTS = process.env.CONVERSATION_SHOTS;
const ME = 'recMe11111111111', PAT = 'recPat1111111111', BOAT = 'recPlanA11111111', PARTY = 'recPlanB11111111', CAMP = 'recPlanC11111111', FUN = 'recStoreA1111111', TREK = 'recStoreB1111111';

async function run(browser, { name, options }) {
    const phone = !!options.hasTouch;
    const context = await browser.newContext({ ...options, timezoneId: 'America/New_York', locale: 'en-US' });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.clock.setFixedTime(new Date('2027-01-13T17:00:00Z'));
    const shot = async label => { if (SHOTS) { await page.waitForTimeout(250); await page.screenshot({ path: `${SHOTS}/calendar-${name}-${label}.png` }); } };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    process.env.JWT_SECRET ||= 'test-secret';
    const { createMyCalendarHandler } = await import(path.resolve('netlify/functions/my-calendar.mjs'));
    const { createCalendarFeedHandler } = await import(path.resolve('netlify/functions/calendar-feed.mjs'));
    const { gatherCalendar } = await import(path.resolve('netlify/functions/utils/my-calendar.mjs'));
    const plan = (id, Name, Store, Date, details = {}) => ({ id, fields: { Name, Collaborators: [ME, PAT], Stores: Store ? [Store] : [], Date, 'Items with Variations': JSON.stringify({ eventDetails: details }) } });
    const task = (id, Name, planId, DueDate, extra = {}) => ({ id, fields: { Name, Status: 'pending', ProjectId: [planId], Assignee: [ME], DueDate, ...extra } });
    const tasks = [task('recTaskLate11111', 'Pay the deposit', BOAT, '2027-01-08', { Priority: 'High' }), task('recTaskBoats1111', 'Book the boats', BOAT, '2027-01-15'), task('recTaskTents1111', 'Borrow tents', CAMP, '2027-01-15'), task('recTaskMenu11111', 'Choose the menu', BOAT, '2027-01-15'),
        task('recTaskIce111111', 'Buy ice', BOAT, '2027-01-15'), task('recTaskSoon11111', 'Write the invitation', BOAT, null), task('recTaskDone11111', 'Call the marina', BOAT, '2027-01-12', { Status: 'completed' }), task('recTaskTheirs111', 'Pat’s errand', BOAT, '2027-01-14', { Assignee: [PAT] })];
    const events = [{ id: 'recEventMarket11', fields: { Name: 'Night market', 'Item Type': 'Event', Status: 'Available', Date: '2027-01-23', Time: '6 - 10 pm', Stores: [FUN] } }, { id: 'recEventJazz1111', fields: { Name: 'Jazz on the pier', 'Item Type': 'Event', Status: 'Available', Date: '2027-01-29', Start_time: '7:00 PM', Duration: '2', Stores: [TREK], RSVPs: [ME] } }];
    const read = { plans: async () => [plan(BOAT, 'Boat day', FUN, '2027-01-16', { startTime: '11:00 AM', duration: '5', location: 'Pier 1' }), plan(PARTY, 'Jo’s birthday', FUN, '2027-01-20', { startTime: '10:00 PM', duration: '4' }), plan(CAMP, 'Winter camp', TREK, '')],
        plansById: async () => [], tasks: async (user, others) => structuredClone(tasks.filter(one => others || one.fields.Assignee.includes(user))), events: async () => events, stores: async () => [[FUN, 'Fun shop'], [TREK, 'Trek & trail']].map(([id, Name]) => ({ id, fields: { Name } })),
        role: async (user, { id }) => (id === PARTY ? 'guest' : 'owner'), shared: async () => new Set(), dueTimes: async wanted => new Map(tasks.filter(one => wanted.includes(one.id) && one.fields.DueTime).map(one => [one.id, one.fields.DueTime])), rsvp: async () => ({ answers: {} }), orders: async () => [] };
    const saved = new Map();
    const records = { read: async key => structuredClone(saved.get(key) ?? null), change: async (key, change) => { const next = await change(structuredClone(saved.get(key) ?? null)); if (next !== undefined) saved.set(key, structuredClone(next)); return saved.get(key) ?? null; } };
    const now = new Date('2027-01-13T17:00:00Z');
    const setup = { records, gather: (user, prefs) => gatherCalendar(user, prefs, { read, now }), origin: () => 'https://live.test', now: () => now };
    const mine = createMyCalendarHandler({ ...setup, authenticate: request => (request.headers.get('authorization') === `Bearer ${ME}` ? { id: ME } : null) });
    const feed = createCalendarFeedHandler(setup);
    const writes = [];
    let fail = false, failWrite = false;

    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/api/my-calendar') {
            if (fail) return route.fulfill({ status: 503, json: { error: 'Your calendar couldn’t be loaded. Please try again.' } });
            const answer = await mine(new Request(request.url(), { method: request.method(), headers: request.headers(), ...(request.postData() && { body: request.postData() }) }));
            return route.fulfill({ status: answer.status, json: await answer.json() });
        }
        if (url.pathname === '/api/plan-write') {
            const { table, record, data } = request.postDataJSON();
            if (failWrite) return route.fulfill({ status: 500, json: { error: 'no' } });
            writes.push({ table, record, fields: data.fields });
            const found = tasks.find(one => one.id === record);
            Object.assign(found.fields, data.fields);
            return route.fulfill({ json: found });
        }
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    const start = async signedIn => {
        await page.goto('http://localhost:8889/');
        await page.evaluate(async ({ ME, FUN, signedIn, events }) => {
            document.getElementById('loading-message').hidden = true;
            document.querySelectorAll('link[as="style"]').forEach(link => { link.rel = 'stylesheet'; });
            if (signedIn) localStorage.setItem('jwt', ME); else localStorage.removeItem('jwt');
            const { state } = await import('/state.js');
            Object.assign(state.session, { id: null, user: { id: signedIn ? ME : null, name: 'Morgan', isAuthenticated: signedIn } });
            state.ui.activeShopId = FUN;
            state.stores.all = [{ id: FUN, fields: { Name: 'Fun shop' } }];
            state.records.all = events;
            const { openCalendar } = await import('/components/calendarView.js');
            window.openIt = () => openCalendar(null);
            await openCalendar(null);
        }, { ME, FUN, signedIn, events });
    };
    const calendar = page.locator('#my-calendar'), main = calendar.locator('.mycal-main'), trays = calendar.locator('.mycal-trays');
    const dayCell = day => main.locator(`.mycal-day[data-drop="${day}"]`);
    const agenda = main.locator('.mycal-agenda');
    const entry = text => calendar.locator('.mycal-entry', { hasText: text });
    const toggle = async text => { const filters = calendar.locator('[data-filters]'); if (phone && await filters.getAttribute('aria-expanded') !== 'true') await filters.click(); await calendar.locator('.mycal-switch', { hasText: text }).first().click(); };
    const waitFor = async (test, what) => { for (let i = 0; i < 60; i += 1) { if (await test()) return; await page.waitForTimeout(100); } assert.fail(what); };
    const fits = async what => assert.ok(await calendar.evaluate(e => [e, e.querySelector('.mycal-head'), e.querySelector('.mycal-main')].every(one => one.scrollWidth <= one.clientWidth + 1)), `${what} fits`);

    // ----- The month, today first. Choosing a day lists it.
    await start(true);
    await dayCell('2027-01-15').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('calendar'), '1');
    assert.equal(await calendar.locator('.mycal-when').innerText(), 'January 2027');
    assert.match(await agenda.innerText(), /Today, January 13/);
    await fits('the month');
    await shot('month');
    await dayCell('2027-01-15').locator('.mycal-num').click();
    assert.deepEqual((await agenda.locator('b').allTextContents()), ['Book the boats', 'Borrow tents', 'Buy ice', 'Choose the menu']);
    if (!phone) assert.equal(await dayCell('2027-01-15').locator('.mycal-chip').count(), 4);
    await dayCell('2027-01-21').locator('.mycal-num').click();
    assert.match(await agenda.innerText(), /Jo’s birthday[\s\S]*10 PM – 2 AM[\s\S]*Not answered yet/, 'a party past midnight is on both days');
    await dayCell('2027-01-29').locator('.mycal-num').click();
    assert.match(await agenda.innerText(), /Jazz on the pier[\s\S]*7 – 9 PM[\s\S]*Going/);
    assert.match(await trays.innerText(), /OVERDUE 1[\s\S]*Pay the deposit[\s\S]*NO DATE YET 1[\s\S]*Write the invitation/i);

    // ----- Switches: kinds, projects and stores. They are saved.
    const has = async (day, text) => (await dayCell(day).locator('.mycal-num').getAttribute('aria-label')).includes(text);
    await toggle('Winter camp');
    assert.ok(await has('2027-01-15', '3 entries'));
    await toggle('Winter camp');
    assert.ok(await has('2027-01-15', '4 entries'));
    await toggle('Trek & trail');
    assert.ok(await has('2027-01-15', '3 entries') && !await has('2027-01-29', 'entr'));
    await toggle('Trek & trail');
    await toggle('Everyone’s tasks');
    await waitFor(() => has('2027-01-14', '1 entry'), 'Pat’s task');
    await toggle('Public events at Fun shop');
    await waitFor(() => has('2027-01-23', '1 entry'), 'the market');
    await toggle('Finished tasks');
    await waitFor(() => has('2027-01-12', '1 entry'), 'what is done');
    await waitFor(() => saved.get(`user/${ME}`)?.prefs.done === true, 'saved');
    assert.deepEqual(saved.get(`user/${ME}`).prefs, { tasks: true, others: true, done: true, events: true, rsvps: true, publicStores: [FUN], hiddenPlans: [], hiddenStores: [] });
    await shot('switches');
    if (phone) assert.equal(await trays.locator('.mycal-drag-words').isVisible(), false, 'no dragging on a phone');
    fail = true;
    await toggle('RSVPs and invitations');
    await calendar.getByText('That switch couldn’t be saved').waitFor();
    assert.ok(await calendar.locator('[data-kind="rsvps"]').isChecked(), 'it goes back');
    fail = false;
    for (const text of ['Everyone’s tasks', 'Public events at Fun shop', 'Finished tasks']) await toggle(text);
    await waitFor(() => saved.get(`user/${ME}`)?.prefs.done === false, 'saved');
    if (phone) await calendar.locator('[data-filters]').click();

    // ----- A task: give it a date, take that back, finish it. What can't be saved goes back.
    const sheet = page.locator('.mycal-detail');
    await trays.locator('.mycal-entry', { hasText: 'Write the invitation' }).click();
    await sheet.locator('input[type="date"]').fill('2027-01-19');
    await shot('task');
    assert.equal(await sheet.getByRole('link').getAttribute('href'), `/?session=${BOAT}&chat=tasks`);
    await sheet.locator('[data-close]').click();
    await calendar.getByText('is due Tue, Jan 19').waitFor();
    assert.deepEqual(writes.at(-1), { table: 'Tasks', record: 'recTaskSoon11111', fields: { DueDate: '2027-01-19' } });
    assert.ok(await has('2027-01-19', '1 entry'));
    await calendar.locator('[data-undo]').click();
    await calendar.getByText('Undone.').waitFor();
    assert.deepEqual(writes.at(-1).fields, { DueDate: null });
    // With a time, which is the plan's (Pacific) wherever it is read; undoing takes both back.
    await entry('Write the invitation').first().click();
    assert.ok(await sheet.locator('input[type="time"]').isDisabled(), 'a time is for a day');
    await sheet.locator('input[type="date"]').fill('2027-01-19');
    await sheet.locator('input[type="time"]').fill('15:30');
    await shot('task-time');
    await sheet.locator('[data-close]').click();
    await calendar.getByText('is due Tue, Jan 19 at 3:30 PM PT').waitFor();
    assert.deepEqual(writes.at(-1).fields, { DueDate: '2027-01-19', DueTime: '15:30' });
    await dayCell('2027-01-19').locator('.mycal-num').click();
    assert.match(await agenda.innerText(), /3:30[\s\S]*Write the invitation|Write the invitation[\s\S]*3:30/);
    await calendar.locator('[data-undo]').click();
    await calendar.getByText('Undone.').waitFor();
    assert.deepEqual(writes.at(-1).fields, { DueDate: null, DueTime: null });
    await entry('Pay the deposit').first().click();
    await sheet.locator('[data-done]').click();
    await waitFor(async () => !(await trays.innerText()).includes('Pay the deposit'), 'done leaves the late ones');
    assert.deepEqual(writes.at(-1).fields, { Status: 'completed' });
    failWrite = true;
    await entry('Write the invitation').first().click();
    await sheet.locator('[data-done]').click();
    await calendar.getByText('couldn’t be saved').waitFor();
    assert.match(await trays.innerText(), /Write the invitation/);
    failWrite = false;
    if (!phone) {
        await trays.locator('.mycal-entry', { hasText: 'Write the invitation' }).dragTo(dayCell('2027-01-22'));
        await calendar.getByText('is due Fri, Jan 22').waitFor();
        assert.deepEqual(writes.at(-1).fields, { DueDate: '2027-01-22' });
    }
    // An event isn't a task: it opens, and that is all.
    await dayCell('2027-01-16').locator('.mycal-num').click();
    await agenda.locator('.mycal-entry', { hasText: 'Boat day' }).click();
    assert.equal(await sheet.locator('input, [data-done]').count(), 0);
    assert.match(await sheet.innerText(), /11 AM – 4 PM[\s\S]*Pier 1/);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    assert.equal(await calendar.count(), 1, 'the calendar stays open');

    // ----- Weeks and the list; moving through time.
    await calendar.locator('[data-view="week"]').click();
    await main.locator('.mycal-week-day').first().waitFor();
    assert.equal(await calendar.locator('.mycal-when').innerText(), 'Jan 10 – Jan 16');
    await fits('the week');
    await shot('week');
    await calendar.locator('[data-go="next"]').click();
    assert.equal(await calendar.locator('.mycal-when').innerText(), 'Jan 17 – Jan 23');
    await calendar.locator('[data-go="today"]').click();
    await calendar.locator('[data-view="list"]').click();
    assert.match(await main.innerText(), /January 15[\s\S]*Book the boats[\s\S]*January 16[\s\S]*Boat day/);
    await shot('list');
    await calendar.locator('[data-view="month"]').click();
    for (const month of ['February 2027', 'March 2027']) { await calendar.locator('[data-go="next"]').click(); assert.equal(await calendar.locator('.mycal-when').innerText(), month); }
    await calendar.locator('[data-go="today"]').click();

    // ----- The private link, for Google and others.
    await calendar.locator('[data-sync]').click();
    const sync = page.locator('.mycal-sync');
    await sync.getByRole('button', { name: 'Get my private link' }).click();
    const google = sync.getByRole('link', { name: 'Add to Google Calendar' });
    await google.waitFor();
    const cid = new URL(await google.getAttribute('href')).searchParams.get('cid');
    assert.match(cid, /^webcal:\/\/live\.test\/calendar-feed\/.+\.ics$/);
    assert.match(await sync.innerText(), /on a preview[\s\S]*No calendar app has read it yet/);
    await shot('sync');
    const file = await (await feed(new Request(cid.replace('webcal', 'https'), { headers: { 'user-agent': 'Google-Calendar-Importer' } }))).text();
    assert.match(file, /☐ Book the boats · Boat day/);
    assert.ok(!file.includes('Pat’s errand') && !file.includes('Night market'), 'what is off isn’t in it');
    await sync.getByRole('button', { name: 'Turn off' }).click();
    await sync.getByRole('button', { name: 'Yes, turn it off' }).click();
    await sync.getByText('Turned off').waitFor();
    assert.equal((await feed(new Request(cid.replace('webcal', 'https')))).status, 404);
    await sync.locator('[data-close]').click();

    // ----- In the dark. Closing tidies the address.
    await page.evaluate(() => { document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" href="/css/dark/index.css">'); document.documentElement.dataset.theme = 'dark'; });
    await page.waitForTimeout(400);
    await shot('dark');
    await calendar.locator('[data-close]').click();
    await calendar.waitFor({ state: 'detached' });
    assert.equal(new URL(page.url()).searchParams.get('calendar'), null);

    // ----- When it doesn't load there is a way to try again.
    fail = true;
    await start(true);
    await main.getByText('couldn’t be loaded').waitFor();
    fail = false;
    await main.locator('[data-retry]').click();
    await dayCell('2027-01-15').waitFor();

    // ----- Signed out: only public events, and a way to sign in.
    await start(false);
    await dayCell('2027-01-23').waitFor();
    assert.equal(await calendar.locator('#mycal-title').innerText(), 'Events calendar');
    assert.ok(await has('2027-01-23', '1 entry') && await has('2027-01-29', '1 entry') && !await has('2027-01-15', 'entr'));
    assert.equal(await calendar.locator('[data-sync]').isVisible(), false);
    await shot('signed-out');
    assert.equal(await calendar.locator('[data-sign-in]').isVisible(), true);

    // The button in the plans panel opens it too.
    await calendar.locator('[data-close]').click();
    await page.evaluate(() => { const panel = document.getElementById('wtf-plans-panel'); panel.style.display = 'flex'; panel.classList.add('open'); });
    await page.locator('.wtf-plans-calendar-btn[data-open-calendar]').waitFor();
    await shot('button');
    await page.locator('.wtf-plans-calendar-btn[data-open-calendar]').click();
    await calendar.waitFor();
    assert.deepEqual(errors, []);
    await context.close();
}

(async () => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const results = await Promise.allSettled([
        run(browser, { name: 'desktop', options: { viewport: { width: 1280, height: 860 } } }),
        run(browser, { name: 'mobile', options: { viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true } })
    ]);
    await browser.close();
    const failed = results.map((r, i) => r.status === 'rejected' ? `${['desktop', 'mobile'][i]}: ${r.reason.stack}` : null).filter(Boolean);
    if (failed.length) { console.error(failed.join('\n\n')); process.exit(1); }
    console.log('Passed calendar views, switches, task changes, calendar link, dark and signed-out checks (desktop and mobile).');
})();

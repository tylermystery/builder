// Run against any static server on :8889. Notifications in the chats, their settings, and Updates. Uses the
// real /api/notifications with its storage in memory; everything else is fixtures.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const SHOTS = process.env.NOTICE_SHOTS;
const id = name => `rec${name.padEnd(14, '1')}`;
const ME = id('Me'), PAT = id('Pat'), SAM = id('Sam'), JO = id('Jo'), PLAN = id('Plan'), STORE = id('Store'), BOAT = id('Boat'), REPLY = id('Reply');
const names = { [ME]: 'Morgan', [PAT]: 'Pat Lee', [SAM]: 'Sam', [JO]: 'Jo' };

async function run(browser, name, { options, role = 'owner', dark = false, texts = false }, act) {
    const page = await (await browser.newContext(options)).newPage();
    page.setDefaultTimeout(8000);
    const errors = [], announced = [];
    page.on('pageerror', error => errors.push(error.message));
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const message = (key, SenderID, Content, extra = {}) => ({ id: key, createdTime: new Date().toISOString(), fields: { Content, SenderID, SenderName: names[SenderID], SessionID: [PLAN], ...extra } });
    const messages = [message(BOAT, PAT, 'Can someone book the boats? @Morgan maybe'), message(REPLY, SAM, 'I can, see https://x.test/@Sam', { ParentMessageID: BOAT })];
    const users = Object.fromEntries(Object.entries(names).map(([key, Name]) => [key, { Name, Email: `${key}@x.test` }]));
    users[PAT].NotificationFrequency = 'Real-Time';
    const saved = new Map([[`plan/${PLAN}`, { via: { [REPLY]: 'email' } }], [`person/${SAM}`, { account: { when: 'weekly', legacy: null } }]]);
    const records = { read: async key => structuredClone(saved.get(key) ?? null), change: async (key, change) => { const next = await change(structuredClone(saved.get(key) ?? null)); if (next !== undefined) saved.set(key, structuredClone(next)); return next; } };
    const { createNotificationsHandler } = await import(path.resolve('netlify/functions/notifications.mjs'));
    const handler = createNotificationsHandler({
        records, authenticate: request => ({ id: request.headers.get('authorization').slice(7), name: '' }), loadUser: async key => ({ id: key, fields: users[key] }), loadUsers: async ids => ids.map(key => ({ id: key, fields: users[key] })),
        loadPlan: async () => ({ id: PLAN, fields: { Name: 'Boat day', Collaborators: Object.keys(names), Stores: [STORE], 'Items with Variations': JSON.stringify({ planActivity: { createdBy: ME } }) } }),
        readRole: async () => role, readGuests: async () => [JO], loadStore: async () => ({ id: STORE, fields: { Name: 'Bodega', PublishPermission: [ME] } }), loadMessage: async key => messages.find(each => each.id === key),
        runsPlatform: async () => false, texts: async key => ({ on: texts && key === ME, ready: false }), saveFrequency: async (key, value) => { users[key].NotificationFrequency = value; }, asked: async () => {}, mayChangeShops: () => true
    });
    const ago = hours => new Date(Date.now() - hours * 3600000).toISOString();
    const updates = { plans: [
        { id: PLAN, name: 'Boat day', chats: [{ id: BOAT, about: '', count: 2, mentioned: true, urgent: true, last: { from: 'Pat Lee', text: 'Can someone <b>book</b> the boats?', at: ago(2) } }, { id: REPLY, about: 'Snacks', count: 1, last: { from: 'Sam', text: 'Chips', at: ago(30) } }], chatCount: 2, forYou: 1, changes: [{ by: 'Sam', text: 'Created task “Cake”', at: ago(3) }], changeCount: 1, at: ago(2) },
        { id: id('Other'), name: 'Winter trip', chats: [], chatCount: 0, forYou: 0, changes: [{ by: 'Jo', text: 'Updated the plan', at: ago(90) }], changeCount: 1, at: ago(90) }], chats: 2, forYou: 1 };
    await page.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/api/notifications') {
            const answer = await handler(new Request(request.url(), { method: request.method(), headers: request.headers(), ...(request.postData() && { body: request.postData() }) }));
            if (request.method() === 'POST') announced.push(request.postDataJSON());
            return route.fulfill({ status: answer.status, json: await answer.json() });
        }
        if (url.pathname === '/api/updates') return route.fulfill({ json: url.searchParams.has('count') ? { chats: 2, forYou: 1 } : updates });
        if (/^\/api\/send-/.test(url.pathname)) { announced.push(url.pathname); return route.fulfill({ json: {} }); }
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { records: /Messages/.test(url.pathname) ? messages : [] } });
        if (url.pathname === '/api/plan-write') {
            const { table, data } = request.postDataJSON();
            if (!/message/i.test(table)) return route.fulfill({ json: {} });
            const made = { id: id(`Made${messages.length}`), createdTime: new Date().toISOString(), fields: data.records[0].fields };
            messages.push(made);
            return route.fulfill({ json: { records: [made] } });
        }
        if (/^\/(api|\.netlify)\//.test(url.pathname)) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ({ ME, PLAN, names, dark, role }) => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        document.getElementById('right-sidebar')?.remove();
        document.getElementById('boot-skeleton')?.remove();
        localStorage.setItem('jwt', ME);
        if (dark) { document.documentElement.dataset.theme = 'dark'; document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/css/dark/index.css' })); }
        const { getCurrentUser } = await import('/chat.js');
        const { state } = await import('/state.js');
        Object.assign(state.session, { id: PLAN, isOwned: true, user: { id: ME, name: 'Morgan', isAuthenticated: true }, userProfiles: new Map(Object.entries(names)) });
        state.planAccess = { planId: PLAN, userId: ME, role, guests: new Set(), shared: new Set() };
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        (await import('/components/collab/collabControl.js')).initCollabControl();
        (await import('/components/notifications/openNotifications.js')).setupNotifications();
        const panel = await import('/components/unifiedChatPanel.js');
        panel.setUCPGetCurrentUser(getCurrentUser);
        panel.openUCPWorkspaceTab();
    }, { ME, PLAN, names, dark, role });
    await page.locator(`.ucp-msg[data-message-id="${BOAT}"]`).waitFor();
    const shot = async label => { if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${SHOTS}/${name}-${label}.png` }); } };
    const fits = async selector => { const box = await page.locator(selector).boundingBox(); const size = page.viewportSize(); assert.ok(box.x >= 0 && box.x + box.width <= size.width + 1 && box.y >= 0 && box.y + box.height <= size.height + 1, `${selector} fits`); assert.ok(await page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 1), `${selector} doesn’t overflow`); };
    await act({ page, shot, fits, announced, saved, chat: page.locator(`.ucp-msg[data-message-id="${BOAT}"]`) });
    assert.deepEqual(errors, []);
    await page.context().close();
    console.log(`${name}: ok`);
}

const journey = async ({ page, shot, fits, announced, saved, chat }) => {
    // Who hears about it, and how an answer came.
    await chat.getByRole('button', { name: /1 person hears about your reply right away/ }).click();
    const who = chat.locator('.notice-who');
    assert.deepEqual(await who.locator('li').allInnerTexts(), ['Right away Pat Lee', 'Weekly digest Sam']);
    await chat.locator('.notice-via', { hasText: 'by email' }).waitFor();
    assert.equal(await chat.locator('.ucp-mention.is-me').innerText(), '@Morgan');
    assert.equal(await chat.locator('.ucp-reply a').getAttribute('href'), 'https://x.test/@Sam', 'links stay whole');
    await shot('who');

    // Their own setting for this chat.
    await who.getByRole('button', { name: 'Your setting for this chat' }).click();
    const dialog = page.locator('#notification-settings');
    await dialog.getByText('This chat: Can someone book').waitFor();
    await fits('#notification-settings');
    await shot('settings');
    const pick = async (scope, value) => { await dialog.locator(`[data-scope="${scope}"] [data-when]`).selectOption(value); await dialog.locator('.notices-status', { hasText: 'Saved.' }).waitFor(); };
    await pick('thread', 'app');
    await page.waitForFunction(() => document.querySelector('#notification-settings [data-scope="thread"] [data-when]')?.value === 'app');
    assert.equal(saved.get(`person/${ME}`).plans[PLAN].threads[BOAT].when, 'app');
    await dialog.getByText('Defaults for people who haven’t chosen').click();
    await dialog.getByLabel('On this plan').selectOption('all');
    await dialog.locator('.notices-status', { hasText: 'keeps their choice' }).waitFor();
    assert.equal(saved.get(`plan/${PLAN}`).when, 'all');
    await dialog.locator('[data-scope="plan"]').getByText('That is the plan’s default').waitFor();
    assert.ok(await dialog.getByLabel('On every plan of Bodega').isEnabled());
    await fits('#notification-settings');
    await shot('defaults');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await dialog.waitFor({ state: 'detached' });

    // Writing: @ suggests, and the line says who hears.
    const box = page.locator('#ucp-message-input'), line = page.locator('#ucp-hears-note');
    await box.click();
    await box.pressSequentially('Ready? ');
    await line.getByText('Weekly digest: Sam').waitFor();
    await box.pressSequentially('@');
    assert.deepEqual(await page.locator('.mention-list li').allInnerTexts(), ['Pat Lee', 'Sam'], 'not yourself, nor a guest who can’t see it');
    await box.pressSequentially('sa');
    await shot('mention');
    await box.press('Enter');
    assert.equal(await box.inputValue(), 'Ready? @Sam ');
    assert.match(await line.innerText(), /Right away: .*Sam/);
    await box.fill('Leaving now');
    await line.getByText('Weekly digest: Sam').waitFor();
    await page.getByRole('button', { name: 'Mark as urgent' }).click();
    assert.match(await line.innerText(), /^Right away: Pat Lee, Sam$/);
    await shot('urgent');
    announced.length = 0;
    await box.press('Enter');
    await page.locator('.ucp-msg .notice-tag.is-urgent').waitFor();
    assert.ok(announced[0].urgent, 'marked before anyone is told');
    assert.ok(announced.includes('/api/send-email-notification'));
    assert.equal(await page.getByRole('button', { name: 'Mark as urgent' }).getAttribute('aria-pressed'), 'false');
    assert.equal(await line.innerText(), '');
};

const updatesJourney = async ({ page, shot, fits, announced }) => {
    await page.evaluate(() => document.querySelector('#menu-updates-btn').click());
    const dialog = page.locator('#plan-updates');
    await dialog.getByText('1 chat needs you').waitFor();
    await fits('#plan-updates');
    await shot('updates');
    const first = dialog.locator('.update-row').first();
    assert.match(await first.innerText(), /Urgent.*Mentions you[\s\S]*Can someone <b>book<\/b> the boats/);
    assert.equal(await first.getAttribute('href'), `/?session=${PLAN}&chat=all`);
    await dialog.getByRole('button', { name: 'Mark Boat day read' }).click();
    await dialog.getByText('Boat day is marked read.').waitFor();
    assert.ok(announced.some(each => each.read === PLAN));
    await dialog.getByRole('button', { name: 'Mark all read' }).click();
    await dialog.getByText('You’re all caught up').waitFor();
    assert.equal(await page.locator('#menu-updates-btn [data-updates-count]').evaluate(el => el.hidden), true);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
};

(async () => {
    const browser = await chromium.launch();
    const phone = { viewport: { width: 360, height: 700 }, hasTouch: true }, desktop = { viewport: { width: 1280, height: 850 } };
    try {
        await Promise.all([run(browser, 'desktop', { options: desktop }, journey), run(browser, 'phone', { options: phone }, journey), run(browser, 'dark', { options: desktop, dark: true }, journey)]);
        await Promise.all([run(browser, 'updates', { options: desktop }, updatesJourney), run(browser, 'updates-phone-dark', { options: phone, dark: true }, updatesJourney),
            run(browser, 'guest', { options: phone, role: 'guest', texts: true }, async ({ page, shot, chat }) => {
                await page.waitForTimeout(600);
                assert.equal(await page.locator('.notice-via, .notice-tag, .notice-who').count(), 0, 'nothing about the others');
                assert.ok(!await page.locator('#ucp-urgent-btn').isVisible());
                await chat.getByRole('button', { name: 'Your notifications for this chat' }).click();
                const dialog = page.locator('#notification-settings');
                await dialog.getByText('This chat:').waitFor();
                await dialog.getByText('Texts aren’t switched on yet').first().waitFor();
                assert.equal(await dialog.locator('.notices-defaults').count(), 1, 'only the store they publish for');
                await shot('settings');
            })]);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

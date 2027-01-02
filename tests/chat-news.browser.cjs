// Run against any static server on :8889. What is new in all plans: the numbers, the Updates window, reading
// by seeing, answering and marking, and following along live. /api/updates and /api/notifications are the
// real ones with fixtures; the live signal is given to the page as the realtime connection would.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const SHOTS = process.env.NEWS_SHOTS;
const id = name => `rec${name.padEnd(14, '1')}`;
const ME = id('Me'), PAT = id('Pat'), PLAN = id('Plan'), TRIP = id('Trip'), BOAT = id('Boat'), ANSWER = id('Answer'), LAST = id('Last'), SNOW = id('Snow'), SLED = id('Sled');
const names = { [ME]: 'Morgan', [PAT]: 'Pat Lee' };

async function run(browser, name, { options, dark = false }, act) {
    const page = await (await browser.newContext(options)).newPage();
    page.setDefaultTimeout(8000);
    const errors = [], posts = [], saved = new Map();
    page.on('pageerror', error => errors.push(error.message));
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const message = (key, plan, SenderID, Content, minutes, extra = {}) => ({ id: key, createdTime: new Date(Date.now() - minutes * 60000).toISOString(), fields: { Content, SenderID, SenderName: names[SenderID], SessionID: [plan], ...extra } });
    const messages = [message(BOAT, PLAN, PAT, 'Can someone book the boats?', 300),
        ...Array.from({ length: 25 }, (_, n) => message(id(`Mine${String.fromCharCode(97 + n)}`), PLAN, ME, `Note ${n} to self, long enough to take up some room in the list of chats`, 290 - n)),
        message(LAST, PLAN, PAT, 'Who brings the speakers?', 60), message(ANSWER, PLAN, PAT, 'Three boats, I think', 50, { ParentMessageID: BOAT }),
        message(SNOW, TRIP, PAT, '@Morgan do you ski?', 40), message(SLED, TRIP, PAT, 'I have <b>no</b> poles, but two sleds', 30)];
    const plans = [[PLAN, 'Boat day'], [TRIP, 'Winter trip']].map(([key, Name]) => ({ id: key, fields: { Name, Collaborators: [ME, PAT] } }));
    const records = { read: async key => structuredClone(saved.get(key) ?? null), change: async (key, change) => { const next = await change(structuredClone(saved.get(key) ?? null)); if (next !== undefined) saved.set(key, structuredClone(next)); return next; } };
    const authenticate = request => ({ id: request.headers.get('authorization').slice(7), name: 'Morgan' });
    const updates = (await import(path.resolve('netlify/functions/updates.mjs'))).createUpdatesHandler({ authenticate, records, plans: async () => plans, messages: async since => messages.filter(each => Date.parse(each.createdTime) > since),
        messagesById: async ids => messages.filter(each => ids.includes(each.id)), role: async () => 'editor', shared: async () => new Set(), changes: async () => [{ plan_id: TRIP, actor_name: 'Pat Lee', created_at: new Date(Date.now() - 3600000).toISOString(), changes: [{ type: 'task', text: 'Created task “Skis”' }] }] });
    const notifications = (await import(path.resolve('netlify/functions/notifications.mjs'))).createNotificationsHandler({
        records, authenticate, signal: async () => {}, loadUser: async key => ({ id: key, fields: { Name: names[key] } }), loadUsers: async ids => ids.map(key => ({ id: key, fields: { Name: names[key] } })),
        loadPlan: async key => plans.find(plan => plan.id === key), readRole: async () => 'editor', readGuests: async () => [], loadStore: async () => null, runsPlatform: async () => false, texts: async () => ({ on: false, ready: false }) });
    await page.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        const handler = { '/api/updates': updates, '/api/notifications': notifications }[url.pathname];
        if (handler) {
            if (request.method() === 'POST') posts.push(request.postDataJSON());
            else if (url.pathname === '/api/updates') posts.push(url.pathname + url.search);
            const answer = await handler(new Request(request.url(), { method: request.method(), headers: request.headers(), ...(request.postData() && { body: request.postData() }) }));
            return route.fulfill({ status: answer.status, json: await answer.json() });
        }
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { records: /Messages/.test(url.pathname) ? messages.filter(each => each.fields.SessionID[0] === PLAN) : [] } });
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
    await page.evaluate(async ({ ME, PLAN, TRIP, names, dark }) => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        document.getElementById('right-sidebar')?.remove();
        document.getElementById('boot-skeleton')?.remove();
        localStorage.setItem('jwt', ME);
        if (dark) { document.documentElement.dataset.theme = 'dark'; document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/css/dark/index.css' })); }
        const { getCurrentUser } = await import('/chat.js');
        const { state } = await import('/state.js');
        Object.assign(state.session, { id: PLAN, isOwned: true, user: { id: ME, name: 'Morgan', isAuthenticated: true }, userProfiles: new Map(Object.entries(names)) });
        state.planAccess = { planId: PLAN, userId: ME, role: 'owner', guests: new Set(), shared: new Set() };
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        (await import('/components/unifiedChatPanel.js')).setUCPGetCurrentUser(getCurrentUser);
        const notices = await import('/components/notifications/openNotifications.js');
        notices.setupNotifications();
        (await import('/components/chatUnread.js')).seedChatUnread(PLAN, [], ME); // as chat.js does with the history
        await (await import('/utils/chatNews.js')).loadChatNews();
        document.body.insertAdjacentHTML('beforeend', `<p id="plans">${[PLAN, TRIP].map(plan => notices.planNewsBadge(plan)).join('')}</p>`);
    }, { ME, PLAN, TRIP, names, dark });
    const signal = detail => page.evaluate(about => window.dispatchEvent(new CustomEvent('chat-news-signal', { detail: about })), detail);
    const count = plan => page.locator(`#plans [data-plan-news="${plan}"]`).evaluate(el => el.hidden ? 0 : parseInt(el.textContent, 10));
    const total = () => page.locator('.profile-news .updates-count').evaluate(el => el.hidden ? 0 : parseInt(el.textContent, 10));
    const until = async (ask, wanted, what) => { let got; for (let tries = 0; tries < 60; tries++) { got = await ask(); if (got === wanted) return; await page.waitForTimeout(100); } assert.equal(got, wanted, what); };
    const shot = async label => { if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${SHOTS}/${name}-${label}.png` }); } };
    await act({ page, signal, count, total, until, shot, posts, messages, message, read: () => saved.get(`read/${ME}`) });
    assert.deepEqual(errors, []);
    await page.context().close();
    console.log(`${name}: ok`);
}

const readingJourney = async ({ page, signal, count, total, until, shot, posts, read }) => {
    assert.deepEqual([await count(PLAN), await count(TRIP), await total()], [2, 2, 4]);
    assert.ok(await page.locator(`#plans [data-plan-news="${TRIP}"]`).evaluate(el => el.classList.contains('is-for-you')));
    await shot('counts');
    assert.match(await page.locator('#chat-unread-badge').innerText(), /^2/);

    // Opening the chats reads only what is on the screen: it starts at what is new.
    await page.evaluate(async () => { (await import('/components/unifiedChatPanel.js')).openUCPWorkspaceTab('all'); });
    await page.locator(`.ucp-reply-new[data-message-id="${ANSWER}"]`).waitFor();
    await until(() => count(PLAN), 1, 'one of the two is on the screen');
    await page.waitForTimeout(1500);
    assert.equal(await count(PLAN), 1, 'the other is further down');
    await until(async () => Object.keys(read()?.chats?.[PLAN] || {}).join(), BOAT);
    await page.locator(`.ucp-msg[data-message-id="${LAST}"] .ucp-msg-header`).scrollIntoViewIfNeeded();
    await until(() => count(PLAN), 0);
    await until(async () => Object.keys(read().chats[PLAN]).length, 2, 'the server knows, so the digest does too');
    assert.ok(read().seen?.[PLAN]);
    assert.equal(await count(TRIP), 2);

    // Live: in another plan, and read on another device.
    await signal({ news: { plan: TRIP, planName: 'Winter trip', chat: id('New'), message: id('New'), from: 'Pat Lee', at: new Date().toISOString(), forYou: true } });
    await page.locator('#news-notice', { hasText: 'Pat Lee mentioned you in Winter trip' }).waitFor();
    assert.equal(await count(TRIP), 3);
    await shot('notice');
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await signal({ news: { plan: TRIP, planName: 'Winter trip', chat: id('New'), message: id('New2'), from: 'Pat Lee', at: new Date().toISOString() } });
    assert.equal(await count(TRIP), 3, 'the same chat counts once');
    await signal({ read: { plan: TRIP, chats: [{ id: id('New'), at: new Date().toISOString() }] } });
    assert.equal(await count(TRIP), 2);
    await signal({ read: { all: true, at: new Date().toISOString() } });
    assert.equal(await total(), 0);
    assert.equal(posts.filter(each => String(each).includes('/api/updates')).length, 1, 'signals don’t make it read everything again');
};

const updatesJourney = async ({ page, signal, count, total, until, shot, posts, messages, message, read }) => {
    await page.evaluate(() => document.querySelector('#menu-updates-btn').click());
    const dialog = page.locator('#plan-updates'), rows = dialog.locator('.update-row'), row = text => rows.filter({ hasText: text });
    await row('do you ski').waitFor();
    assert.deepEqual(await dialog.locator('[data-view]').allInnerTexts(), ['New 4', 'For you 1', 'All']);
    assert.match(await rows.first().innerText(), /Mentions you[\s\S]*Pat Lee: @Morgan do you ski\?/);
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.match(await row('two sleds').innerText(), /<b>no<\/b> poles/);
    assert.match(await row('Three boats').innerText(), /In “Can someone book the boats\?”/);
    await shot('updates');
    await dialog.getByRole('button', { name: /^For you/ }).click();
    assert.equal(await rows.count(), 1);

    // Answering here: posted in that plan, and read.
    await row('do you ski').getByRole('button', { name: 'Reply to Pat Lee' }).click();
    await dialog.getByLabel('Your reply to Pat Lee').fill('Yes!');
    await shot('reply');
    messages.push(message(id('During'), TRIP, PAT, 'Bring a hat', 0));
    await signal({ news: { plan: TRIP, planName: 'Winter trip', chat: id('During'), message: id('During'), from: 'Pat Lee', at: new Date().toISOString() } });
    await page.waitForTimeout(2200);
    assert.equal(await dialog.getByLabel('Your reply to Pat Lee').inputValue(), 'Yes!', 'news doesn’t take away what is being written');
    await dialog.getByRole('button', { name: 'Send' }).click();
    await dialog.getByText('Your reply was posted in Winter trip.').waitFor();
    assert.deepEqual([messages.at(-1).fields.ParentMessageID, messages.at(-1).fields.Content, messages.at(-1).fields.SessionID], [SNOW, 'Yes!', [TRIP]]);
    await dialog.getByText('Nothing is waiting for you').waitFor();
    await dialog.getByRole('button', { name: /^New/ }).click();
    await row('Bring a hat').waitFor();
    assert.equal(await row('do you ski').count(), 0);

    await row('two sleds').getByRole('button', { name: 'Mark Pat Lee’s message read' }).click();
    await until(() => count(TRIP), 1);
    await until(async () => Object.keys(read()?.chats?.[TRIP] || {}).includes(SLED), true);
    await dialog.getByRole('button', { name: /^All/ }).click();
    await row('do you ski').waitFor();
    assert.ok(await row('two sleds').evaluate(el => el.classList.contains('is-read')));
    await shot('all');
    await dialog.getByRole('button', { name: 'Mark all of Winter trip read' }).click();
    await dialog.getByText('Winter trip is marked read.').waitFor();
    assert.deepEqual([await count(TRIP), await count(PLAN)], [0, 2]);

    // Going to a message of the open plan: its chat opens there, and is read.
    await dialog.getByRole('button', { name: /^New/ }).click();
    await row('the speakers').locator('a').click();
    await dialog.waitFor({ state: 'detached' });
    await page.locator(`.ucp-msg[data-message-id="${LAST}"]`).waitFor();
    await until(() => count(PLAN), 1);
    assert.ok(await page.locator(`.ucp-msg[data-message-id="${LAST}"]`).evaluate(el => el.classList.contains('ucp-msg-new')), 'and still looks new');
    await page.waitForFunction(() => !location.search.includes('chatThread'));

    await page.evaluate(() => document.querySelector('#menu-updates-btn').click());
    await dialog.locator('[data-read-all]').click();
    await dialog.getByText('You’re all caught up').waitFor();
    assert.equal(await total(), 0);
    assert.ok(read().all && posts.some(each => each.read === 'all' && each.at));
};

(async () => {
    const browser = await chromium.launch();
    const phone = { viewport: { width: 360, height: 700 }, hasTouch: true }, desktop = { viewport: { width: 1280, height: 700 } };
    try {
        await Promise.all([run(browser, 'reading', { options: desktop }, readingJourney), run(browser, 'reading-phone', { options: phone, dark: true }, readingJourney),
            run(browser, 'updates', { options: desktop }, updatesJourney), run(browser, 'updates-phone-dark', { options: phone, dark: true }, updatesJourney)]);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

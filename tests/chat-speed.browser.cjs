// Run against any static server on :8889. All reads and writes use fixture data.
// A message shows the moment it is sent, whatever the server takes, and is never lost, sent twice or out of order.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.CONVERSATION_SHOTS;
const ME = 'recMe11111111111', PAT = 'recPat1111111111', PLAN = 'recPlanA11111111';
const SAVE_MS = 1200;

async function run(browser, { name, options }) {
    const page = await (await browser.newContext(options)).newPage();
    page.setDefaultTimeout(8000);
    const shot = async label => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/speed-${name}-${label}.png` }); };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const message = (id, Content, min, extra = {}) => ({ id, createdTime: new Date(Date.now() - (60 - min) * 60000).toISOString(), fields: { Content, SenderID: PAT, SenderName: 'Pat', SessionID: [PLAN], ...extra } });
    const messages = [message('recChatBoat', 'Can someone book the boats?', 1), message('recChatMenu', 'What about lunch?', 3)];
    const notified = [];
    let made = 0, mode = 'ok', reads = 0;
    const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname.startsWith('/api/airtable-data/')) {
            const isChat = /Messages/.test(url.pathname);
            if (isChat) reads++;
            const records = isChat ? structuredClone(messages) : []; // what was there when the read began
            if (isChat) await wait(600);
            return route.fulfill({ json: { records } }).catch(() => {});
        }
        if (url.pathname === '/api/plan-write') {
            const { table, data } = route.request().postDataJSON();
            if (table !== 'Messages') return route.fulfill({ json: {} });
            await wait(SAVE_MS);
            if (mode === 'refused') return route.fulfill({ status: 500, json: { error: 'no' } });
            const created = { id: `recMade${++made}`, createdTime: new Date().toISOString(), fields: data.records[0].fields };
            messages.push(created);
            if (mode === 'answer lost') return route.abort();
            return route.fulfill({ json: { records: [created] } });
        }
        if (/^\/api\/send-/.test(url.pathname)) { notified.push(url.pathname); await wait(5000); return route.fulfill({ json: {} }).catch(() => {}); }
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ({ ME, PLAN }) => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        document.getElementById('right-sidebar')?.remove();
        localStorage.setItem('jwt', ME);
        const chat = await import('/chat.js');
        const { state } = await import('/state.js');
        Object.assign(state.session, { id: PLAN, isOwned: true, user: { id: ME, name: 'Morgan', isAuthenticated: true }, userProfiles: new Map() });
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        const panel = await import('/components/unifiedChatPanel.js');
        const api = await import('/api.js');
        (await import('/components/collab/liveUpdates.js')).initLiveUpdates({ fetchMessages: api.fetchChatMessages, fetchTasks: api.fetchTasks, getUserId: () => ME });
        panel.setUCPGetCurrentUser(chat.getCurrentUser);
        panel.setUCPSendMessage(chat.sendMessage);
        panel.openUCPWorkspaceTab();
    }, { ME, PLAN });

    const box = page.locator('#ucp-message-input'), content = page.locator('#ucp-content');
    const entry = text => content.locator('.ucp-msg, .ucp-reply', { hasText: text }).last();
    const unsent = content.locator('.ucp-unsent');
    const count = text => content.locator('.ucp-msg-body, .ucp-reply-body', { hasText: text }).count();
    await content.locator('.ucp-msg[data-message-id="recChatMenu"]').waitFor();
    await page.waitForTimeout(1500); // what opening the panel reads

    // ----- At once, then saved in place; neither emails nor another read are waited for.
    const before = reads;
    await box.fill('I can bring snacks');
    const started = Date.now();
    await box.press('Enter');
    await entry('I can bring snacks').waitFor();
    const shownAfter = Date.now() - started;
    assert.ok(shownAfter < 700, `shown after ${shownAfter} ms`);
    assert.match(await entry('I can bring snacks').innerText(), /Sending…/);
    assert.equal(await box.inputValue(), '');
    await shot('sending');
    await content.locator('.ucp-msg[data-message-id="recMade1"]').waitFor();
    const savedAfter = Date.now() - started;
    assert.ok(savedAfter < SAVE_MS + 900, `saved after ${savedAfter} ms`);
    assert.equal(reads, before, 'the conversation was not read again first');
    assert.equal(await unsent.count(), 0);
    assert.deepEqual([...new Set(notified)].sort(), ['/api/send-chat-to-admin', '/api/send-email-notification', '/api/send-notification']);
    assert.ok(await content.evaluate(e => e.scrollHeight - e.scrollTop - e.clientHeight < 40), 'the new message is in view');

    // ----- Several in a row keep their order, also when a read from before they were saved comes in.
    await page.evaluate(async PLAN => { setTimeout(async () => (await import('/api.js')).fetchChatMessages(PLAN), 900); }, PLAN);
    for (const text of ['First', 'Second', 'Third']) { await box.fill(text); await box.press('Enter'); }
    assert.equal(await unsent.count(), 3);
    for (let i = 0; i < 40; i++) {
        for (const text of ['First', 'Second', 'Third']) assert.equal(await count(text), 1, `${text} is there once, all the time`);
        if (!await unsent.count()) break;
        await page.waitForTimeout(100);
    }
    await unsent.first().waitFor({ state: 'detached' });
    assert.deepEqual(messages.slice(-3).map(m => m.fields.Content), ['First', 'Second', 'Third']);
    assert.deepEqual((await content.locator('.ucp-msg-body').allInnerTexts()).slice(-3), ['First', 'Second', 'Third']);

    // ----- A reply shows in its chat.
    await content.locator('.ucp-msg[data-message-id="recChatBoat"] .ucp-action-btn', { hasText: 'Reply' }).first().click();
    await box.fill('I will book them');
    await box.press('Enter');
    const reply = content.locator('.ucp-msg[data-message-id="recChatBoat"] .ucp-reply', { hasText: 'I will book them' });
    await reply.waitFor();
    assert.match(await reply.innerText(), /Sending…/);
    assert.ok(await reply.evaluate(e => { const box = e.getBoundingClientRect(), list = document.getElementById('ucp-content').getBoundingClientRect(); return box.bottom > list.top && box.top < list.bottom; }), 'in view');
    await shot('reply');
    await unsent.first().waitFor({ state: 'detached' });
    assert.equal(messages.at(-1).fields.ParentMessageID, 'recChatBoat');

    // ----- Not sent: it stays, and can be tried again or removed.
    mode = 'refused';
    await box.fill('Who has a cooler?');
    await box.press('Enter');
    await content.locator('.is-failed').waitFor();
    assert.match(await content.locator('.is-failed').innerText(), /Who has a cooler\?[\s\S]*Not sent[\s\S]*Try again[\s\S]*Remove/);
    await shot('failed');
    mode = 'ok';
    await content.locator('.is-failed button', { hasText: 'Try again' }).click();
    await unsent.first().waitFor({ state: 'detached' });
    assert.equal(messages.filter(m => m.fields.Content === 'Who has a cooler?').length, 1);

    // ----- It was saved but the answer got lost: trying again finds it.
    mode = 'answer lost';
    await box.fill('See you there');
    await box.press('Enter');
    await content.locator('.is-failed').waitFor();
    mode = 'ok';
    await content.locator('.is-failed button', { hasText: 'Try again' }).click();
    await unsent.first().waitFor({ state: 'detached' });
    await page.waitForTimeout(300);
    assert.equal(messages.filter(m => m.fields.Content === 'See you there').length, 1, 'sent once');
    assert.equal(await count('See you there'), 1);

    mode = 'refused';
    await box.fill('Never mind');
    await box.press('Enter');
    await content.locator('.is-failed button', { hasText: 'Remove' }).click();
    assert.equal(await count('Never mind'), 0);

    // ----- Switching plans: a message goes to the plan it was written in, and isn't shown in the other.
    mode = 'ok';
    await box.fill('For this plan only');
    await box.press('Enter');
    await box.fill('This one too');
    await box.press('Enter');
    await page.evaluate(async () => { const { state } = await import('/state.js'); state.session.id = 'recPlanB11111111'; document.dispatchEvent(new CustomEvent('planStateChanged')); });
    await page.waitForTimeout(SAVE_MS * 2 + 600);
    const late = messages.filter(m => /this plan only|This one too/.test(m.fields.Content));
    assert.deepEqual(late.map(m => m.fields.SessionID[0]), [PLAN, PLAN]);
    assert.deepEqual(errors, []);
    return `${name}: shown after ${shownAfter} ms, saved after ${savedAfter} ms with a ${SAVE_MS} ms server`;
}

(async () => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const results = await Promise.allSettled([
        run(browser, { name: 'desktop', options: { viewport: { width: 1280, height: 900 } } }),
        run(browser, { name: 'mobile', options: { viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true } })
    ]);
    await browser.close();
    const failed = results.filter(r => r.status === 'rejected').map(r => r.reason.stack);
    if (failed.length) { console.error(failed.join('\n\n')); process.exit(1); }
    console.log(results.map(r => r.value).join('\n'));
})();

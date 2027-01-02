// Run against any static server on :8889. All reads and writes use fixture data; private messages use the real endpoint with its storage in memory.
// Organizing before sending, private messages, picking several messages, doing things to them at once, and merging.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const SHOTS = process.env.CONVERSATION_SHOTS;
const ME = 'recMe11111111111', PAT = 'recPat1111111111', SAM = 'recSam1111111111', PLAN = 'recPlanA11111111';
const names = { [ME]: 'Morgan', [PAT]: 'Pat', [SAM]: 'Sam' };

async function run(browser, { name, options }) {
    const phone = !!options.hasTouch;
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const shot = async label => { if (SHOTS) { await page.waitForTimeout(350); await page.screenshot({ path: `${SHOTS}/tools-${name}-${label}.png` }); } };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const at = min => new Date(Date.UTC(2026, 11, 20, 10, min)).toISOString();
    const message = (id, Content, min, extra = {}) => ({ id, createdTime: at(min), fields: { Content, SenderID: PAT, SenderName: 'Pat', Timestamp: at(min), SessionID: [PLAN], ...extra } });
    const messages = [message('recChatBoat', 'Can someone book the boats?', 1), message('recReplyBoat', 'I can do it', 2, { ParentMessageID: 'recChatBoat' }),
        message('recChatMenu', 'What about lunch?', 3, { 'Item Link': ['recItemA'] }), message('recChatCake', 'And a cake for Jo', 4), message('recChatCar', 'Who has a big car?', 5)];
    const task = (id, Name, Order, extra = {}) => ({ id, createdTime: at(5), fields: { Name, Status: 'pending', ProjectId: [PLAN], Order, ...extra } });
    const tasks = [task('recTaskFood', 'Sort out the food', 1), task('recTaskSnacks', 'Pack snacks', 2), task('recTaskDrinks', 'Buy drinks', 3)];
    const calls = [];
    let made = 0, failMessages = false;

    // The real endpoint for private messages.
    const { createDirectMessagesHandler } = await import(path.resolve('netlify/functions/direct-messages.mjs'));
    const saved = new Map();
    const direct = createDirectMessagesHandler({
        records: { read: async key => structuredClone(saved.get(key) ?? null), change: async (key, change) => { const next = await change(structuredClone(saved.get(key) ?? null)); if (next !== undefined) saved.set(key, structuredClone(next)); return next; } },
        authenticate: request => { const id = request.headers.get('authorization')?.slice(7); return names[id] ? { id, name: names[id] } : null; },
        loadPlan: async id => ({ id, fields: { Name: 'Boat day', Collaborators: [ME, PAT, SAM] } }), readRole: async () => 'editor',
        loadUser: async id => ({ id, fields: { Name: names[id] } }), announce: async () => {}, sendEmail: async () => {}
    });
    const asPerson = async (id, method, body, query = '') => (await direct(new Request(`https://x.test/api/direct-messages${query}`, { method, headers: { authorization: `Bearer ${id}` }, ...(body && { body: JSON.stringify(body) }) }))).json();

    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/api/direct-messages') {
            const answer = await direct(new Request(request.url(), { method: request.method(), headers: request.headers(), ...(request.postData() && { body: request.postData() }) }));
            return route.fulfill({ status: answer.status, json: await answer.json() });
        }
        if (url.pathname.startsWith('/api/airtable-data/')) {
            const one = [...messages, ...tasks].find(record => url.pathname.endsWith(`/${record.id}`));
            return route.fulfill({ json: one || { records: /Messages/.test(url.pathname) ? messages : /Tasks/.test(url.pathname) ? tasks : [] } });
        }
        if (url.pathname === '/api/plan-write') {
            const { table, record, data, method } = request.postDataJSON();
            const list = /task/i.test(table) ? tasks : /message/i.test(table) ? messages : null;
            if (!list) return route.fulfill({ json: {} });
            if (failMessages && list === messages) return route.fulfill({ status: 500, json: { error: 'no' } });
            const fields = data?.fields || data?.records?.[0].fields;
            calls.push({ list: list === tasks ? 'task' : 'message', record, method, fields });
            if (record && /delete/i.test(method || '')) { list.splice(list.findIndex(r => r.id === record), 1); return route.fulfill({ json: { deleted: true, id: record } }); }
            if (record) { const found = list.find(r => r.id === record); Object.assign(found.fields, fields); return route.fulfill({ json: found }); }
            const created = { id: `recMade${++made}`, createdTime: at(20 + made), fields: { ...fields } };
            list.push(created);
            return route.fulfill({ json: { records: [created], ...created } });
        }
        if (url.pathname === '/api/task-collaborators') {
            if (request.method() === 'GET') return route.fulfill({ json: { options: [ME, PAT, SAM].map(id => ({ key: `user:${id}`, label: names[id], status: 'joined' })), assignments: {} } });
            const { taskId, refs } = request.postDataJSON();
            calls.push({ list: 'people', record: taskId, refs });
            const assignee = refs.map(ref => ref.slice(5));
            tasks.find(t => t.id === taskId).fields.Assignee = assignee;
            return route.fulfill({ json: { refs, pending: [], assignee } });
        }
        if (url.pathname === '/api/task-archives') return route.fulfill({ json: { archived: [], itemLinks: {} } });
        if (url.pathname === '/api/task-move') return route.fulfill({ json: { plans: [{ id: 'recPlanB11111111', name: 'Winter trip', activeAt: at(1) }] } });
        if (url.pathname === '/api/chat-move') {
            const body = request.postDataJSON();
            calls.push({ list: 'move', ...body });
            const ids = messages.filter(m => m.id === body.messageId || m.fields.ParentMessageID === body.messageId).map(m => m.id);
            ids.forEach(id => messages.splice(messages.findIndex(m => m.id === id), 1));
            return route.fulfill({ json: { movedMessageIds: ids } });
        }
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ({ ME, PAT, SAM, PLAN, dark }) => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        document.getElementById('right-sidebar')?.remove();
        localStorage.setItem('jwt', ME);
        if (dark) document.documentElement.dataset.theme = 'dark';
        const { getCurrentUser } = await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        Object.assign(state.session, { id: PLAN, isOwned: true, user: { id: ME, name: 'Morgan', isAuthenticated: true }, userProfiles: new Map([[ME, 'Morgan'], [PAT, 'Pat'], [SAM, 'Sam']]) });
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        state.cart.lockedItems = new Map([['recItemA', { quantity: 1 }]]);
        state.cart.items = new Map();
        state.records.all = [{ id: 'recItemA', fields: { Name: 'Sunset kayak tour' } }];
        invalidateRecordsIndex();
        (await import('/components/collab/collabControl.js')).initCollabControl();
        const panel = await import('/components/unifiedChatPanel.js');
        panel.setUCPGetCurrentUser(getCurrentUser);
        panel.openUCPWorkspaceTab();
    }, { ME, PAT, SAM, PLAN, dark: false });

    const box = page.locator('#ucp-message-input'), view = page.locator('#ucp-view-select');
    const content = page.locator('#ucp-content');
    const chat = id => content.locator(`.ucp-msg[data-message-id="${id}"]`).first();
    const sheet = page.locator('#organize-sheet'), go = sheet.locator('.organize-go');
    const up = page.locator('#ucp-organize-btn'), send = page.locator('#ucp-message-form .ucp-send-btn');
    const chip = text => sheet.locator('.organize-chip', { hasText: new RegExp(`^\\s*(\\S+ )?${text}\\s*$`) }).first();
    const closed = () => sheet.waitFor({ state: 'detached' });
    const of = (list, test) => calls.filter(call => call.list === list && test(call));
    const waitFor = async (test, what) => { for (let i = 0; i < 80; i += 1) { if (await test()) return; await page.waitForTimeout(100); } assert.fail(what); };
    const hold = async (target, ms = 650) => {
        const spot = await target.boundingBox();
        const [x, y] = [spot.x + Math.min(40, spot.width / 2), spot.y + Math.min(16, spot.height / 2)];
        if (!phone) { await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(ms); await page.mouse.up(); return; }
        const cdp = await context.newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await page.waitForTimeout(ms);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    // ----- Looking for private messages, and finding none, doesn't redraw the chat.
    await chat('recChatBoat').waitFor();
    await page.waitForTimeout(700);
    await page.evaluate(async () => { window.sameChat = document.querySelector('#ucp-content .ucp-msg'); await (await import('/utils/directMessages.js')).loadPrivateMessages(); });
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.sameChat.isConnected), true, 'the chat isn’t redrawn for nothing');

    // ----- Send still just sends. The button above it glimmers, and both fit.
    await chat('recChatBoat').waitFor();
    assert.equal(await page.locator('.ucp-send-stack').evaluate(e => e.classList.contains('is-glimmering')), true);
    await box.fill('Plain message');
    await send.click();
    await waitFor(() => messages.some(m => m.fields.Content === 'Plain message'), 'plain message');
    assert.equal(await sheet.count(), 0);
    assert.ok(await page.locator('#ucp-input-area').evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'the box fits');
    await shot('panel');

    // ----- Closing the sheet keeps what was written in it.
    await box.fill('Book the boats');
    await up.click();
    await sheet.waitFor();
    assert.equal(await sheet.locator('.organize-text').inputValue(), 'Book the boats');
    await sheet.locator('.organize-text').fill('Book both boats');
    await shot('sheet');
    await sheet.locator('[data-close]').click();
    await closed();
    assert.equal(await box.inputValue(), 'Book both boats');
    assert.equal(messages.length, 6, 'nothing was sent');

    // ----- Holding Send opens it too, and letting go doesn't send. A date or person makes it a task.
    await hold(send);
    await sheet.waitFor();
    await page.waitForTimeout(600);
    assert.equal(messages.length, 6, 'holding doesn’t send');
    await chip('Tomorrow').click();
    assert.equal(await sheet.locator('[name="makeTask"]').isChecked(), true);
    await chip('High').click();
    await chip('In progress').click();
    await chip('Sam').click();
    await sheet.locator('#organize-where').selectOption('recItemA');
    assert.equal(await go.innerText(), 'Send as a task');
    assert.ok(await sheet.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'the sheet fits');
    const place = await sheet.boundingBox();
    assert.ok(place.y >= 0 && place.y + place.height <= options.viewport.height + 1, 'all of the sheet is on screen');
    await shot('sheet-task');
    await go.click();
    await closed();
    const boats = tasks.find(t => t.fields.Name === 'Book both boats');
    assert.deepEqual([boats.fields.Status, boats.fields.Priority, [boats.fields.LinkedItem].flat()[0]], ['in_progress', 'high', 'recItemA']);
    assert.match(boats.fields.DueDate, /^\d{4}-\d\d-\d\d/);
    assert.deepEqual(of('people', call => call.record === boats.id)[0].refs, [`user:${SAM}`]);
    assert.equal(messages.filter(m => m.fields.Content === 'Book both boats').length, 1);
    assert.equal(await box.inputValue(), '');

    // ----- A new item, as an idea. When sending fails nothing is lost, and trying again doesn't make two.
    await box.fill('Snorkel lesson\nFor the kids');
    await up.click();
    await sheet.locator('#organize-where').selectOption('+new');
    assert.equal(await sheet.locator('#organize-item-name').inputValue(), 'Snorkel lesson');
    failMessages = true;
    await go.click();
    await sheet.locator('.organize-status', { hasText: 'couldn’t be sent' }).waitFor();
    assert.equal(await sheet.locator('.organize-text').inputValue(), 'Snorkel lesson\nFor the kids');
    failMessages = false;
    await go.click();
    await closed();
    const ideas = await page.evaluate(async () => { const { state } = await import('/state.js'); return [...state.cart.items.keys()].map(id => [id, state.records.all.find(r => r.id === id).fields.Name]); });
    assert.deepEqual(ideas.map(([, idea]) => idea), ['Snorkel lesson']);
    assert.ok(messages.some(m => m.fields.Content === `[PLAN_COMMENT:item:${ideas[0][0]}] Snorkel lesson\nFor the kids`));

    // ----- To another plan: it goes there and isn't posted here.
    await box.fill('Bring skis');
    await up.click();
    await sheet.locator('#organize-where').selectOption('+plan');
    await page.waitForFunction(() => !document.querySelector('#organize-plan').disabled);
    assert.equal(await go.isDisabled(), true);
    await sheet.locator('#organize-plan').selectOption('recPlanB11111111');
    await go.click();
    await closed();
    assert.deepEqual(messages.filter(m => m.fields.Content === 'Bring skis').map(m => m.fields.SessionID), [['recPlanB11111111']]);
    messages.splice(messages.findIndex(m => m.fields.Content === 'Bring skis'), 1);
    assert.equal(await page.locator('.ucp-send-stack').evaluate(e => e.classList.contains('is-glimmering')), false, 'no glimmer once it is known');

    // ----- To one person: only they get it. It never touches the plan's own messages.
    const before = calls.length;
    await box.fill('Jo’s cake is a surprise');
    await up.click();
    await chip('One person').click();
    assert.equal(await go.isDisabled(), true);
    await sheet.locator('#organize-person').selectOption(PAT);
    assert.equal(await go.innerText(), 'Send to Pat only');
    assert.equal(await sheet.locator('[data-part="task"]').isVisible(), false);
    await shot('sheet-private');
    await go.click();
    await closed();
    assert.equal(calls.length, before);
    const entry = content.locator('.ucp-msg-private');
    await entry.waitFor();
    assert.match(await entry.innerText(), /Only you and Pat[\s\S]*surprise/);
    await shot('private-in-chat');
    assert.equal((await asPerson(SAM, 'GET', null, `?with=${ME}`)).messages.length, 0);
    await asPerson(PAT, 'POST', { to: ME, id: crypto.randomUUID(), text: 'My lips are sealed', plan: PLAN });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('private-messages-signal')));
    await content.getByText('My lips are sealed').waitFor();
    await entry.last().getByRole('button').click();
    await content.locator('.private-conversation').waitFor();
    assert.equal(await view.inputValue(), 'private');
    await waitFor(async () => (await asPerson(ME, 'GET')).conversations[0].unread === 0, 'read');
    assert.equal(await up.isVisible(), false);
    await box.fill('Good');
    await send.click();
    await content.locator('[data-private-id]', { hasText: 'Good' }).waitFor();
    await shot('private-conversation');
    await content.locator('[data-private-id]', { hasText: 'Good' }).locator('[data-remove]').click();
    await content.getByText('Take it back?').click();
    await content.getByText('This message was taken back').waitFor();
    await content.locator('[data-back]').click();
    await content.locator('.private-person', { hasText: 'Sam' }).waitFor();
    await shot('private-list');
    await view.selectOption('all');
    await chat('recChatBoat').waitFor();

    // ----- Picking: hold on a phone; right-click or the ✓ on a computer. Then tap others.
    const bar = page.locator('#ucp-select-bar');
    await chat('recChatMenu').scrollIntoViewIfNeeded();
    if (phone) await hold(chat('recChatMenu')); else await chat('recChatMenu').locator('.ucp-msg-body').first().click({ button: 'right' });
    await bar.getByText('1 selected').waitFor();
    await page.waitForTimeout(900);
    await chat('recChatCake').locator('.ucp-msg-body').first().click();
    await bar.getByText('2 selected').waitFor();
    assert.ok(await bar.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'the bar fits');
    await shot('picked');
    await page.keyboard.press('Escape');
    await bar.waitFor({ state: 'detached' });
    assert.equal(await content.locator('.is-picked').count(), 0);

    const pick = async (...ids) => { for (const id of ids) { const button = content.locator(`[data-pick-button="${id}"]`); await button.scrollIntoViewIfNeeded(); await chat(id.startsWith('task:') ? '' : id).hover().catch(() => {}); await button.click({ force: true }); } };
    const pickFirst = async id => { // the ⋯ menu starts it, on both
        await chat(id).locator('.ucp-more-btn').first().click();
        await page.locator('.ucp-more-menu').getByText('Select', { exact: false }).click();
        await bar.waitFor();
    };
    const undo = page.locator('#ucp-undo');

    // ----- Done for several, and undone.
    await pickFirst('recChatMenu');
    await chat('recChatCake').locator('.ucp-msg-body').first().click();
    await bar.locator('[data-do="done"]').click();
    await undo.getByText('2 marked done').waitFor();
    const resolved = () => page.evaluate(async () => { const { isThreadResolved } = await import('/utils/openConversations.js'); return ['recChatMenu', 'recChatCake'].map(id => isThreadResolved(id)); });
    assert.deepEqual(await resolved(), [true, true]);
    await shot('undo');
    await undo.locator('[data-undo]').click();
    await undo.getByText('Undone').waitFor();
    assert.deepEqual(await resolved(), [false, false]);
    await page.locator('.plan-celebration-stop').click({ timeout: 1500 }).catch(() => {});

    // ----- Organize several: both become tasks with the same date.
    await pickFirst('recChatCake');
    await chat('recChatCar').locator('.ucp-msg-body').first().click();
    await bar.locator('[data-do="organize"]').click();
    await sheet.waitFor();
    assert.equal(await sheet.locator('.organize-picked li').count(), 2);
    assert.equal(await go.isDisabled(), true, 'nothing to save yet');
    await chip('In a week').click();
    await sheet.locator('input[name="time"]').fill('18:45');
    assert.ok(await sheet.boundingBox().then(b => b.x >= 0 && b.x + b.width <= options.viewport.width + 1));
    await shot('sheet-several');
    // With a plan open the page's own footer is hidden, but never the sheet's, which holds Save.
    await page.evaluate(() => document.body.classList.add('presentation-active'));
    assert.equal(await go.isVisible(), true, 'Save shows while a plan is open');
    assert.equal(await page.locator('#home-directory').isVisible(), false);
    await shot('sheet-plan-open');
    await page.evaluate(() => document.body.classList.remove('presentation-active'));
    // Save stays in view and can be clicked on a short screen, and above a keyboard.
    const goInView = async height => {
        const spot = await go.boundingBox();
        assert.ok(spot.y >= 0 && spot.y + spot.height <= height + 1, `Save is in view at ${height}px`);
        assert.equal(await go.evaluate(e => { const b = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)); }), true, 'nothing covers Save');
    };
    await sheet.evaluate(e => Promise.all(e.getAnimations().map(a => a.finished)));
    await goInView(options.viewport.height);
    await page.setViewportSize({ width: options.viewport.width, height: 420 });
    await page.waitForTimeout(200);
    await goInView(420);
    await page.setViewportSize(options.viewport);
    await page.evaluate(() => { const v = window.visualViewport; Object.defineProperty(v, 'height', { configurable: true, get: () => window.innerHeight - 300 }); v.dispatchEvent(new Event('resize')); });
    await page.waitForTimeout(200);
    await goInView(options.viewport.height - 300);
    assert.ok((await sheet.boundingBox()).y >= 0, 'its top is in view too');
    await page.evaluate(() => { delete window.visualViewport.height; window.visualViewport.dispatchEvent(new Event('resize')); });
    await go.click();
    await closed();
    await bar.waitFor({ state: 'detached' });
    const both = tasks.filter(t => ['And a cake for Jo', 'Who has a big car?'].includes(t.fields.Name));
    assert.equal(both.length, 2);
    assert.ok(both.every(t => t.fields.DueDate && t.fields.DueTime === '18:45' && !t.fields.Priority));

    // ----- Merge two chats: one becomes a reply, and Undo takes it out again.
    await chat('recChatBoat').scrollIntoViewIfNeeded();
    await pickFirst('recChatBoat');
    await chat('recChatMenu').locator('.ucp-msg-body').first().click();
    const merging = page.locator('#merge-sheet');
    await bar.locator('[data-do="merge"]').click();
    await merging.getByText('1 chat becomes a reply').waitFor();
    await shot('merge');
    await merging.locator('.organize-go').click();
    await merging.waitFor({ state: 'detached' });
    const menu = messages.find(m => m.id === 'recChatMenu').fields;
    assert.equal(menu.ParentMessageID, 'recChatBoat');
    await undo.getByText('Merged 1 under').waitFor();
    await waitFor(async () => !(await content.locator('[data-pick="recChatMenu"]').count()), 'it is a reply now');
    await shot('merged');
    await undo.locator('[data-undo]').click();
    await undo.getByText('Undone').waitFor();
    assert.equal(menu.ParentMessageID, null);
    await content.locator('[data-pick="recChatMenu"]').waitFor();

    // ----- Merge tasks with several parents. Sub-tasks sit in their parent's card, which says how many are done.
    await view.selectOption('tasks');
    const card = id => content.locator(`.ucp-task-card[data-task-id="${id}"]`);
    await card('recTaskFood').waitFor();
    await shot('tasks-before');
    // A list nobody changes is left alone, also when private messages are looked at again.
    await page.waitForTimeout(700);
    await page.evaluate(() => { window.sameCard = document.querySelector('.ucp-task-card'); window.dispatchEvent(new CustomEvent('private-messages-signal')); });
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => window.sameCard.isConnected), true, 'the list isn’t redrawn for nothing');
    const startTask = async id => { await card(id).scrollIntoViewIfNeeded(); if (phone) { await hold(card(id)); await page.waitForTimeout(900); } else { await card(id).hover(); await content.locator(`[data-pick-button="task:${id}"]`).click(); } await bar.waitFor(); };
    await startTask('recTaskFood');
    await card('recTaskSnacks').locator('.task-line-name').click(); // its name and status pick too, and open nothing
    await card('recTaskDrinks').locator('.task-status').click();
    await content.locator(`[data-pick-button="task:${both[0].id}"]`).click();
    assert.equal(await page.locator('#task-modal-overlay, .plan-status-menu').count(), 0);
    await bar.getByText('4 selected').waitFor();
    await bar.locator('[data-do="merge"]').click();
    await merging.locator(`[data-star="task:${both[0].id}"]`).click();
    await merging.locator('[data-under="task:recTaskDrinks"]').selectOption(`task:${both[0].id}`);
    await merging.getByText('2 tasks become sub-tasks').waitFor();
    await shot('merge-several');
    await merging.locator('.organize-go').click();
    await merging.waitFor({ state: 'detached' });
    const parent = id => [tasks.find(t => t.id === id).fields.ParentTask].flat()[0];
    const food = await page.evaluate(() => [...document.querySelectorAll('[data-pick]')].map(e => e.dataset.pick));
    assert.ok(food.length);
    const parents = [parent('recTaskSnacks'), parent('recTaskDrinks')];
    assert.equal(parents[1], both[0].id);
    assert.ok(parents[0] && parents[0] !== 'recTaskDrinks');
    await content.locator('.ucp-subtasks').first().waitFor();
    assert.ok(await content.getByText('0 of 1 done').count() >= 1);
    await page.evaluate(async () => (await import('/components/collab/taskCard.js')) && (await import('/api.js')).updateTask('recTaskSnacks', { Status: 'completed' }).then(task => window.dispatchEvent(new CustomEvent('task-updated-in-chat', { detail: { taskId: task.id, task } }))));
    await content.getByText('1 of 1 done').first().waitFor();
    await page.locator('.plan-celebration-stop').click({ timeout: 1500 }).catch(() => {});
    await shot('subtasks');
    await page.evaluate(() => { document.head.insertAdjacentHTML('beforeend', '<link id="fixture-dark" rel="stylesheet" href="/css/dark/index.css">'); document.documentElement.dataset.theme = 'dark'; });
    await page.waitForTimeout(400);
    await shot('subtasks-dark');
    await up.click();
    await sheet.waitFor();
    await shot('sheet-dark');
    await sheet.locator('[data-close]').click();
    await closed();
    await page.evaluate(() => { document.getElementById('fixture-dark').remove(); delete document.documentElement.dataset.theme; });
    await undo.locator('[data-undo]').click();
    await undo.getByText('Undone').waitFor();
    assert.ok(!parent('recTaskSnacks') && !parent('recTaskDrinks'));

    // ----- A guest can send, also privately to a host, but not organize the plan or pick.
    await page.evaluate(async ({ PLAN, ME, SAM }) => { const { state } = await import('/state.js'); state.session.isOwned = false; state.permissions = { currentRole: 'Viewer', isLoading: false }; state.planAccess = { planId: PLAN, userId: ME, role: 'guest', guests: [ME, SAM] }; }, { PLAN, ME, SAM });
    await view.selectOption('all');
    await chat('recChatBoat').waitFor();
    if (!phone) { await chat('recChatBoat').click({ button: 'right' }); } else await hold(chat('recChatBoat'));
    assert.equal(await bar.count(), 0);
    assert.equal(await content.locator('[data-pick]').count(), 0);
    await box.fill('May I bring Lee?');
    await up.click();
    await sheet.waitFor();
    assert.equal(await sheet.locator('[data-part="task"]').isVisible(), false);
    assert.deepEqual(await sheet.locator('#organize-where option').evaluateAll(list => list.map(o => o.value).filter(v => v.startsWith('+'))), []);
    await shot('guest-sheet');
    await sheet.locator('[data-close]').click();
    await closed();
    assert.deepEqual(errors, []);
    await context.close();
}

(async () => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const results = await Promise.allSettled([
        run(browser, { name: 'desktop', options: { viewport: { width: 1280, height: 900 } } }),
        run(browser, { name: 'mobile', options: { viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true } })
    ]);
    await browser.close();
    const failed = results.map((r, i) => r.status === 'rejected' ? `${['desktop', 'mobile'][i]}: ${r.reason.stack}` : null).filter(Boolean);
    if (failed.length) { console.error(failed.join('\n\n')); process.exit(1); }
    console.log('Passed organizing before sending, private messages, picking several, batch changes, merging and guest checks (desktop and mobile).');
})();

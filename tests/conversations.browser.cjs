// Run against Netlify dev (or any static server) on :8889. All reads and writes use fixture data.
// A chat and its task as one card, the task window, the sheet's list, and "Reactions & chats".
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.CONVERSATION_SHOTS;

async function run(browser, { name, options }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const shot = async (label) => { if (SHOTS) { await page.waitForTimeout(350); await page.screenshot({ path: `${SHOTS}/r3-${name}-${label}.png` }); } };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const at = (min) => new Date(Date.UTC(2026, 11, 20, 10, min)).toISOString();
    const message = (id, who, text, min, reactions = {}, extra = {}) => ({ id, createdTime: at(min), fields: { Content: text, SenderID: who, SenderName: { u2: 'Sam', u3: 'Alex' }[who], Timestamp: at(min), SessionID: 'recPlanA', Reactions: JSON.stringify(reactions), ...extra } });
    const item = { 'Item Link': ['recItemA'] };
    const messages = [
        message('recChatBoat', 'u2', 'Can someone book the boats?', 1, { '🔥': ['u2', 'u3'], '👍': ['u2'] }, item),
        message('recReplyBoat', 'u3', 'I can do it', 8, { '❤️': ['u2'] }, { ParentMessageID: 'recChatBoat' }),
        message('recChatEarly', 'u3', 'Can we go earlier?', 3, { '👍': ['u2'] }, item),
        message('recReplyTask', 'u2', 'Someone should ask the captain', 4, {}, { ParentMessageID: 'recChatEarly' }),
        message('recChatGone', 'u2', 'Deleted words', 5, {}, { ...item, IsDeleted: true }),
        message('recChatMenu', 'u3', 'What about lunch?', 6, {}, item)
    ];
    const task = (id, Name, Status, extra = {}) => ({ id, createdTime: at(7), fields: { Name, Status, ProjectId: ['recPlanA'], ...extra } });
    const tasks = [
        task('recTaskBoat', 'Book the boats', 'pending', { LinkedItem: ['recItemA'], DueDate: '2027-01-08' }),
        task('recTaskAsk', 'Ask the captain', 'in_progress'),
        task('recTaskGone', 'Kept without its chat', 'pending', { LinkedItem: ['recItemA'] }),
        task('recTaskOwn', 'Buy sunscreen', 'blocked', { DueDate: '2020-02-01' })
    ];
    let failWrites = false, made = 0;
    const writes = [];
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const isData = url.pathname.startsWith('/api/airtable-data/');
        if (url.hostname === 'localhost' && !isData) {
            if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
            if (url.pathname === '/api/task-archives') return route.fulfill({ json: { archived: [], itemLinks: {} } });
            if (url.pathname === '/api/plan-write') {
                if (failWrites) return route.fulfill({ status: 500, json: { error: 'no' } });
                const { table, record, data } = request.postDataJSON();
                const list = /task/i.test(table) ? tasks : /message/i.test(table) ? messages : null;
                writes.push({ table, record, data });
                if (!list) return route.fulfill({ json: {} });
                if (record) { const found = list.find(r => r.id === record); Object.assign(found.fields, data.fields); return route.fulfill({ json: found }); }
                const created = (data.records || [data]).map(r => ({ id: `recMade${++made}`, createdTime: at(20 + made), fields: { ...r.fields } }));
                list.push(...created);
                return route.fulfill({ json: { records: created, ...created[0] } });
            }
            if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
            return route.continue();
        }
        if (isData) {
            const one = [...messages, ...tasks].find(m => url.pathname.endsWith(`/${m.id}`));
            if (one) return route.fulfill({ json: one });
            return route.fulfill({ json: { records: /Messages/.test(url.pathname) ? messages : /Tasks/.test(url.pathname) ? tasks : [] } });
        }
        return route.abort();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async () => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        document.getElementById('right-sidebar')?.remove();
        localStorage.setItem('jwt', 'fixture');
        const { getCurrentUser } = await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        await import('/components/collab/communityComments.js');
        Object.assign(state.session, { id: 'recPlanA', isOwned: true, user: { id: 'me', name: 'Me', isAuthenticated: true }, userProfiles: new Map([['u2', 'Sam'], ['u3', 'Alex']]),
            reactions: new Map([['recItemA', new Map([['u2', new Set(['🔥', '❤️'])], ['u3', new Set(['🔥'])]])]]) });
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        state.eventDetails.combined.set('_commentTaskLinks', { recChatBoat: 'recTaskBoat', recReplyTask: 'recTaskAsk', recChatGone: 'recTaskGone' });
        state.cart.lockedItems = new Map([['recItemA', { quantity: 1 }]]);
        state.records.all = [{ id: 'recItemA', fields: { Name: 'Sunset kayak tour', Description: 'Paddle.', Price: 40, 'Item Type': 'Bookable Item' } },
            { id: 'recItemB', fields: { Name: 'Picnic', Description: 'Lunch.', Price: 20, 'Item Type': 'Bookable Item' } }];
        invalidateRecordsIndex();
        (await import('/components/collab/collabControl.js')).initCollabControl();
        (await import('/components/unifiedChatPanel.js')).setUCPGetCurrentUser(getCurrentUser);
        const { showDetailModal } = await import('/components/modal.js');
        await showDetailModal(state.records.all[0]);
    });
    const sup = (scope, kind, id) => page.locator(`${scope} .collab-sup[data-collab-kind="${kind}"][data-collab-id="${id}"]`).first();
    const counts = async (locator) => (await locator.locator('.collab-sup-count').allTextContents()).join('/');
    const until = (fn, arg) => page.waitForFunction(fn, arg);
    const sheet = page.locator('.reactions-sheet');
    const menu = page.locator('.plan-status-menu');
    const win = page.locator('#task-modal-overlay');
    const typing = () => page.evaluate(() => ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName));
    const closeWindow = async () => { await page.locator('#task-modal-close').click(); await win.waitFor({ state: 'detached' }); };

    // ----- "Reactions & chats": closed, with counts; no request for the panel first.
    const section = page.locator('#modal-collab-container');
    await until(() => /4/.test(document.querySelector('.modal-collab-counts')?.textContent.replace(/.*reactions?/, '')));
    assert.equal(await section.evaluate(e => e.classList.contains('expanded')), false, 'closed by default');
    assert.equal(await section.evaluate(e => e.previousElementSibling.id), 'modal-details-section', 'directly below Additional details');
    await section.scrollIntoViewIfNeeded();
    await shot('detail-closed');
    await page.locator('#modal-collab-toggle').click();
    const rows = section.locator('.modal-collab-threads li');
    assert.equal(await rows.count(), 3, 'three at most');
    assert.match(await section.innerText(), /🔥 2/);
    assert.equal(await section.locator('input, textarea').count(), 0, 'one place to write');
    await section.scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);
    await section.locator('[data-open="conversation"]').scrollIntoViewIfNeeded();
    assert.ok(await section.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'rows fit');
    await shot('detail-open');

    // ----- The sheet lists chats and tasks; Back returns.
    await section.locator('[data-open="reactions"]').click();
    await sheet.waitFor();
    const threads = sheet.locator('.reactions-sheet-thread');
    assert.equal(await threads.count(), 4, 'two chats, a task made from a reply, and a task whose chat is gone');
    assert.equal(await sheet.locator('.reactions-sheet-back').isVisible(), false);
    await threads.first().scrollIntoViewIfNeeded();
    await shot('sheet-list');
    await threads.filter({ hasText: 'book the boats' }).click();
    assert.match(await sheet.locator('h2').innerText(), /Sam's message/);
    assert.match(await sheet.innerText(), /3 reactions from 2 people/);
    await shot('sheet-chat');
    await threads.filter({ hasText: 'I can do it' }).click();
    assert.match(await sheet.innerText(), /1 reaction from 1 person/);
    await sheet.locator('.reactions-sheet-back').click();
    assert.match(await sheet.locator('h2').innerText(), /Sam's message/);
    assert.match(await page.evaluate(() => document.activeElement.textContent), /I can do it/, 'Back returns to the same row');
    // A reaction made here shows in the detail view too.
    await sheet.locator('.reactions-sheet-quick [data-emoji="🚀"]').click();
    await until(() => /4 reactions/.test(document.querySelector('.reactions-sheet').innerText));
    await sheet.locator('.reactions-sheet-back').click();
    assert.match(await sheet.locator('h2').innerText(), /Sunset kayak/);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    assert.equal(await counts(sup('#modal-collab-body', 'message', 'recChatBoat')), '4/1');
    assert.ok(await page.locator('#detail-modal-overlay').evaluate(e => e.classList.contains('active')), 'the detail view is still open');

    // ----- A task from the detail view: its window opens above.
    await rows.filter({ hasText: 'Kept without its chat' }).locator('.modal-collab-thread').click();
    await win.waitFor();
    await page.waitForTimeout(350);
    await win.locator('.collab-sup[data-collab-kind="task"]').click({ position: { x: 6, y: 6 } });
    await sheet.waitFor();
    assert.match(await sheet.locator('h2').innerText(), /Kept without its chat/);
    assert.equal(await sheet.locator('.reactions-sheet-excerpt').isVisible(), false, 'deleted words stay gone');
    await sheet.locator('.reactions-sheet-close').click();
    await closeWindow();

    // ----- A chat from the detail view: the panel opens at it, without the keyboard.
    await rows.filter({ hasText: 'What about lunch?' }).locator('.modal-collab-thread').click();
    await page.locator('#ucp-content .ucp-msg[data-message-id="recChatMenu"]').waitFor();
    assert.equal(await typing(), false);
    await page.evaluate(async () => { document.getElementById('modal-close-btn').click(); (await import('/components/unifiedChatPanel.js')).setUCPItemScope(null); });

    // ----- "Open" leaves out the chats that are tasks; "All" has them.
    const view = page.locator('#ucp-view-select');
    await view.selectOption('open');
    await page.locator('#ucp-content .ucp-msg[data-message-id="recChatMenu"]').waitFor();
    const listed = () => page.locator('#ucp-content .ucp-msg').evaluateAll(list => list.map(e => e.dataset.messageId));
    assert.deepEqual(await listed(), ['recChatEarly', 'recChatMenu'], 'a chat with only a reply that became a task is still open');
    assert.match(await view.locator('option[value="open"]').textContent(), /Open \(2\)/);
    assert.match(await page.locator('.ucp-view-note').innerText(), /2 resolved or now tasks/);
    await shot('open');
    await page.evaluate(async () => (await import('/components/unifiedChatPanel.js')).setUCPItemScope('recItemA'));
    assert.deepEqual(await listed(), ['recChatEarly', 'recChatMenu']);
    await page.evaluate(async () => (await import('/components/unifiedChatPanel.js')).setUCPItemScope(null));
    await view.selectOption('all');

    // ----- One card in the chat, named by its task.
    const card = page.locator('#ucp-content .ucp-msg[data-message-id="recChatBoat"]');
    const line = card.locator(':scope > .task-line');
    await line.waitFor();
    assert.match(await line.innerText(), /Book the boats[\s\S]*Pending[\s\S]*Due Jan 8/);
    assert.equal(await counts(sup('#ucp-content', 'task', 'recTaskBoat')), '4/1');
    assert.equal(await card.getByText('Can someone book the boats?').isVisible(), false, 'the task’s name replaces the chat’s words');
    assert.equal(await card.locator(':scope > .ucp-actions').count(), 0);
    assert.equal(await page.getByText('Someone should ask the captain').isVisible(), false);
    assert.equal(await page.locator('.ucp-reply[data-message-id="recReplyBoat"] .ucp-reply-body').isVisible(), true, 'its replies stay');
    assert.equal(await page.locator('.ucp-msg[data-message-id="recChatMenu"] > .ucp-actions').count(), 1, 'other chats keep theirs');
    assert.match(await page.locator('.ucp-reply[data-message-id="recReplyTask"] > .task-line').innerText(), /Ask the captain[\s\S]*In Progress/, 'a reply that became a task stays in its thread');
    await card.scrollIntoViewIfNeeded();
    await shot('chat-cards');

    // Status changes straight away, from the keyboard too.
    const status = line.locator('.task-status');
    await status.focus();
    await page.keyboard.press('Enter');
    await menu.waitFor();
    assert.deepEqual(await menu.locator('.plan-status-text').allTextContents(), ['Pending', 'In Progress', 'Blocked', 'Completed', 'Archived']);
    assert.equal(await win.count(), 0, 'the task window stays closed');
    await shot('task-status-menu');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await until(() => /In Progress/.test(document.querySelector('.ucp-msg[data-message-id="recChatBoat"] > .task-line').innerText));
    assert.equal(tasks[0].fields.Status, 'in_progress');
    await page.waitForTimeout(150);
    assert.ok(await page.evaluate(() => document.activeElement.classList.contains('task-status')), 'focus returns to the status');
    failWrites = true;
    await status.click(); await menu.locator('.plan-status-option', { hasText: 'Blocked' }).click();
    await page.waitForTimeout(400);
    assert.match(await status.innerText(), /In Progress/, 'a failed save changes nothing');
    failWrites = false;
    await status.click(); await menu.locator('.plan-status-option', { hasText: 'Completed' }).click();
    await until(() => document.querySelector('.ucp-msg[data-message-id="recChatBoat"]').classList.contains('ucp-msg-task-completed'));
    await status.click(); await menu.locator('.plan-status-option', { hasText: 'In Progress' }).click();
    await until(() => !document.querySelector('.ucp-msg[data-message-id="recChatBoat"]').classList.contains('ucp-msg-task-completed'));

    // ----- The task window: same summary, same replies.
    await line.locator('.task-line-name').click();
    const inWindow = (id) => win.locator(`.task-discussion-message[data-message-id="${id}"]`);
    await inWindow('recReplyBoat').waitFor();
    assert.equal(await counts(sup('#task-modal-overlay .task-modal-header', 'task', 'recTaskBoat')), '4/1');
    assert.match(await inWindow('recChatBoat').innerText(), /Can someone book the boats\?/, 'the chat’s words are here');
    assert.equal(await counts(sup('#task-modal-overlay .task-discussion', 'message', 'recReplyBoat')), '1/');
    await shot('task-window');
    await inWindow('recChatBoat').locator('[aria-label="Add 👍 reaction (1)"]').first().click();
    await until(() => document.querySelector('#task-modal-overlay .task-modal-header .collab-sup-react .collab-sup-count').textContent === '5');
    assert.equal(await counts(sup('#ucp-content', 'task', 'recTaskBoat')), '5/1', 'the chat behind it follows');
    // Reply from the window; and to a reply.
    await sup('#task-modal-overlay .task-modal-header', 'task', 'recTaskBoat').locator('.collab-sup-chat').click();
    assert.equal(await typing(), false, '💬 goes to the replies without the keyboard');
    await inWindow('recReplyBoat').locator('.task-discussion-reply').click();
    await win.locator('.task-discussion textarea').fill('Thank you!');
    await win.locator('.task-discussion [type="submit"]').click();
    await win.locator('.task-discussion-message', { hasText: 'Thank you!' }).waitFor();
    await until(() => document.querySelector('#task-modal-overlay .task-modal-header .collab-sup-chat .collab-sup-count').textContent === '2');
    // The sheet on a reply here, then back to the window.
    await sup('#task-modal-overlay .task-discussion', 'message', 'recReplyBoat').locator('.collab-sup-react').click();
    await sheet.locator('.reactions-sheet-quick [data-emoji="🔥"]').click();
    await until(() => /2 reactions/.test(document.querySelector('.reactions-sheet').innerText));
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    assert.equal(await win.count(), 1, 'Escape closes only the sheet');
    await until(() => [...document.querySelectorAll('.task-discussion-message[data-message-id="recReplyBoat"] .task-discussion-reaction-pill')].length === 2);
    await closeWindow();
    await until(() => /Thank you!/.test(document.querySelector('.ucp-msg[data-message-id="recChatBoat"]')?.innerText));
    assert.equal(await counts(sup('#ucp-content', 'task', 'recTaskBoat')), '5/2');

    // ----- The Tasks view: the same card.
    await page.evaluate(async () => (await import('/components/unifiedChatPanel.js')).openUCPWorkspaceTab('tasks'));
    const taskCard = (id) => page.locator(`.ucp-task-card[data-task-id="${id}"]`);
    await taskCard('recTaskBoat').waitFor();
    assert.match(await taskCard('recTaskBoat').innerText(), /Sam[\s\S]*Book the boats[\s\S]*In Progress/);
    assert.equal(await page.locator('.ucp-task-card .ucp-actions, .ucp-task-card .ucp-msg-body').count(), 0);
    assert.equal(await counts(sup('.ucp-task-card', 'task', 'recTaskBoat')), '5/2', 'the same numbers as the chat');
    assert.doesNotMatch(await taskCard('recTaskGone').innerText(), /Deleted words/);
    assert.match(await taskCard('recTaskOwn').innerText(), /Buy sunscreen[\s\S]*Blocked[\s\S]*Overdue Feb 1/);
    await shot('tasks');
    // Its first reaction starts its thread; the count is there at once.
    await taskCard('recTaskOwn').locator('.collab-sup-react').click();
    await sheet.locator('.reactions-sheet-quick [data-emoji="👍"]').click();
    await until(() => /1 reaction from 1 person/.test(document.querySelector('.reactions-sheet').innerText));
    await page.keyboard.press('Escape');
    await until(() => document.querySelector('.ucp-task-card[data-task-id="recTaskOwn"] .collab-sup-react .collab-sup-count').textContent === '1');
    assert.equal(messages.filter(m => /^\[TASK:recTaskOwn\]/.test(m.fields.Content)).length, 1);
    // Status here moves it to its new group, and the list keeps its top.
    await taskCard('recTaskOwn').locator('.task-status').click();
    await menu.locator('.plan-status-option', { hasText: 'Pending' }).click();
    await until(() => /Pending/.test(document.querySelector('.ucp-task-card[data-task-id="recTaskOwn"]')?.closest('.ucp-tasks-group').querySelector('.ucp-tasks-group-label').textContent));
    assert.equal(await page.locator('#ucp-content .ucp-view-chips').count(), 1);
    assert.equal(await page.locator('.ucp-task-card').count(), 4);
    // 💬 goes to its replies, where there is a box for one.
    await taskCard('recTaskOwn').locator('.collab-sup-chat').click();
    await win.locator('.task-discussion textarea').waitFor();
    await closeWindow();
    await view.selectOption('all');
    await card.waitFor();
    assert.equal(await win.count(), 0);
    // The task's own thread shows its task once, not "Task: …" as well.
    const own = page.locator('#ucp-content .ucp-msg', { hasText: 'Buy sunscreen' });
    assert.equal(await own.locator('.ucp-msg-body').first().isVisible(), false);

    // ----- View-only: labels, no changes.
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        state.session.isArchived = true;
        document.body.classList.add('plan-view-readonly');
        await (await import('/components/unifiedChatPanel.js')).openUCPWorkspaceTab('tasks');
    });
    await taskCard('recTaskBoat').waitFor();
    assert.equal(await page.locator('button.task-status').count(), 0);
    await taskCard('recTaskBoat').locator('.task-line-name').click();
    await inWindow('recReplyBoat').waitFor();
    await until(() => /not reply or react/.test(document.querySelector('.task-discussion-status').textContent));
    assert.ok(await win.locator('.task-discussion textarea').isDisabled());
    await closeWindow();

    // ----- Signed out in an open plan: archive needs an account.
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        state.session.isArchived = false;
        state.session.user = { id: 'guest-1', name: 'Guest', isAuthenticated: false };
        document.body.classList.remove('plan-view-readonly');
        await (await import('/components/unifiedChatPanel.js')).openUCPWorkspaceTab('tasks');
    });
    await taskCard('recTaskBoat').locator('.task-status').click();
    assert.equal(await menu.locator('.plan-status-option', { hasText: 'Archived' }).getAttribute('aria-disabled'), 'true');
    await page.keyboard.press('Escape');

    // Reopened, the section is closed again; an item with nothing says so.
    await page.evaluate(async () => {
        document.body.classList.remove('ucp-panel-open', 'ucp-panel-active');
        const { state } = await import('/state.js');
        const { showDetailModal } = await import('/components/modal.js');
        await showDetailModal(state.records.all[1]);
    });
    assert.equal(await section.evaluate(e => e.classList.contains('expanded')), false);
    await page.locator('#modal-collab-toggle').click();
    assert.match(await section.innerText(), /No reactions yet[\s\S]*No open chats or tasks/);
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
    console.log('Passed chat and task card, task window, sheet list, and detail section checks (desktop and mobile).');
})();

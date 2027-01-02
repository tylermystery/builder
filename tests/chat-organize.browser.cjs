// Run against Netlify dev (or any static server) on :8889. All reads and writes use fixture data.
// Panel views, showing or hiding what is done, links to a view, adding tasks, celebrations, task priority, creating a task somewhere else, and moving chats.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.CONVERSATION_SHOTS;

async function run(browser, { name, options }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const shot = async (label) => { if (SHOTS) { await page.waitForTimeout(350); await page.screenshot({ path: `${SHOTS}/organize-${name}-${label}.png` }); } };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const at = min => new Date(Date.UTC(2026, 11, 20, 10, min)).toISOString();
    const message = (id, Content, min, extra = {}) => ({ id, createdTime: at(min), fields: { Content, SenderID: 'u2', SenderName: 'Sam', Timestamp: at(min), SessionID: ['recPlanA'], ...extra } });
    let messages = [
        message('recChatBoat', 'Can someone book the boats?', 1),
        message('recReplyBoat', 'I can do it', 2, { ParentMessageID: 'recChatBoat' }),
        message('recChatMenu', 'What about lunch?', 3, { 'Item Link': ['recItemA'] })
    ];
    const task = (id, Name, Priority, Order) => ({ id, createdTime: at(5), fields: { Name, Status: 'pending', ProjectId: ['recPlanA'], Order, ...(Priority && { Priority }) } });
    let tasks = [task('recTaskPlain', 'Buy sunscreen', null, 1), task('recTaskLow', 'Pack snacks', 'low', 2), task('recTaskHigh', 'Book the captain', 'High', 3)];
    const plans = [
        { id: 'recPlanOld', name: 'Alpha, edited long ago', activeAt: at(0) },
        { id: 'recPlanGone', name: 'Archived plan', activeAt: at(9), archived: true },
        { id: 'recPlanNew', name: 'Zulu, edited lately', activeAt: at(8) },
        { id: 'recPlanOpened', name: 'Opened here' }
    ];
    const calls = [];
    let made = 0, failMove = true, failTask = false;
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const isData = url.pathname.startsWith('/api/airtable-data/');
        if (url.hostname !== 'localhost') return route.abort();
        if (isData) {
            const one = [...messages, ...tasks].find(record => url.pathname.endsWith(`/${record.id}`));
            return route.fulfill({ json: one || { records: /Messages/.test(url.pathname) ? messages : /Tasks/.test(url.pathname) ? tasks : [] } });
        }
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/api/task-archives') return route.fulfill({ json: { archived: [], itemLinks: {} } });
        if (url.pathname === '/api/plan-write') {
            const { table, record, data } = request.postDataJSON();
            const list = /task/i.test(table) ? tasks : /message/i.test(table) ? messages : null;
            if (!list) return route.fulfill({ json: {} });
            if (failTask) return route.fulfill({ status: 500, json: { error: 'no' } });
            calls.push({ table, record, fields: data.fields || data.records?.[0].fields });
            if (record) { const found = list.find(r => r.id === record); Object.assign(found.fields, data.fields); return route.fulfill({ json: found }); }
            const created = { id: `recMade${++made}`, createdTime: at(20), fields: { ...(data.fields || data.records[0].fields) } };
            list.push(created);
            return route.fulfill({ json: { records: [created], ...created } });
        }
        if (url.pathname === '/api/task-move') {
            if (request.method() === 'GET') return route.fulfill({ json: { plans } });
            const body = request.postDataJSON();
            if (body.previewAssignments) return route.fulfill({ json: { missing: 0, invitable: 0, fingerprint: 'f', people: [] } });
            calls.push({ move: 'task', ...body });
            const moved = tasks.find(t => t.id === body.taskId);
            tasks = tasks.filter(t => t !== moved);
            return route.fulfill({ json: { task: { ...moved, fields: { ...moved.fields, ProjectId: [body.destinationPlanId], LinkedItem: [] } }, movedMessageIds: [] } });
        }
        if (url.pathname === '/api/chat-move') {
            if (failMove) { failMove = false; return route.fulfill({ status: 502, json: { error: 'The chat could not be moved. Nothing was changed. Try again.' } }); }
            const body = request.postDataJSON();
            calls.push({ move: 'chat', ...body });
            const ids = messages.filter(m => m.id === body.messageId || m.fields.ParentMessageID === body.messageId).map(m => m.id);
            messages = messages.filter(m => !ids.includes(m.id));
            return route.fulfill({ json: { movedMessageIds: ids } });
        }
        if (url.pathname === '/api/plan-history') return route.fulfill({ json: { coverage: 'complete', entries: [
            { createdAt: at(6), userName: 'Sam', changes: [{ type: 'task', text: 'Created task “Pack snacks”' }, { type: 'chat', text: 'Posted a message' }] },
            { createdAt: at(5), userName: 'Sam', changes: [{ type: 'item', text: 'Added “Sunset kayak tour”' }] }
        ] } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async () => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        document.getElementById('right-sidebar')?.remove();
        localStorage.setItem('jwt', 'fixture');
        localStorage.setItem('wtf_recent_plan_ids', JSON.stringify(['recPlanA', 'recPlanOpened']));
        const { getCurrentUser } = await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        Object.assign(state.session, { id: 'recPlanA', isOwned: true, user: { id: 'me', name: 'Me', isAuthenticated: true } });
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        state.cart.lockedItems = new Map([['recItemA', { quantity: 1 }]]);
        state.cart.items = new Map([['manual-1', { quantity: 1 }]]);
        state.records.all = [{ id: 'recItemA', fields: { Name: 'Sunset kayak tour' } }, { id: 'manual-1', fields: { Name: 'Beach picnic' } }];
        invalidateRecordsIndex();
        (await import('/components/collab/collabControl.js')).initCollabControl();
        const panel = await import('/components/unifiedChatPanel.js');
        panel.setUCPGetCurrentUser(getCurrentUser);
        panel.openUCPWorkspaceTab();
    });
    const view = page.locator('#ucp-view-select');
    const chat = id => page.locator(`#ucp-content [data-message-id="${id}"]`).first();
    const groups = select => select.evaluate(e => [...e.querySelectorAll('optgroup')].map(g => [g.label, [...g.children].map(o => o.textContent)]));
    const order = [['Recently opened', ['Opened here']], ['Other plans', ['Zulu, edited lately', 'Alpha, edited long ago']], ['Archive', ['Archived plan']]];

    // ----- The panel starts on All, and lists its views in this order.
    await chat('recChatBoat').waitFor();
    assert.equal(await view.inputValue(), 'all');
    assert.deepEqual((await view.locator('option:not([hidden])').allTextContents()).map(text => text.replace(/[^A-Za-z]/g, '')), ['All', 'Tasks', 'Open', 'History', 'Private']);
    const header = page.locator('#unified-chat-panel .ucp-header').first();
    assert.ok(await header.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'the header fits');
    await shot('header-all');

    // ----- Tasks sort by priority, and a card's priority can be changed.
    await view.selectOption('tasks');
    const names = page.locator('.ucp-task-card .task-line-name span');
    await names.first().waitFor();
    assert.deepEqual(await names.allTextContents(), ['Book the captain', 'Buy sunscreen', 'Pack snacks']);
    await shot('tasks');
    await page.locator('[data-task-priority-id="recTaskPlain"]').first().click();
    await shot('priority-menu');
    await page.locator('.plan-status-menu .plan-status-option', { hasText: 'Medium' }).click();
    await page.waitForFunction(() => /Medium/.test(document.querySelector('[data-task-priority-id="recTaskPlain"]')?.textContent));
    assert.deepEqual(calls.at(-1).fields, { Priority: 'medium' });
    assert.deepEqual(await names.allTextContents(), ['Book the captain', 'Buy sunscreen', 'Pack snacks']);

    // ----- The box at the bottom adds tasks here, and keeps a half-written message for the chat views.
    const box = page.locator('#ucp-message-input');
    await view.selectOption('all');
    await box.fill('Half a message');
    await view.selectOption('tasks');
    assert.equal(await box.inputValue(), '');
    assert.equal(await box.getAttribute('placeholder'), 'Add a task...');
    await box.fill('Bring towels');
    await box.press('Shift+Enter');
    await box.pressSequentially('One each');
    await box.press('Enter');
    await names.filter({ hasText: 'Bring towels' }).waitFor();
    const typed = calls.at(-1).fields;
    assert.deepEqual([typed.Name, typed.Description, typed.Order, typed.Status], ['Bring towels', 'One each', 4, 'pending']);
    assert.equal(await box.evaluate(e => e === document.activeElement && !e.value), true, 'ready for the next one');
    await shot('add-task');
    failTask = true;
    await box.fill('Will not save');
    await box.press('Enter');
    await page.waitForFunction(() => document.querySelector('#ucp-message-input').value === 'Will not save');
    failTask = false;
    await page.locator('#ucp-task-details-btn').click();
    assert.equal(await page.locator('#task-name').inputValue(), 'Will not save');
    await page.locator('#task-modal-close').click();
    await page.locator('#task-modal-overlay').waitFor({ state: 'detached' });
    assert.equal(await box.inputValue(), 'Will not save', 'closing the window keeps it');
    await box.fill('');
    await page.selectOption('#ucp-attach-select', 'recItemA');
    await box.fill('Check the paddles');
    await box.press('Enter');
    await names.filter({ hasText: 'Check the paddles' }).waitFor();
    assert.deepEqual(calls.at(-1).fields.LinkedItem, ['recItemA']);
    await page.selectOption('#ucp-attach-select', '');
    await view.selectOption('all');
    assert.equal(await box.inputValue(), 'Half a message');
    await box.fill('');
    await view.selectOption('tasks');

    // ----- Finishing something is celebrated, with how much of the plan is done.
    const party = page.locator('.plan-celebration');
    const setStatus = async (name, label) => {
        await page.locator('.ucp-task-card', { hasText: name }).locator('.task-status').click();
        await page.locator('.plan-status-menu .plan-status-option', { hasText: label }).click();
    };
    await setStatus('Bring towels', 'Done');
    await party.waitFor();
    await page.waitForTimeout(1100);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/organize-${name}-party.png` });
    const stats = await party.innerText();
    assert.match(stats, /Task complete![\s\S]*Bring towels/);
    const [, finished, open] = stats.match(/(\d+) completed · (\d+) open/).map(Number);
    assert.equal(finished, 1);
    assert.match(stats, new RegExp(`${Math.floor(finished / (finished + open) * 100)}%`));
    assert.equal(await party.evaluate(e => { const c = e.querySelector('.plan-celebration-card').getBoundingClientRect(); return e.contains(document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2)); }), true, 'what is behind it can’t be pressed');
    const play = party.locator('.plan-celebration-hint');
    assert.equal(await play.isVisible(), true, 'a completed task offers a game');
    const stop = async () => { await page.locator('.plan-celebration-stop').click(); await party.waitFor({ state: 'detached' }); };
    await page.evaluate(async () => (await import('/utils/workDone.js')).workDone({ kind: 'item', how: 'done', name: 'Another' }));
    await party.getByText('2 in a row').waitFor();
    await stop();
    await setStatus('Check the paddles', 'Archive');
    await party.getByText('Task archived!').waitFor();
    assert.equal(await play.isVisible(), false, 'archiving doesn’t');
    await party.waitFor({ state: 'detached' });
    await page.locator('details.ucp-tasks-group summary').click();
    await setStatus('Check the paddles', 'To do');
    await page.waitForTimeout(500);
    assert.equal(await party.count(), 0, 'reopening is not celebrated');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        const { setThreadResolved } = await import('/utils/openConversations.js');
        window.kept = { tasks: state.tasks.byProject.get('recPlanA'), details: state.eventDetails.combined.get('_taskStatuses') };
        state.tasks.byProject.set('recPlanA', []);
        state.eventDetails.combined.set('_taskStatuses', { 'detail:date': 'gtg', 'detail:goals': 'gtg' });
        state.session.completedItems = new Set(['recItemA', 'manual-1']);
        setThreadResolved('recChatMenu', true);
        setThreadResolved('recChatBoat', true);
    });
    await party.getByText('Everything is done!').waitFor();
    assert.match(await party.innerText(), /100%[\s\S]*0 open/);
    const still = () => party.locator('canvas').evaluate(c => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let sum = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) sum += i % 9973; return sum; });
    await page.waitForTimeout(100);
    const first = await still();
    await page.waitForTimeout(200);
    assert.ok(first > 0 && first === await still(), 'reduced motion: confetti that stays still');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/organize-${name}-finale-still.png` });
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        const { setThreadResolved } = await import('/utils/openConversations.js');
        state.tasks.byProject.set('recPlanA', window.kept.tasks);
        state.eventDetails.combined.set('_taskStatuses', window.kept.details);
        state.session.completedItems = new Set();
        setThreadResolved('recChatMenu', false);
        setThreadResolved('recChatBoat', false);
    });
    await stop();
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    // A busy phone can stamp the first frame earlier than the confetti was thrown. It still shows.
    const painted = await page.evaluate(async () => {
        const real = window.requestAnimationFrame;
        let early = 120;
        window.requestAnimationFrame = draw => real.call(window, now => { const by = early; early = 0; draw(now - by); });
        const { celebrate } = await import('/components/planCelebration.js');
        celebrate({ kind: 'chat', how: 'resolved', name: 'Early frame' });
        window.requestAnimationFrame = real;
        await new Promise(resolve => setTimeout(resolve, 450));
        const canvas = document.querySelector('.plan-celebration canvas');
        return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((value, i) => i % 4 === 3 && value);
    });
    assert.equal(painted, true, 'confetti is there after an early first frame');
    await stop();

    // ----- Creating a task has Priority and Organize, and can put it in another plan.
    const win = page.locator('#task-modal-overlay');
    const create = messageId => page.evaluate(async id => { (await import('/components/taskManager.js')).showTaskModal(null, 'recPlanA', id); }, messageId);
    await create(null);
    await page.locator('#task-name').fill('Rent a van');
    await page.locator('#task-priority').selectOption('high');
    assert.ok(await page.locator('#task-due-time').isDisabled(), 'a time is for a day');
    await page.locator('#task-due-date').fill('2031-05-06');
    await page.locator('#task-due-time').fill('09:15');
    await shot('create-time');
    assert.ok((await page.locator('#task-status option').allTextContents()).every(text => !/Archived/.test(text)));
    await page.getByLabel('Organize', { exact: true }).selectOption('recItemA');
    await win.locator('button[type="submit"]').click();
    await win.waitFor({ state: 'detached' });
    const made1 = calls.find(call => call.fields?.Name === 'Rent a van');
    assert.equal(made1.fields.Priority, 'high');
    assert.deepEqual([made1.fields.DueDate, made1.fields.DueTime], ['2031-05-06', '09:15']);
    assert.deepEqual([made1.fields.LinkedItem].flat(), ['recItemA']);

    await create(null);
    await page.locator('#task-name').fill('Task for elsewhere');
    await page.getByLabel('Organize', { exact: true }).selectOption('move-to-plan');
    const destination = page.locator('#task-create-destination');
    await page.waitForFunction(() => !document.querySelector('#task-create-destination').disabled);
    assert.deepEqual(await groups(destination), order);
    assert.equal(await page.locator('#task-create-catalog').isVisible(), false);
    await destination.scrollIntoViewIfNeeded();
    await shot('create-organize');
    assert.ok(await win.locator('form').evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'the form fits');
    await destination.selectOption('recPlanNew');
    await win.locator('button[type="submit"]').click();
    await page.waitForFunction(() => !document.querySelector('#task-modal-overlay'));
    const moved = calls.find(call => call.move === 'task');
    assert.equal(moved.destinationPlanId, 'recPlanNew');
    assert.equal(tasks.some(t => t.fields.Name === 'Task for elsewhere'), false);

    // Making it a catalog item saves the task, then carries on in the saved task's window.
    await create(null);
    await page.locator('#task-name').fill('Sunrise yoga');
    await page.getByLabel('Organize', { exact: true }).selectOption('make-catalog-item');
    assert.equal(await page.locator('#task-create-catalog').isVisible(), true);
    await win.locator('button[type="submit"]').click();
    await page.locator('#task-catalog-name').waitFor();
    assert.equal(await page.locator('#task-catalog-name').inputValue(), 'Sunrise yoga');
    assert.equal(tasks.filter(t => t.fields.Name === 'Sunrise yoga').length, 1);
    await page.locator('#task-modal-close').click();
    await win.waitFor({ state: 'detached' });

    // ----- An open chat moves to an item, to a custom item, or back to the whole plan.
    await view.selectOption('all');
    const dialog = page.locator('#move-chat-dialog');
    const openMove = async id => {
        await chat(id).locator('.ucp-more-btn').first().click();
        await page.getByText('Move chat…').click();
        await dialog.waitFor();
    };
    const submit = dialog.locator('[type="submit"]');
    for (const [item, link, content] of [['recItemA', ['recItemA'], undefined], ['manual-1', null, '[PLAN_COMMENT:item:manual-1] Can someone book the boats?'], ['', null, 'Can someone book the boats?']]) {
        await openMove('recChatBoat');
        assert.equal(await submit.isDisabled(), true, 'nothing to do until another place is chosen');
        await dialog.locator('#move-chat-item').selectOption(item);
        if (item === 'recItemA') await shot('move-item');
        await submit.click();
        await dialog.waitFor({ state: 'detached' });
        const saved = calls.filter(call => call.record === 'recChatBoat').at(-1).fields;
        assert.deepEqual(saved['Item Link'], link);
        assert.equal(saved.Content, content);
    }

    // ----- Or to another plan, with its replies. A failure can be tried again.
    await openMove('recChatBoat');
    await dialog.getByLabel('Another plan').check();
    await page.waitForFunction(() => !document.querySelector('#move-chat-plan').disabled);
    assert.deepEqual(await groups(dialog.locator('#move-chat-plan')), order);
    await dialog.locator('#move-chat-plan').selectOption('recPlanOpened');
    await shot('move-plan');
    await submit.click();
    await dialog.getByText('Nothing was changed').waitFor();
    await submit.click();
    await dialog.getByText('Moved to Opened here.').waitFor();
    assert.deepEqual(calls.at(-1), { move: 'chat', messageId: 'recChatBoat', sourcePlanId: 'recPlanA', destinationPlanId: 'recPlanOpened' });
    await dialog.getByRole('button', { name: 'Done' }).click();
    assert.equal(await page.locator('#ucp-content [data-message-id="recChatBoat"]').count(), 0);
    assert.equal(await chat('recChatMenu').count(), 1);

    // ----- Hide done / Show done: each view keeps its own setting. A link carries what is shown.
    const add = (id, text, min, extra) => { const m = message(id, text, min, extra); messages.push(m); return m; };
    add('recChatSettled', 'Shall we meet at nine?', 10);
    add('recChatDone', 'Print the tickets', 11);
    add('recChatStill', 'Settled, but a reply is a task', 12);
    add('recReplyStill', 'Call the marina', 13, { ParentMessageID: 'recChatStill' });
    tasks.push({ ...task('recTaskDone', 'Print the tickets', null, 8) }, { ...task('recTaskOld', 'Old errand', null, 9) }, task('recTaskMarina', 'Call the marina', null, 10));
    tasks.find(t => t.id === 'recTaskDone').fields.Status = 'completed';
    tasks.find(t => t.id === 'recTaskOld').fields.Status = 'archived';
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        const { setThreadResolved } = await import('/utils/openConversations.js');
        const api = await import('/api.js');
        const { loadProjectTasks } = await import('/utils/projectTasks.js');
        state.eventDetails.combined.set('_commentTaskLinks', { recChatDone: 'recTaskDone', recReplyStill: 'recTaskMarina' });
        for (const id of ['recChatSettled', 'recChatStill']) setThreadResolved(id, true, { id: 'me', name: 'Me' });
        await loadProjectTasks('recPlanA', api.fetchTasks, { force: true });
        const panel = await import('/components/unifiedChatPanel.js');
        panel.hideUnifiedChatPanel();
        await panel.showUnifiedChatPanel();
    });
    const done = page.locator('#ucp-done-toggle');
    const listed = () => page.locator('#ucp-content .ucp-msg').evaluateAll(list => list.map(e => e.dataset.messageId));
    const param = key => new URL(page.url()).searchParams.get(key);
    await chat('recChatSettled').waitFor();
    assert.deepEqual(await listed(), ['recChatMenu', 'recChatSettled', 'recChatDone', 'recChatStill']);
    assert.equal((await done.innerText()).trim(), 'Hide done');
    await done.click();
    assert.deepEqual(await listed(), ['recChatMenu', 'recChatStill'], 'a chat with an unfinished task in it stays');
    assert.match(await page.locator('.ucp-view-note').innerText(), /Hidden: 2 done/);
    assert.equal(param('done'), 'hide');
    await shot('all-hide-done');
    assert.ok(await header.evaluate(e => [...e.querySelectorAll('button, select')].every(c => { const a = c.getBoundingClientRect(), b = e.getBoundingClientRect(); return !a.width || (a.left >= b.left && a.right <= b.right + 1); })), 'every control fits');
    assert.ok(await page.locator('#ucp-attach-select').evaluate(e => e.getBoundingClientRect().width >= 90), 'the item can be read');
    await view.selectOption('open');
    assert.equal(param('done'), null, 'Open hides what is done unless asked');
    assert.deepEqual(await listed(), ['recChatMenu']);
    await page.locator('.ucp-view-note-show').click();
    assert.deepEqual(await listed(), ['recChatMenu', 'recChatSettled', 'recChatDone']);
    assert.equal(param('done'), 'show');
    await shot('open-show-done');
    await view.selectOption('tasks');
    await names.first().waitFor();
    assert.ok((await names.allTextContents()).includes('Print the tickets'));
    await done.click();
    const left = await names.allTextContents();
    assert.ok(!left.includes('Print the tickets') && !left.includes('Old errand') && left.includes('Call the marina'));
    await shot('tasks-hide-done');

    // Finishing a task while done is hidden takes its chat away.
    await view.selectOption('all');
    assert.deepEqual(await listed(), ['recChatMenu', 'recChatStill']);
    await page.evaluate(async () => { const api = await import('/api.js'); const result = await api.updateTask('recTaskMarina', { Status: 'completed' }); window.dispatchEvent(new CustomEvent('task-updated-in-chat', { detail: { taskId: 'recTaskMarina', task: result } })); });
    await page.waitForFunction(() => !document.querySelector('#ucp-content [data-message-id="recChatStill"]'));

    // The link opens the same view, item and setting, also when its plan opens after the panel.
    await page.locator('#ucp-attach-select').selectOption('recItemA');
    await page.locator('#ucp-attach-clear').waitFor();
    await shot('all-item');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.copied = text; } } }));
    await page.locator('#ucp-copy-link-btn').click();
    await page.waitForFunction(() => window.copied);
    const link = new URL(await page.evaluate(() => window.copied));
    assert.deepEqual(Object.fromEntries(link.searchParams), { session: 'recPlanA', chat: 'all', done: 'hide', chatItem: 'recItemA' });
    const reopened = await page.evaluate(async query => {
        const { state } = await import('/state.js');
        const panel = await import('/components/unifiedChatPanel.js');
        panel.setUCPItemScope(null);
        panel.hideUnifiedChatPanel();
        const closed = location.search;
        state.session.id = null;
        await panel.syncUCPWithUrl(new URLSearchParams(query));
        state.session.id = 'recPlanA';
        document.dispatchEvent(new CustomEvent('planStateChanged'));
        return { closed, preferences: panel.getUCPWorkspacePreferences() };
    }, link.search);
    assert.equal(/chat|done/.test(reopened.closed), false, 'closing clears the address');
    assert.equal(reopened.preferences.selectedItemId, 'recItemA');
    assert.equal(reopened.preferences.doneShown.all, false);
    assert.equal(await page.locator('#ucp-attach-select').inputValue(), 'recItemA');
    await page.locator('#ucp-attach-clear').click();
    assert.equal(param('chatItem'), null);

    // History has a filter by type of change in the same place.
    await view.selectOption('history');
    await page.locator('.ucp-history-entry').first().waitFor();
    assert.equal(await done.isVisible(), false);
    assert.equal(await page.locator('.ucp-history-change').count(), 3);
    await page.locator('#ucp-history-filter').selectOption('tasks');
    assert.deepEqual(await page.locator('.ucp-history-change').allTextContents(), ['Created task “Pack snacks”']);
    assert.equal(param('changes'), 'tasks');
    await shot('history');
    await view.selectOption('all');
    assert.equal(param('changes'), null);
    await done.click();

    // ----- A guest isn't offered the move.
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        state.planAccess = { planId: 'recPlanA', userId: 'me', role: 'guest' };
    });
    await view.selectOption('open');
    await view.selectOption('all');
    const more = chat('recChatMenu').locator('.ucp-more-btn').first();
    if (await more.isVisible()) { await more.click(); assert.equal(await page.getByText('Move chat…').count(), 0); }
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
    console.log('Passed panel views, done and link, quick add, celebration, task priority, create-and-organize, and chat move checks (desktop and mobile).');
})();

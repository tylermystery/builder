// Run against Netlify dev (or any static server) on :8889. All reads and writes use fixture data.
// The organizing board: plans side by side, dragging to merge and move, asking about people and guests, undo, and the phone.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.CONVERSATION_SHOTS;
const rec = name => `rec${name}${'0'.repeat(14 - name.length)}`;
const A = rec('PlanA'), B = rec('PlanB'), C = rec('PlanC'), ME = rec('Me'), SAM = rec('Sam'), KAYAKS = rec('Kayaks'), BANDITEM = rec('Bander');

async function run(browser, { name, options, dark }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const shot = async label => { if (SHOTS) { await page.waitForTimeout(250); await page.screenshot({ path: `${SHOTS}/board-${name}-${label}.png` }); } };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace('<html', dark ? '<html data-theme="dark"' : '<html');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const at = min => new Date(Date.UTC(2026, 11, 20, 10, min)).toISOString();
    const message = (id, plan, Content, min, extra = {}) => ({ id: rec(id), createdTime: at(min), fields: { Content, SenderID: SAM, SenderName: 'Sam', Timestamp: at(min), SessionID: [plan], ...extra } });
    const task = (id, plan, Name, Order, extra = {}) => ({ id: rec(id), createdTime: at(0), fields: { Name, Status: 'pending', ProjectId: [plan], Order, ...extra } });
    const messages = [
        message('Boat', A, 'Can someone book the boats?', 1), message('BoatRe', A, 'I can do it', 2, { ParentMessageID: rec('Boat') }), message('Lunch', A, 'What about lunch?', 3),
        message('Cups', A, 'We need cups', 4, { 'Item Link': [KAYAKS] }), message('Flowers', B, 'Which flowers?', 1), message('Cake', B, 'Cake tasting on Friday', 2)
    ];
    const tasks = [
        task('Captain', A, 'Book the captain', 1, { DueDate: '2026-12-01', Priority: 'High' }), task('Call', A, 'Call the marina', 2, { ParentTask: [rec('Captain')], Assignee: [SAM] }), task('Ice', A, 'Buy ice', 3), task('Pack', A, 'Pack snacks', 4, { Assignee: [SAM], Priority: 'low' }),
        task('Invites', B, 'Send the invites', 1), task('Band', B, 'Hire the band', 2)
    ];
    const plans = { [A]: { Name: 'Beach day', Collaborators: [ME, SAM] }, [B]: { Name: 'Garden wedding', Collaborators: [ME] }, [C]: { Name: 'Company picnic', Collaborators: [ME] } };
    const details = { [A]: {}, [B]: {}, [C]: {} };
    const items = { [B]: { lockedInItems: { [BANDITEM]: {} }, ideasItems: { 'manual-cake': {} }, aiRecords: { 'manual-cake': { fields: { Name: 'Wedding cake' } } } } };
    const shared = { [A]: [], [B]: [rec('Flowers')], [C]: [] };
    const calls = [];
    let made = 0, failMoves = false;
    const byId = id => [...messages, ...tasks].find(record => record.id === id);
    const aside = list => { const ids = new Set(list); for (let size = -1; size !== ids.size;) { size = ids.size; for (const m of messages) if (ids.has(m.fields.ParentMessageID)) ids.add(m.id); } return [...ids]; };
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.hostname !== 'localhost') return route.abort();
        const json = (body, status = 200) => route.fulfill({ status, json: body });
        if (url.pathname.startsWith('/api/airtable-data/')) {
            const one = byId(url.pathname.split('/').pop());
            if (one) return json(one);
            const wanted = url.searchParams.get('filterByFormula') || '';
            if (/Messages/.test(url.pathname)) return json({ records: messages.filter(m => wanted.includes(m.fields.SessionID[0])) });
            if (/Tasks/.test(url.pathname)) return json({ records: tasks.filter(t => wanted.includes(t.fields.ProjectId[0])) });
            if (/Sessions/.test(url.pathname)) return json({ records: Object.keys(plans).filter(id => wanted.includes(id)).map(id => ({ id, fields: { ...plans[id], 'Items with Variations': JSON.stringify({ ...items[id], eventDetails: details[id] }) } })) });
            if (/tblUA4uuS8IYlhKpD/.test(url.pathname)) return json({ records: [{ id: BANDITEM, fields: { Name: 'The Merry Band' } }].filter(item => wanted.includes(item.id)) });
            return json({ records: [] });
        }
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        const body = request.method() === 'GET' ? null : request.postDataJSON?.();
        if (url.pathname === '/api/plan-write') {
            const list = /task/i.test(body.table) ? tasks : /message/i.test(body.table) ? messages : null;
            if (!list) return json({});
            calls.push(body);
            if (request.method() === 'DELETE') { const i = list.findIndex(r => r.id === body.record); list.splice(i, 1); return json({ id: body.record, deleted: true }); }
            const save = (id, fields) => { const found = list.find(r => r.id === id); for (const [key, value] of Object.entries(fields)) { if (value === null) delete found.fields[key]; else found.fields[key] = value; } return found; };
            if (body.record) return json(save(body.record, body.data.fields));
            if (request.method() === 'PATCH') return json({ records: body.data.records.map(({ id, fields }) => save(id, fields)) });
            const created = { id: rec(`Made${++made}`), createdTime: at(20), fields: { ...(body.data.fields || body.data.records[0].fields) } };
            list.push(created);
            return json({ records: [created], ...created });
        }
        if (url.pathname === '/api/task-move') {
            if (request.method() === 'GET') return json({ plans: [B, C].map(id => ({ id, name: plans[id].Name })) });
            const moved = byId(body.taskId);
            if (moved.fields.ProjectId[0] !== body.sourcePlanId) return json({ error: 'not there' }, 409);
            const missing = (moved.fields.Assignee || []).filter(id => !plans[body.destinationPlanId].Collaborators.includes(id));
            if (body.previewAssignments) return json({ missing: missing.length, invitable: missing.length, fingerprint: 'f', people: missing.map(() => ({ label: 'Sam', canInvite: true })) });
            if (failMoves) return json({ error: 'Task storage is unavailable. Please try again.' }, 502);
            if (missing.length && !body.assignmentChoice) return json({ error: 'Choose what to do' }, 409);
            calls.push({ move: 'task', ...body });
            if (body.assignmentChoice === 'remove') moved.fields.Assignee = [];
            Object.assign(moved.fields, { ProjectId: [body.destinationPlanId], LinkedItem: [] });
            const ids = aside(messages.filter(m => m.fields.Content.includes(`TASK:${body.taskId}]`)).map(m => m.id));
            for (const m of messages) if (ids.includes(m.id)) m.fields.SessionID = [body.destinationPlanId];
            return json({ task: structuredClone(moved), movedMessageIds: ids });
        }
        if (url.pathname === '/api/chat-move') {
            const root = byId(body.messageId);
            if (root.fields.SessionID[0] !== body.sourcePlanId || root.fields.ParentMessageID) return json({ error: 'not there' }, 409);
            calls.push({ move: 'chat', ...body });
            const ids = aside([body.messageId]);
            for (const m of messages) if (ids.includes(m.id)) m.fields.SessionID = [body.destinationPlanId];
            return json({ movedMessageIds: ids });
        }
        if (url.pathname === '/api/chat-finished') {
            calls.push({ finished: body });
            const list = details[body.planId]._resolvedChatThreads ||= {};
            for (const id of body.messageIds) if (body.done) list[id] = { at: at(9) }; else delete list[id];
            return json({ ok: true });
        }
        if (url.pathname === '/api/task-archives') return json({ archived: [], itemLinks: {}, dueTimes: { [rec('Captain')]: '15:30' } });
        if (url.pathname === '/api/plan-access') return json({ role: 'owner', canManage: true, guests: [], members: plans[body.sessionId].Collaborators, shared: shared[body.sessionId] });
        if (url.pathname === '/api/task-collaborators') {
            if (request.method() === 'PUT') { byId(body.taskId).fields.Assignee = body.refs.map(ref => ref.slice(5)); calls.push({ assign: body }); return json({ refs: body.refs, assignee: byId(body.taskId).fields.Assignee, pending: [] }); }
            return json({ options: [{ key: `user:${ME}`, label: 'Me' }, { key: `user:${SAM}`, label: 'Sam' }], assignments: {} });
        }
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return json({});
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ({ A, ME, KAYAKS, dark }) => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        if (dark) document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/css/dark/index.css' }));
        document.getElementById('right-sidebar')?.remove();
        localStorage.setItem('jwt', 'fixture');
        const { getCurrentUser } = await import('/chat.js');
        const { state } = await import('/state.js');
        Object.assign(state.session, { id: A, isOwned: true, user: { id: ME, name: 'Me', isAuthenticated: true } });
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        state.planAccess = { planId: A, userId: ME, role: 'owner', guests: new Set(), shared: new Set() };
        state.eventDetails.combined.set('eventName', 'Beach day');
        const kayaks = { id: KAYAKS, fields: { Name: 'Kayaks' } };
        state.records.all = [kayaks, { id: 'manual-tent', fields: { Name: 'Big tent' } }];
        state.cart.lockedItems.set(KAYAKS, {});
        state.cart.items.set('manual-tent', {});
        const api = await import('/api.js');
        (await import('/utils/openConversations.js')).initOpenConversations({ fetchChatMessages: api.fetchChatMessages, triggerSave: () => {} });
        const panel = await import('/components/unifiedChatPanel.js');
        panel.setUCPGetCurrentUser(getCurrentUser);
        panel.openUCPWorkspaceTab();
    }, { A, ME, KAYAKS, dark });
    await page.locator(`#ucp-content [data-message-id="${rec('Boat')}"]`).first().waitFor();

    const board = page.locator('#plan-board');
    const column = id => board.locator(`.board-column[data-column="${id}"]`);
    const card = (plan, key) => column(plan).locator(`[data-card="${key}"]`).first();
    const row = (plan, key) => card(plan, key).locator('> .board-row');
    const t = id => `task:${rec(id)}`;
    const names = (plan, section) => column(plan).locator(`.board-section[data-section="${section}"] > ${section === 'tasks' ? '.board-group > ' : ''}.board-cards > .board-card > .board-row .board-name`).allTextContents();
    const group = (plan, priority) => column(plan).locator(`.board-group[data-priority="${priority}"]`);
    const choose = async (plan, key, part, word) => { await row(plan, key).locator(`[data-part="${part}"]`).click(); await page.locator('.plan-status-menu button', { hasText: word }).click(); };
    /** Where something is once it stays there: the plans are drawn again after each change is saved. */
    const boxOf = async target => {
        for (let last = null, i = 0; i < 60; i += 1) {
            const box = await target.boundingBox();
            if (box && JSON.stringify(box) === JSON.stringify(last)) return box;
            last = box;
            await page.waitForTimeout(60);
        }
        return assert.fail('it never stays in one place');
    };
    const status = board.locator('.board-bar [role="status"]');
    const undo = board.locator('.board-undo');
    const saved = async text => { await status.filter({ hasText: text }).waitFor(); await page.waitForFunction(() => !document.querySelector('.board-undo').disabled && !document.querySelector('.is-saving')); await page.waitForTimeout(150); };
    const undone = async () => { await undo.click(); await status.filter({ hasText: /^Undone/ }).waitFor(); };

    await page.locator('#ucp-fullscreen-btn').click();
    await board.waitFor();
    const size = await board.evaluate(e => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height, innerWidth, innerHeight]; });
    assert.deepEqual(size.slice(0, 4), [0, 0, size[4], size[5]], 'the board takes the whole screen');
    await card(A, t('Captain')).waitFor();
    assert.deepEqual(await names(A, 'tasks'), ['Book the captain', 'Buy ice', 'Pack snacks']);
    assert.deepEqual(await names(A, 'chats'), ['We need cups', 'What about lunch?', 'Can someone book the boats?']);

    if (options.isMobile) {
        // ----- A phone: one plan at a time, and Move to… instead of dragging across.
        assert.ok(await board.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'nothing is wider than the phone');
        await shot('start');
        // What it is, and how much it matters, is changed by its menus; the column's view is chosen per plan.
        await choose(A, t('Ice'), 'priority', 'High');
        await saved('“Buy ice” is now: High.');
        assert.equal(byId(rec('Ice')).fields.Priority, 'high');
        assert.deepEqual(await names(A, 'tasks'), ['Book the captain', 'Buy ice', 'Pack snacks']);
        await undone();
        await column(A).locator('.board-view').selectOption('tasks');
        assert.equal(await column(A).locator('[data-section="chats"]').count(), 0);
        await column(A).locator('.board-view').selectOption('all');
        await card(A, t('Ice')).locator('.board-move').click();
        await board.locator('.board-sheet #board-move-where').selectOption({ label: 'Kayaks' });
        assert.equal(await board.locator('.board-sheet-note').textContent(), 'Put with “Kayaks”.');
        await board.locator('.board-sheet .board-go').click();
        await saved('Put “Buy ice” with “Kayaks”.');
        assert.deepEqual(byId(rec('Ice')).fields.LinkedItem, [KAYAKS]);
        await undone();
        assert.deepEqual(byId(rec('Ice')).fields.LinkedItem, []);
        await card(A, rec('Lunch')).locator('.board-move').click();
        const sheet = board.locator('.board-sheet');
        await sheet.locator('#board-move-plan').selectOption({ label: 'Garden wedding' });
        await sheet.locator('#board-move-where option', { hasText: 'Send the invites' }).waitFor({ state: 'attached' });
        await sheet.locator('#board-move-where').selectOption({ label: 'Send the invites' });
        assert.equal(await sheet.locator('.board-sheet-note').textContent(), 'Move to Garden wedding, under “Send the invites”.');
        await shot('move');
        await sheet.locator('.board-go').click();
        await saved('Moved “What about lunch?” to Garden wedding');
        assert.ok(await column(B).isVisible() && !await column(A).isVisible(), 'the other plan is shown');
        assert.equal(byId(rec('Lunch')).fields.SessionID[0], B);
        assert.ok(byId(rec('Lunch')).fields.ParentMessageID);
        await shot('moved');
        await undone();
        assert.equal(byId(rec('Lunch')).fields.SessionID[0], A);
        await board.locator('.board-tabs button', { hasText: 'Beach day' }).click();
        // The handle drags with a finger, in the plan that is shown.
        await page.waitForFunction(() => !document.querySelector('#plan-board .is-saving'));
        await page.waitForTimeout(300); // the plans are read again after undoing
        await row(A, t('Pack')).locator('.board-grip').waitFor();
        const from = await boxOf(row(A, t('Pack')).locator('.board-grip')), to = await boxOf(row(A, t('Captain')));
        const touch = async (type, x, y) => page.evaluate(({ type, x, y }) => (type === 'pointerdown' ? document.elementFromPoint(x, y) : window).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 5, pointerType: 'touch', isPrimary: true, button: 0, clientX: x, clientY: y })), { type, x, y });
        await touch('pointerdown', from.x + 8, from.y + 12);
        await touch('pointermove', from.x + 8, from.y - 12);
        await touch('pointermove', to.x + 90, to.y + 3);
        await touch('pointerup', to.x + 90, to.y + 3);
        await saved('Changed “Pack snacks” to: High priority.');
        assert.deepEqual(await names(A, 'tasks'), ['Pack snacks', 'Book the captain', 'Buy ice']);
        await card(A, rec('Boat')).locator('> .board-row .board-open').click();
        await card(A, rec('Boat')).locator('.board-talk li').nth(1).waitFor();
        await shot('conversation');
    } else {
        // ----- Put another plan beside this one. It is there again next time.
        await board.locator('.board-add select').selectOption(B);
        await card(B, t('Invites')).waitFor();
        await shot('two-plans');
        const dragTo = async (from, x, y, { look } = {}) => {
            const box = await boxOf(from);
            assert.ok(box.y + box.height < 860 && y < 860, 'both are on the screen');
            await page.mouse.move(box.x + 120, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x + 130, box.y + box.height / 2 + 8, { steps: 3 });
            await page.mouse.move(x, y, { steps: 8 });
            const hint = await board.locator('.board-ghost-hint').textContent();
            if (look) await shot(look);
            await page.mouse.up();
            return hint;
        };
        const middle = async target => { const box = await boxOf(target); return [box.x + box.width / 2, box.y + box.height / 2]; };
        const topEdge = async target => { const box = await boxOf(target); return [box.x + box.width / 2, box.y + 2]; };

        // ----- Merging in the same plan: a chat under a chat.
        assert.equal(await dragTo(row(A, rec('Cups')), ...await middle(row(A, rec('Lunch')))), 'Put under “What about lunch?”');
        await saved('Put “We need cups” under');
        assert.equal(byId(rec('Cups')).fields.ParentMessageID, rec('Lunch'));
        await undone();
        assert.equal(byId(rec('Cups')).fields.ParentMessageID, undefined);

        // ----- One drag to another plan and under a task there. Sub-tasks go too, and people are asked about once.
        assert.equal(await dragTo(row(A, t('Captain')), ...await middle(row(B, t('Invites'))), { look: 'dragging' }), 'Move to Garden wedding, under “Send the invites”');
        const sheet = board.locator('.board-sheet');
        await sheet.waitFor();
        assert.match(await sheet.textContent(), /Sam isn’t on Garden wedding/);
        assert.ok(!/null|undefined/.test(await sheet.textContent()));
        await shot('ask-people');
        await sheet.locator('button', { hasText: 'Move without them' }).click();
        await saved('Moved “Book the captain” to Garden wedding, under “Send the invites”.');
        assert.deepEqual([byId(rec('Captain')).fields.ProjectId[0], byId(rec('Call')).fields.ProjectId[0]], [B, B]);
        assert.deepEqual([byId(rec('Captain')).fields.ParentTask, byId(rec('Call')).fields.ParentTask], [[rec('Invites')], [rec('Captain')]]);
        assert.deepEqual(byId(rec('Call')).fields.Assignee, []);
        await shot('merged-across');
        await undone();
        assert.deepEqual([byId(rec('Captain')).fields.ProjectId[0], byId(rec('Call')).fields.ProjectId[0]], [A, A]);
        assert.equal(byId(rec('Captain')).fields.ParentTask, undefined);
        assert.deepEqual(byId(rec('Call')).fields.Assignee, [SAM], 'the person has their task back');
        assert.deepEqual(await names(A, 'tasks'), ['Book the captain', 'Buy ice', 'Pack snacks']);

        // ----- Cancelling the question changes nothing.
        const before = calls.length;
        await dragTo(row(A, t('Pack')), ...await topEdge(row(B, t('Band'))));
        await sheet.locator('button', { hasText: 'Cancel' }).click();
        await status.filter({ hasText: 'Nothing was moved.' }).waitFor();
        assert.equal(calls.length, before);

        // ----- Between cards in another plan: it goes there, in that place.
        assert.equal(await dragTo(row(A, t('Ice')), ...await topEdge(row(B, t('Band')))), 'Move to Garden wedding');
        await saved('Moved “Buy ice” to Garden wedding.');
        assert.deepEqual(await names(B, 'tasks'), ['Send the invites', 'Buy ice', 'Hire the band']);
        await undone();
        assert.deepEqual(await names(A, 'tasks'), ['Book the captain', 'Buy ice', 'Pack snacks']);

        // ----- Order in the same plan, without a question.
        await dragTo(row(A, t('Pack')), ...await topEdge(row(A, t('Captain'))), { look: 'between' });
        await saved('Changed “Pack snacks” to: High priority.');
        assert.deepEqual(await names(A, 'tasks'), ['Pack snacks', 'Book the captain', 'Buy ice']);
        assert.equal(byId(rec('Pack')).fields.Priority, 'high');
        await undone();
        assert.equal(byId(rec('Pack')).fields.Priority, 'low');

        // ----- A group without tasks takes them too, also from another plan, and a chat becomes a task there.
        assert.equal(await dragTo(row(A, t('Captain')), ...await middle(group(A, 'medium')), { look: 'priority' }), 'Change to: Medium priority');
        await saved('Changed “Book the captain” to: Medium priority.');
        assert.equal(byId(rec('Captain')).fields.Priority, 'medium');
        await undone();
        assert.equal(byId(rec('Captain')).fields.Priority, 'High');
        assert.equal(await dragTo(row(A, rec('Lunch')), ...await middle(group(B, 'high'))), 'Move to Garden wedding and make it a task, high priority');
        await saved('Made “What about lunch?” a task in Garden wedding.');
        assert.deepEqual([tasks.at(-1).fields.Name, tasks.at(-1).fields.Priority, tasks.at(-1).fields.ProjectId[0]], ['What about lunch?', 'high', B]);
        await undone();

        // ----- Status and priority from the card, in any plan. Done goes under “finished”.
        await choose(B, t('Band'), 'status', 'Needs attention');
        await saved('“Hire the band” is now: Needs attention.');
        assert.equal(byId(rec('Band')).fields.Status, 'blocked');
        await choose(B, t('Band'), 'priority', 'Low');
        await saved('“Hire the band” is now: Low.');
        assert.equal(byId(rec('Band')).fields.Priority, 'low');
        await shot('menus');
        await undone(); await undone();
        assert.deepEqual([byId(rec('Band')).fields.Status, byId(rec('Band')).fields.Priority], ['pending', undefined]);

        // ----- Items: what belongs to one, dropping on one, and on one of another plan.
        const chip = (plan, name) => column(plan).locator('.board-item', { hasText: name });
        assert.deepEqual(await column(B).locator('.board-item-name').allTextContents(), ['The Merry Band', 'Wedding cake', 'No item']);
        assert.equal(await row(A, rec('Cups')).locator('.board-about').textContent(), '📎Kayaks');
        assert.equal(await chip(A, 'Kayaks').textContent(), 'Kayaks1');
        assert.equal(await dragTo(row(A, t('Ice')), ...await middle(chip(A, 'Big tent')), { look: 'item' }), 'Put with “Big tent”');
        await saved('Put “Buy ice” with “Big tent”.');
        assert.deepEqual(byId(rec('Ice')).fields.LinkedItem, ['manual-tent']);
        await chip(A, 'Big tent').click();
        assert.deepEqual([await names(A, 'tasks'), await names(A, 'chats')], [['Buy ice'], []]);
        await shot('one-item');
        await chip(A, 'Big tent').click();
        await undone();
        assert.deepEqual(byId(rec('Ice')).fields.LinkedItem, []);
        assert.equal(await dragTo(row(A, rec('Lunch')), ...await middle(chip(B, 'Wedding cake'))), 'Move to Garden wedding, about “Wedding cake”');
        await saved('Moved “What about lunch?” to Garden wedding, about “Wedding cake”.');
        assert.match(byId(rec('Lunch')).fields.Content, /^\[PLAN_COMMENT:item:manual-cake\]/);
        assert.match(await row(B, rec('Lunch')).locator('a.board-about').getAttribute('href'), /session=recPlanB\w+&openItem=manual-cake$/);
        await undone();
        assert.equal(await dragTo(row(A, rec('Cups')), ...await middle(chip(A, 'No item'))), 'Take off its item');
        await saved('Took “We need cups” off its item.');
        assert.equal(byId(rec('Cups')).fields['Item Link'], undefined);
        await undone();
        assert.deepEqual(byId(rec('Cups')).fields['Item Link'], [KAYAKS]);
        // Put away, they open again for something that is held over them.
        await column(A).locator('.board-items-toggle').click();
        assert.ok(!await chip(A, 'Kayaks').isVisible());
        const toggle = await middle(column(A).locator('.board-items-toggle')), ice = await boxOf(row(A, t('Ice')));
        await page.mouse.move(ice.x + 120, ice.y + 12); await page.mouse.down(); await page.mouse.move(...toggle, { steps: 6 });
        await chip(A, 'Kayaks').waitFor();
        await page.keyboard.press('Escape'); await page.mouse.up();
        await column(A).locator('.board-items-toggle').click();
        assert.match(await row(A, t('Captain')).textContent(), /Overdue Dec 1, 3:30 PM/);

        // ----- What each column shows is chosen by itself, and remembered.
        await column(B).locator('.board-view').selectOption('tasks');
        assert.equal(await column(B).locator('[data-section="chats"]').count(), 0);
        assert.equal(await column(A).locator('[data-section="chats"]').count(), 1);
        assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('wtfBoardViews'))), { [B]: 'tasks' });
        await column(B).locator('.board-view').selectOption('all');

        // ----- Guests can see the chat it goes under, so that is asked first.
        await dragTo(row(A, rec('Lunch')), ...await middle(row(B, rec('Flowers'))));
        await sheet.waitFor();
        assert.match(await sheet.textContent(), /Guests of Garden wedding can see “Which flowers\?”, so they will also see “What about lunch\?”/);
        await sheet.locator('.board-go').click();
        await saved('Moved “What about lunch?” to Garden wedding, under “Which flowers?”.');
        assert.equal(byId(rec('Lunch')).fields.ParentMessageID, rec('Flowers'));
        await undone();

        // ----- A task on a chat: the chat becomes a task that has it under it. Undo takes that away again.
        await dragTo(row(A, t('Ice')), ...await middle(row(A, rec('Boat'))));
        await saved('under “Can someone book the boats?”');
        const madeTask = tasks.at(-1);
        assert.equal(madeTask.fields.Name, 'Can someone book the boats?');
        assert.deepEqual(byId(rec('Ice')).fields.ParentTask, [madeTask.id]);
        assert.match(byId(rec('Boat')).fields.Content, /^\[CHAT_TASK:/);
        await undone();
        assert.ok(!byId(madeTask.id));
        assert.equal(byId(rec('Boat')).fields.Content, 'Can someone book the boats?');

        // ----- Several at once.
        for (const key of [rec('Lunch'), rec('Cups')]) { await row(A, key).hover(); await row(A, key).locator('.board-pick').check(); }
        assert.equal(await board.locator('.board-picked strong').textContent(), '2 selected');
        await dragTo(row(A, rec('Cups')), ...await middle(row(B, t('Band'))));
        await saved('Moved 2 chats to Garden wedding, under “Hire the band”.');
        assert.deepEqual(['Lunch', 'Cups'].map(id => byId(rec(id)).fields.SessionID[0]), [B, B]);
        assert.match(await row(B, t('Band')).textContent(), /2 replies/);
        // The conversation opens in place, a reply can be written, and one can be dragged out of it.
        await row(B, t('Band')).locator('.board-open').click();
        const talk = card(B, t('Band')).locator('.board-talk');
        await talk.locator('textarea').fill('Sounds good');
        await talk.locator('.board-send').click();
        await talk.locator('li', { hasText: 'Sounds good' }).waitFor();
        await shot('conversation');
        const grip = await talk.locator('li', { hasText: 'We need cups' }).locator('.board-grip').boundingBox();
        await page.mouse.move(grip.x + 8, grip.y + 10);
        await page.mouse.down();
        const heading = await column(A).locator('.board-section[data-section="chats"] h4').boundingBox();
        await page.mouse.move(heading.x + 60, heading.y + 8, { steps: 8 });
        assert.equal(await board.locator('.board-ghost-hint').textContent(), 'Move to Beach day');
        await page.mouse.up();
        await saved('Moved “We need cups” to Beach day.');
        assert.deepEqual([byId(rec('Cups')).fields.SessionID[0], byId(rec('Cups')).fields.ParentMessageID], [A, undefined]);

        // ----- Finishing in a plan that isn't open is saved there; it is hidden until asked for.
        await row(B, rec('Cake')).locator('.board-check').click();
        await saved('Finished “Cake tasting');
        assert.ok(details[B]._resolvedChatThreads[rec('Cake')]);
        assert.equal(await card(B, rec('Cake')).count(), 0);
        await column(B).locator('.board-done', { hasText: '1 finished' }).click();
        await card(B, rec('Cake')).waitFor();
        await column(B).locator('.board-view').selectOption('open');
        assert.equal(await card(B, rec('Cake')).count() + await column(B).locator('.board-done').count(), 0, 'Open has nothing finished');
        await column(B).locator('.board-view').selectOption('all');

        // ----- When it can't be saved it goes back, and says so.
        failMoves = true;
        await dragTo(row(A, t('Ice')), ...await topEdge(row(B, t('Band'))));
        await status.filter({ hasText: 'Nothing was changed. Task storage is unavailable.' }).waitFor();
        await card(A, t('Ice')).waitFor();
        failMoves = false;

        // ----- Escape puts down what is held, then closes. Search. The plan beside it is remembered.
        const held = await boxOf(row(A, t('Ice')));
        await page.mouse.move(held.x + 120, held.y + 12); await page.mouse.down(); await page.mouse.move(held.x + 400, held.y + 80, { steps: 4 });
        await page.keyboard.press('Escape');
        await page.mouse.up();
        assert.equal(await board.locator('.board-ghost').count(), 0);
        assert.ok(await board.isVisible());
        await board.locator('.board-search').fill('marina');
        assert.deepEqual(await names(A, 'tasks'), ['Book the captain']);
        await board.locator('.board-search').fill('');
        await board.locator('.board-close').click();
        await board.waitFor({ state: 'detached' });
        await page.locator('#ucp-fullscreen-btn').click();
        await card(B, t('Invites')).waitFor();

        // ----- The item of a card in this plan opens over the plan.
        await row(A, rec('Cups')).locator('.board-about').click();
        await board.waitFor({ state: 'detached' });

        // ----- Guests and live streams keep the full-screen chat.
        await page.evaluate(async () => { (await import('/state.js')).state.stream.isActive = true; });
        await page.locator('#ucp-fullscreen-btn').click();
        assert.ok(await page.locator('#unified-chat-panel.ucp-fullscreen').isVisible());
        assert.equal(await board.count(), 0);
        await page.locator('#ucp-fullscreen-btn').click();
        assert.equal(await page.locator('#unified-chat-panel.ucp-fullscreen').count(), 0);
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`ok ${name}`);
}

(async () => {
    const browser = await chromium.launch();
    try { // each has its own page and data, so they can run side by side
        await Promise.all([
            run(browser, { name: 'desktop', options: { viewport: { width: 1440, height: 900 } } }),
            run(browser, { name: 'dark', dark: true, options: { viewport: { width: 1440, height: 900 } } }),
            run(browser, { name: 'phone', options: { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true } })
        ]);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

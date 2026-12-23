// Run against Netlify dev (or any static server) on :8889. All reads and writes use fixture data.
// Two people with the same plan open: what one does shows for the other without reloading.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.LIVE_SHOTS;
const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');

async function run(browser, { name, options }) {
    const at = (min) => new Date(Date.UTC(2026, 11, 20, 10, min)).toISOString();
    const names = { recSam: 'Sam', recAlex: 'Alex' };
    const message = (id, who, text, min, extra = {}) => ({ id, createdTime: at(min), fields: { Content: text, SenderID: who, SenderName: names[who], Timestamp: at(min), SessionID: ['recPlanA'], ...extra } });
    const item = { 'Item Link': ['recItemA'] };
    const messages = [
        message('recChatBoat', 'recSam', 'Can someone book the boats?', 1, item),
        message('recReplyBoat', 'recAlex', 'I can do it', 2, { ParentMessageID: 'recChatBoat' }),
        ...Array.from({ length: 14 }, (_, i) => message(`recFill${i}`, 'recSam', `Earlier message ${i}`, 3 + i)),
        message('recChatMine', 'recAlex', 'What about lunch?', 30, item)
    ];
    const tasks = [{ id: 'recTaskBoat', createdTime: at(3), fields: { Name: 'Book the boats', Description: 'Two of them', Status: 'pending', ProjectId: ['recPlanA'], LinkedItem: ['recItemA'] } }];
    let made = 0, reads = 0;
    const people = [];
    const relayed = [];

    const join = async (id) => {
        const context = await browser.newContext(options);
        const page = await context.newPage();
        page.setDefaultTimeout(8000);
        const who = { id, page, errors: [], online: true };
        page.on('pageerror', error => who.errors.push(error.message));
        // Stands in for the realtime service: everyone else who is connected gets the event.
        await page.exposeFunction('relay', (event, data) => {
            relayed.push({ from: id, event });
            if (!who.online) return;
            return Promise.all(people.filter(p => p !== who && p.online).map(p => p.page.evaluate(([e, d]) => window.deliver(e, d), [event, data])));
        });
        await page.route('**/*', async route => {
            const request = route.request();
            const url = new URL(request.url());
            const isData = url.pathname.startsWith('/api/airtable-data/');
            if (url.hostname === 'localhost' && !isData) {
                if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
                if (url.pathname === '/api/task-archives') return route.fulfill({ json: { archived: [], itemLinks: {} } });
                if (url.pathname === '/api/plan-write') {
                    const { table, record, data, method } = request.postDataJSON();
                    const list = /task/i.test(table) ? tasks : /message/i.test(table) ? messages : null;
                    if (!list) return route.fulfill({ json: {} });
                    if (record && /delete/i.test(method || '')) { list.splice(list.findIndex(r => r.id === record), 1); return route.fulfill({ json: { deleted: true, id: record } }); }
                    if (record) { const found = list.find(r => r.id === record); Object.assign(found.fields, data.fields); return route.fulfill({ json: found }); }
                    const created = (data.records || [data]).map(r => ({ id: `recMade${++made}`, createdTime: new Date().toISOString(), fields: { ...r.fields } }));
                    list.push(...created);
                    return route.fulfill({ json: { records: created, ...created[0] } });
                }
                if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
                return route.continue();
            }
            if (isData) {
                const one = [...messages, ...tasks].find(m => url.pathname.endsWith(`/${m.id}`));
                if (one) return route.fulfill({ json: one });
                if (/Messages/.test(url.pathname)) reads++;
                return route.fulfill({ json: { records: /Messages/.test(url.pathname) ? messages : /Tasks/.test(url.pathname) ? tasks : [] } });
            }
            return route.abort();
        });
        await page.goto('http://localhost:8889/');
        await page.evaluate(async ([id, name]) => {
            document.getElementById('loading-message').hidden = true;
            document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
            document.getElementById('right-sidebar')?.remove();
            localStorage.setItem('jwt', 'fixture');
            const live = [];
            window.deliver = (event, data) => live.filter(c => c.subscribed).forEach(c => c.fire(event, data));
            window.reconnect = () => live.forEach(c => { c.subscribed = true; c.fire('pusher:subscription_succeeded', c.members); });
            window.Pusher = class {
                connection = { bind() {}, state: 'connected' };
                subscribe(channelName) {
                    const bound = {};
                    const channel = { name: channelName, subscribed: false, members: { count: 1, me: { id }, each() {}, members: {} },
                        bind(e, fn) { (bound[e] ||= []).push(fn); return channel; }, unbind_all() {},
                        fire(e, d) { (bound[e] || []).forEach(fn => fn(d)); },
                        trigger(e, d) { window.relay(e, JSON.parse(JSON.stringify(d))); return true; } };
                    live.push(channel);
                    setTimeout(() => { channel.subscribed = true; channel.fire('pusher:subscription_succeeded', channel.members); }, 20);
                    return channel;
                }
                disconnect() {}
            };
            const chat = await import('/chat.js');
            const { state, invalidateRecordsIndex } = await import('/state.js');
            const api = await import('/api.js');
            Object.assign(state.session, { id: 'recPlanA', isOwned: true, user: { id, name, isAuthenticated: true }, userProfiles: new Map([['recSam', 'Sam'], ['recAlex', 'Alex']]), reactions: new Map() });
            state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
            state.eventDetails.combined.set('_commentTaskLinks', { recChatBoat: 'recTaskBoat' });
            state.cart.lockedItems = new Map([['recItemA', { quantity: 1 }]]);
            state.records.all = [{ id: 'recItemA', fields: { Name: 'Sunset kayak tour', Description: 'Paddle.', Price: 40, 'Item Type': 'Bookable Item' } }];
            invalidateRecordsIndex();
            (await import('/components/collab/collabControl.js')).initCollabControl();
            const panel = await import('/components/unifiedChatPanel.js');
            panel.setUCPGetCurrentUser(chat.getCurrentUser);
            (await import('/components/collab/liveUpdates.js')).initLiveUpdates({ fetchMessages: api.fetchChatMessages, fetchTasks: api.fetchTasks, getUserId: () => chat.getCurrentUser()?.id });
            await panel.openUCPWorkspaceTab('all');
            const view = document.getElementById('ucp-view-select');
            view.value = 'all';
            view.dispatchEvent(new Event('change', { bubbles: true }));
            await chat.initializeSessionChat();
        }, [id, names[id]]);
        await page.locator('#ucp-content .ucp-msg[data-message-id="recChatBoat"]').waitFor();
        await page.waitForTimeout(150);
        people.push(who);
        return who;
    };
    const [sam, alex] = [await join('recSam'), await join('recAlex')];
    const chat = (who, id) => who.page.locator(`#ucp-content :is(.ucp-msg, .ucp-reply)[data-message-id="${id}"]`);
    const until = (who, fn, arg) => who.page.waitForFunction(fn, arg);
    const shot = async (who, label) => { if (SHOTS) { await who.page.waitForTimeout(350); await who.page.screenshot({ path: `${SHOTS}/r4-${name}-${label}.png` }); } };
    const react = async (who, id, emoji) => {
        await who.page.evaluate(async (id) => (await import('/components/collab/collabControl.js')).openCollabReactions('message', id), id);
        await who.page.locator(`.reactions-sheet-quick [data-emoji="${emoji}"]`).click();
        await until(who, (e) => document.querySelector(`.reactions-sheet-quick [data-emoji="${e}"]`)?.getAttribute('aria-pressed') === 'true', emoji);
        await who.page.keyboard.press('Escape');
    };
    const write = async (who, text) => { await who.page.locator('#ucp-message-input').fill(text); await who.page.locator('#ucp-message-input').press('Enter'); };
    const replyToTask = async (who, text) => {
        await chat(who, 'recChatBoat').locator(':scope > .task-line .task-line-name').click();
        const box = who.page.locator('#task-modal-overlay .task-discussion textarea:enabled');
        await box.fill(text);
        await who.page.locator('#task-modal-overlay .task-discussion [type="submit"]').click();
        await who.page.locator('.task-discussion-message', { hasText: text }).waitFor();
        await who.page.locator('#task-modal-close').click();
        await who.page.locator('#task-modal-overlay').waitFor({ state: 'detached' });
    };
    await sam.page.waitForTimeout(1500); // first reads settle
    let before = reads;

    // ----- A reaction to a reply shows without a read, and leaves Alex where they were.
    await alex.page.evaluate(() => document.querySelector('#ucp-content [data-message-id="recFill2"]').scrollIntoView({ block: 'start' }));
    const place = () => alex.page.evaluate(() => Math.round(document.querySelector('#ucp-content [data-message-id="recFill3"]').getBoundingClientRect().top));
    let was = await place();
    await react(sam, 'recReplyBoat', '🔥');
    await until(alex, () => /🔥\s*1/.test(document.querySelector('.ucp-reply[data-message-id="recReplyBoat"] > .ucp-reactions')?.innerText));
    assert.equal(reads, before, 'no reading of every message');
    // And in an open sheet about it.
    await alex.page.evaluate(async () => (await import('/components/collab/collabControl.js')).openCollabReactions('message', 'recReplyBoat'));
    await react(sam, 'recReplyBoat', '👍');
    await until(alex, () => /2 reactions from 1 person/.test(document.querySelector('.reactions-sheet')?.innerText));
    await shot(alex, 'sheet');
    await alex.page.keyboard.press('Escape');

    // ----- A reply above what Alex is reading: it appears, and the page doesn't jump.
    was = await place();
    await replyToTask(sam, 'Thanks Alex!');
    await until(alex, () => /Thanks Alex!/.test(document.querySelector('.ucp-msg[data-message-id="recChatBoat"]').innerText));
    assert.ok(Math.abs(await place() - was) <= 2, 'what Alex is reading stays put');
    assert.equal(await alex.page.locator('.ucp-reply', { hasText: 'Thanks Alex!' }).count(), 1);

    // ----- While Alex edits, new things wait; what they wrote is kept.
    await alex.page.evaluate(() => {
        const el = document.querySelector('.ucp-msg[data-message-id="recChatMine"]');
        el.scrollIntoView();
        el.querySelector('.ucp-more-btn')?.click();
    });
    const edit = alex.page.locator('.ucp-msg[data-message-id="recChatMine"]').getByText(/Edit/).first();
    await edit.click();
    const box = alex.page.locator('.ucp-edit-input');
    await box.fill('What about lunch at noon?');
    await write(sam, 'A brand new chat');
    await react(sam, 'recChatMine', '❤️');
    await alex.page.waitForTimeout(1200);
    assert.equal(await box.inputValue(), 'What about lunch at noon?');
    assert.ok(await box.evaluate(e => e === document.activeElement), 'and they are still in the box');
    await shot(alex, 'editing');
    await box.press('Enter');
    await until(alex, () => /A brand new chat/.test(document.querySelector('#ucp-content').innerText));
    assert.match(await chat(alex, 'recChatMine').innerText(), /lunch at noon\?[\s\S]*❤️/);
    // The edit reaches Sam.
    await until(sam, () => /lunch at noon\?/.test(document.querySelector('#ucp-content [data-message-id="recChatMine"]').innerText));
    assert.equal(await sam.page.locator('#ucp-content .ucp-msg', { hasText: 'A brand new chat' }).count(), 1);

    // ----- A task: its status, and its window, follow; what Alex has typed there stays.
    await chat(alex, 'recChatBoat').locator(':scope > .task-line .task-line-name').click();
    const win = alex.page.locator('#task-modal-overlay');
    await win.locator('.task-discussion-message[data-message-id="recReplyBoat"]').waitFor();
    await win.locator('#task-description').fill('Three of them');
    await win.locator('.task-discussion textarea').fill('Half a reply');
    await chat(sam, 'recChatBoat').locator(':scope > .task-line .task-status').click();
    await sam.page.locator('.plan-status-option', { hasText: 'In Progress' }).click();
    await until(alex, () => /In Progress/.test(document.querySelector('.ucp-msg[data-message-id="recChatBoat"] > .task-line').innerText));
    assert.equal(await win.locator('#task-status').inputValue(), 'in_progress', 'saving the window won’t put the status back');
    assert.equal(await win.locator('#task-description').inputValue(), 'Three of them');
    await react(sam, 'recChatBoat', '🚀');
    await until(alex, () => /🚀 1/.test(document.querySelector('#task-modal-overlay .task-discussion-message[data-message-id="recChatBoat"]').innerText));
    assert.equal(await win.locator('.task-discussion textarea').inputValue(), 'Half a reply');
    await shot(alex, 'task-window');
    await win.locator('#task-form [type="submit"]').click();
    await win.waitFor({ state: 'detached' });
    assert.equal(tasks[0].fields.Status, 'in_progress');
    assert.equal(tasks[0].fields.Description, 'Three of them');

    // ----- A reaction on the plan's item, in the detail view.
    await alex.page.evaluate(async () => { const { state } = await import('/state.js'); await (await import('/components/modal.js')).showDetailModal(state.records.all[0]); });
    await sam.page.evaluate(async () => {
        const { broadcastReactionUpdate } = await import('/components/presentation/reactions.js');
        broadcastReactionUpdate('recItemA', new Map([['recSam', new Set(['🎉'])]]), 'recSam');
    });
    await until(alex, async () => (await import('/state.js')).state.session.reactions.get('recItemA')?.get('recSam')?.has('🎉'));
    await until(alex, () => /1 reaction/i.test(document.querySelector('#modal-collab-container')?.innerText));
    await alex.page.evaluate(() => document.getElementById('modal-close-btn').click());

    // ----- With the panel closed: one unread for one reply.
    await alex.page.evaluate(async () => (await import('/components/unifiedChatPanel.js')).hideUnifiedChatPanel());
    await replyToTask(sam, 'See you there');
    await until(alex, async () => (await import('/components/chatUnread.js')).getChatUnreadCount() === 1);
    await alex.page.evaluate(async () => (await import('/components/unifiedChatPanel.js')).openUCPWorkspaceTab('all'));
    await until(alex, () => /See you there/.test(document.querySelector('.ucp-msg[data-message-id="recChatBoat"]')?.innerText));

    // ----- Alex loses their connection, and gets what they missed when it is back.
    alex.online = false;
    await write(sam, 'You missed this');
    await sam.page.locator('#ucp-content .ucp-msg', { hasText: 'You missed this' }).waitFor();
    assert.equal(await alex.page.locator('.ucp-msg', { hasText: 'You missed this' }).count(), 0);
    alex.online = true;
    await alex.page.evaluate(() => { const real = Date.now; Date.now = () => real() + 60000; window.reconnect(); });
    await alex.page.locator('#ucp-content .ucp-msg', { hasText: 'You missed this' }).waitFor();

    // ----- Sam turns a chat into a task: it leaves Alex's open chats.
    await alex.page.locator('#ucp-view-select').selectOption('open');
    await chat(alex, 'recFill5').waitFor();
    const made5 = { id: 'recTaskFive', createdTime: at(40), fields: { Name: 'Five', Status: 'pending', ProjectId: ['recPlanA'] } };
    for (const who of [sam, alex]) await who.page.evaluate(async (task) => {
        const { state } = await import('/state.js');
        const links = state.eventDetails.combined.get('_commentTaskLinks');
        state.eventDetails.combined.set('_commentTaskLinks', { ...links, recFill5: task.id }); // travels with the plan's own save
    }, made5);
    tasks.push(made5);
    await sam.page.evaluate((task) => window.dispatchEvent(new CustomEvent('plan-live-change', { detail: { type: 'task', task } })), made5);
    await chat(alex, 'recFill5').waitFor({ state: 'detached' });
    await alex.page.locator('#ucp-view-select').selectOption('all');
    assert.equal(await chat(alex, 'recFill5').getByText('Earlier message 5').isVisible(), false);

    // ----- View-only: still follows along.
    await alex.page.evaluate(async () => { const { state } = await import('/state.js'); state.session.isArchived = true; document.body.classList.add('plan-view-readonly'); });
    const sentByAlex = relayed.filter(r => r.from === 'recAlex').length;
    await react(sam, 'recFill13', '🤩');
    await until(alex, () => /🤩\s*1/.test(document.querySelector('#ucp-content [data-message-id="recFill13"] > .ucp-reactions')?.innerText));
    assert.equal(relayed.filter(r => r.from === 'recAlex').length, sentByAlex, 'and sends nothing');

    assert.deepEqual([...sam.errors, ...alex.errors], []);
    await Promise.all(people.map(p => p.page.context().close()));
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
    console.log('Passed live update checks between two people (desktop and mobile).');
})();

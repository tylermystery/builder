// Run against Netlify dev (or any static server) on :8889. All reads and writes use fixture data.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.REACTIONS_SHOTS;

async function run(browser, { name, options }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const shot = async (label) => { if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${SHOTS}/${name}-${label}.png` }); } };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const at = (min) => new Date(Date.UTC(2026, 11, 20, 10, min)).toISOString();
    const message = (id, who, text, min, reactions, extra = {}) => ({ id, createdTime: at(min), fields: { Content: text, SenderID: who, SenderName: { u2: 'Sam', u3: 'Alex' }[who], Timestamp: at(min), SessionID: 'recPlanA', Reactions: JSON.stringify(reactions), ...extra } });
    const messages = [
        message('recMsgA', 'u2', 'Can someone book the boats?', 1, { '🔥': ['u2', 'u3'], '👍': ['u2'] }, { 'Item Link': ['recItemA'] }),
        message('recReply', 'u3', 'I can do it', 2, { '❤️': ['u2'] }, { ParentMessageID: 'recMsgA' }),
        message('recMsgB', 'u3', 'Quiet message', 3, {})
    ];
    let failWrites = false;
    const writes = [];
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const isData = url.pathname.startsWith('/api/airtable-data/');
        if (url.hostname === 'localhost' && !isData) {
            if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
            if (url.pathname === '/api/task-archives') return route.fulfill({ json: { archived: [], itemLinks: {} } });
            if (url.pathname === '/api/plan-write') {
                const body = request.postDataJSON();
                if (failWrites) return route.fulfill({ status: 500, json: { error: 'no' } });
                writes.push(body);
                const found = messages.find(m => m.id === body.record);
                if (found) Object.assign(found.fields, body.data.fields);
                return route.fulfill({ json: found || {} });
            }
            if (url.pathname.startsWith('/api/public-catalog/reactions')) {
                writes.push(request.postDataJSON());
                return route.fulfill({ json: { reacted: true, publicItemId: 7 } });
            }
            if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
            return route.continue();
        }
        if (isData) {
            const one = messages.find(m => url.pathname.endsWith(`/${m.id}`));
            if (one) return route.fulfill({ json: one });
            return route.fulfill({ json: { records: url.pathname.includes('/Messages') ? messages : [] } });
        }
        return route.abort();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async () => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        localStorage.setItem('jwt', 'fixture');
        const { state } = await import('/state.js');
        const { getCurrentUser } = await import('/chat.js');
        const collab = await import('/components/collab/collabControl.js');
        await import('/components/collab/communityComments.js');
        Object.assign(state.session, { id: 'recPlanA', isOwned: true, user: { id: 'me', name: 'Me', isAuthenticated: true } });
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        window.fixtureUser = getCurrentUser()?.id;
        state.session.userProfiles = new Map([['u2', 'Sam'], ['u3', 'Alex']]);
        state.session.reactions = new Map([['recItemA', new Map([['u2', new Set(['🔥', '❤️'])], ['u3', new Set(['🔥'])]])]]);
        state.cart.lockedItems = new Map([['recItemA', { quantity: 1 }], ['recItemB', { quantity: 1 }]]);
        state.records.all = [
            { id: 'recItemA', fields: { Name: 'Sunset kayak tour with a very long descriptive name', Description: 'Paddle.', Price: 40, 'Item Type': 'Bookable Item' } },
            { id: 'recItemB', fields: { Name: 'Picnic', Description: 'Lunch.', Price: 0 } }
        ];
        const { invalidateRecordsIndex } = await import('/state.js');
        invalidateRecordsIndex();
        const { getCommunityRowForRecord, renderItemVariations, renderPublicReactions } = await import('/components/publicCatalog.js');
        const row = { id: 7, reactions: { '🔥': { count: 1, users: ['u2'] }, '🚀': { count: 1, users: ['stranger'] } }, comments: [{ id: 21, body: 'Loved this last year', userId: 'u9', authorName: 'Pat', createdAt: '2026-12-20T09:00:00Z', reactions: { '👏': { count: 2, users: ['u2', 'u3'] } } }, { id: 22, body: 'Same', userId: 'u8', authorName: 'Lee', parentCommentId: 21, createdAt: '2026-12-20T09:05:00Z', reactions: {} }], variations: [{ id: 5, name: 'Evening', status: 'approved', reactions: { '👍': { count: 1, users: ['u3'] } }, comments: [] }] };
        renderPublicReactions(document.createElement('section'), state.records.all[0]); // creates the cached community row
        window.fixtureRow = getCommunityRowForRecord(state.records.all[0]);
        if (window.fixtureRow) Object.assign(window.fixtureRow, row);
        const tile = (id, title) => `<div class="compact-card" data-record-id="${id}" style="width:170px;background:#3a3150"><div class="compact-card-body"><div class="compact-card-title-row"><h4 class="compact-card-name">${title}</h4>${collab.collabSupHTML('item', id, title)}</div></div></div>`;
        const host = document.createElement('div');
        host.id = 'fixture';
        host.style.cssText = 'position:relative;z-index:1;padding:90px 16px 16px;display:grid;gap:12px;background:#fff';
        host.innerHTML = tile('recItemA', state.records.all[0].fields.Name) + tile('recItemB', 'Picnic')
            + `<div class="event-card-content" style="width:260px"><h3>Sunset kayak tour with a long name${collab.collabSupHTML('item', 'recItemA', 'Kayak')}</h3></div><section id="fixture-versions"></section>`;
        document.getElementById('right-sidebar')?.remove(); // the mobile plan drawer covers the fixture
        document.body.prepend(host);
        host.addEventListener('click', () => { window.cardOpened = (window.cardOpened || 0) + 1; });
        renderItemVariations(document.getElementById('fixture-versions'), state.records.all[0], { expanded: true });
        collab.initCollabControl();
    });
    await page.waitForTimeout(500);
    const sup = (id, scope = '#fixture') => page.locator(`${scope} .collab-sup[data-collab-id="${id}"]`).first();
    const parts = async (locator) => ({
        react: (await locator.locator('.collab-sup-react .collab-sup-count').textContent()),
        chat: (await locator.locator('.collab-sup-chat .collab-sup-count').textContent()),
        reactEmpty: await locator.locator('.collab-sup-react').evaluate(e => e.classList.contains('is-empty')),
        chatEmpty: await locator.locator('.collab-sup-chat').evaluate(e => e.classList.contains('is-empty'))
    });
    const sheet = page.locator('.reactions-sheet');
    await shot('tiles');

    // Counts: u2's 🔥 in the plan and the community counts once.
    const hasCommunity = await page.evaluate(() => !!window.fixtureRow);
    assert.ok(hasCommunity, 'community fixture attached');
    assert.equal((await parts(sup('recItemA'))).react, '4');
    const quiet = await parts(sup('recItemB'));
    assert.ok(quiet.reactEmpty && quiet.chatEmpty && !quiet.react && !quiet.chat, 'nothing yet is gray, with no numbers');
    // A long name shortens; both markers stay inside the tile.
    const fit = await sup('recItemA').evaluate(e => { const r = e.getBoundingClientRect(), c = e.closest('.compact-card').getBoundingClientRect(); return r.right <= c.right + 1 && r.width > 0; });
    assert.ok(fit, 'summary fits on a narrow tile');

    // The sheet, from the keyboard and by pointer, never opening the card underneath.
    await sup('recItemA').locator('.collab-sup-react').click();
    await sheet.waitFor();
    assert.match(await sheet.innerText(), /4 reactions from 3 people/);
    assert.match(await sheet.innerText(), /A collaborator/);
    assert.equal(await page.evaluate(() => window.cardOpened || 0), 0);
    assert.equal(await page.evaluate(() => ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)), false, 'no keyboard');
    await shot('sheet-item');
    await sheet.locator('[data-filter="🚀"]').click();
    assert.equal(await sheet.locator('.reactions-sheet-people li').count(), 1);
    await sheet.locator('[data-filter=""]').click();
    // Beyond the eight, to the plan.
    assert.equal(await sheet.locator('.reactions-sheet-quick .collab-react-btn').count(), 8);
    await sheet.locator('.reactions-sheet-more').click();
    assert.equal(await sheet.locator('.reactions-sheet-all .collab-react-btn').count(), 194);
    await shot('sheet-all');
    await sheet.locator('.reactions-sheet-all [data-emoji="🦄"]').click();
    await page.waitForFunction(() => /5 reactions/.test(document.querySelector('.reactions-sheet').innerText));
    assert.equal((await parts(sup('recItemA'))).react, '5', 'tile updates while the sheet is open');
    await sheet.locator('.reactions-sheet-all [data-emoji="🦄"]').click();
    await page.waitForFunction(() => /4 reactions/.test(document.querySelector('.reactions-sheet').innerText));
    // To the community.
    await sheet.locator('[data-scope="community"]').click();
    await sheet.locator('.reactions-sheet-quick [data-emoji="🤔"]').click();
    await page.waitForFunction(() => /5 reactions/.test(document.querySelector('.reactions-sheet').innerText));
    assert.ok(writes.some(w => w.emoji === '🤔'));
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    await sup('recItemB').locator('.collab-sup-react').focus();
    await page.keyboard.press('Enter');
    await sheet.waitFor();
    assert.match(await sheet.innerText(), /No reactions yet/);
    await sheet.locator('.reactions-sheet-close').click();
    await sheet.waitFor({ state: 'detached' });
    assert.ok(await page.evaluate(() => document.activeElement.classList.contains('collab-sup-react')), 'focus returns');

    // A version of the item: its row of quick reactions follows the sheet.
    const version = page.locator('#fixture-versions .collab-sup[data-collab-kind="variant"]');
    assert.equal((await parts(version)).react, '1');
    await version.locator('.collab-sup-react').click();
    await sheet.locator('.reactions-sheet-quick [data-emoji="🔥"]').click();
    await page.waitForFunction(() => /2 reactions/.test(document.querySelector('.reactions-sheet').innerText));
    assert.equal(await page.locator('#fixture-versions .variation-card').nth(1).locator('.pr-count').count(), 2);
    await page.mouse.click(5, 5); // the backdrop
    await sheet.waitFor({ state: 'detached' });

    // The detail view shows the same summary after the name, and the sheet opens above it.
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        const { showDetailModal } = await import('/components/modal.js');
        await showDetailModal(state.records.all[0]);
    });
    const detail = sup('recItemA', '#detail-modal-overlay');
    assert.equal((await parts(detail)).react, '5');
    await shot('detail');
    await detail.locator('.collab-sup-react').click();
    await sheet.waitFor();
    await sheet.locator('.reactions-sheet-close').click(); // receives the click, so nothing covers it
    await sheet.waitFor({ state: 'detached' });
    assert.ok(await page.locator('#detail-modal-overlay').evaluate(e => e.classList.contains('active')), 'detail view stays open');
    await page.locator('#modal-close-btn').click();

    // Gray 💬 still opens the conversation, without the keyboard on touch screens.
    await sup('recItemB').locator('.collab-sup-chat').click();
    await page.waitForFunction(() => document.body.classList.contains('ucp-panel-open'));
    await page.waitForTimeout(400);
    const typing = await page.evaluate(() => document.activeElement?.id === 'ucp-message-input');
    assert.equal(typing, !options.hasTouch);
    await page.evaluate(async () => (await import('/components/unifiedChatPanel.js')).setUCPItemScope('recItemA'));

    // Chats and replies.
    const chat = page.locator('#ucp-content .collab-sup[data-collab-id="recMsgA"]');
    await chat.waitFor();
    assert.deepEqual(await parts(chat), { react: '3', chat: '1', reactEmpty: false, chatEmpty: false });
    const reply = page.locator('#ucp-content .collab-sup[data-collab-id="recReply"]');
    assert.equal((await parts(reply)).react, '1');
    await shot('panel');
    await chat.locator('.collab-sup-react').click();
    await sheet.waitFor();
    assert.match(await sheet.innerText(), /Can someone book the boats\?/);
    await sheet.locator('.reactions-sheet-quick [data-emoji="🚀"]').click();
    await page.waitForFunction(() => /4 reactions/.test(document.querySelector('.reactions-sheet').innerText));
    assert.match(await sheet.locator('.reactions-sheet-people li').first().innerText(), /You/);
    await shot('sheet-chat');
    failWrites = true;
    await sheet.locator('.reactions-sheet-quick [data-emoji="👎"]').click();
    await page.waitForFunction(() => /couldn’t be saved/.test(document.querySelector('.reactions-sheet').innerText));
    failWrites = false;
    await sheet.locator('.reactions-sheet-conversation').click();
    await sheet.waitFor({ state: 'detached' });
    await reply.locator('.collab-sup-chat').click();
    assert.ok(await page.locator('#ucp-reply-indicator').isVisible(), '💬 on a reply starts a reply in its thread');
    // Community comments.
    const comment = page.locator('#ucp-content .collab-sup[data-collab-id="recItemA::21"]');
    assert.deepEqual(await parts(comment), { react: '2', chat: '1', reactEmpty: false, chatEmpty: false });
    await comment.locator('.collab-sup-react').click();
    await sheet.waitFor();
    assert.match(await sheet.innerText(), /Loved this last year/);
    await sheet.locator('.reactions-sheet-close').click();
    await sheet.waitFor({ state: 'detached' });
    await comment.locator('.collab-sup-chat').click();
    assert.equal(await page.locator('.ucp-community-composer input').count(), 1, '💬 on a comment starts a reply');
    // The quick row's + goes to every emoji.
    await page.locator('#ucp-content .ucp-msg[data-message-id="recMsgA"] > .ucp-actions .ucp-react-btn').evaluate(b => b.click());
    await page.locator('.ucp-emoji-picker.open .ucp-emoji-more').click();
    await sheet.locator('.reactions-sheet-all').waitFor();
    await sheet.locator('.reactions-sheet-close').click();
    await sheet.waitFor({ state: 'detached' });

    // View-only plan: readable, not reactable.
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        state.session.isArchived = true;
        window.viewOnly = (await import('/utils/planAccess.js')).isPlanReadOnly();
        (await import('/components/collab/collabControl.js')).openCollabReactions('message', 'recMsgA');
    });
    await sheet.waitFor();
    assert.ok(await page.evaluate(() => window.viewOnly), 'fixture plan is view-only');
    assert.equal(await sheet.locator('.reactions-sheet-quick').isVisible(), false);
    assert.match(await sheet.innerText(), /not add to them/);
    await sheet.locator('.reactions-sheet-close').click();
    await sheet.waitFor({ state: 'detached' });

    // Signed out: community reactions are held on the device.
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        state.session.isArchived = false;
        state.session.user = { id: null, isAuthenticated: false };
        (await import('/components/collab/collabControl.js')).openCollabReactions('variant', 'recItemA::5');
    });
    await sheet.locator('.reactions-sheet-quick [data-emoji="🤩"]').click();
    await page.waitForFunction(() => /Saved on this device/.test(document.querySelector('.reactions-sheet').innerText));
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
    console.log('Passed summary, reactions sheet, full emoji set, versions, chats and conversation checks (desktop and mobile).');
})();

// Run against any static server on :8889. All reads and writes use fixture data; no invitation is sent.
// What a plan's hosts work with: what's next, inviting several people, sending an invitation again, and
// the words for how far along something is.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { open } = require('./helpers/event-page.cjs');

async function host(browser, options) {
    const invites = [];
    const invitees = [{ id: 1, email: 'cy@example.com', status: 'invited', role: 'viewer' }, { id: 2, email: 'di@example.com', status: 'expired', role: 'editor' }];
    const { page, shot, done } = await open(browser, {
        who: 'host', options, rsvps: true, answers: [{ userId: 'recBo', name: 'Bo', response: 'maybe', partySize: 1 }], people: [['recMe', 'Me'], ['recBo', 'Bo']], invitees,
        before: async page => {
            const chat = { id: 'recChat', createdTime: '2026-12-01T10:00:00Z', fields: { Content: 'Who brings speakers?', SenderID: 'recBo', SessionID: ['recPlanA'], Timestamp: '2026-12-01T10:00:00Z' } };
            await page.route(url => url.pathname.startsWith('/api/airtable-data/') && url.search.includes('Timestamp'), route => route.fulfill({ json: { records: [chat] } }));
            await page.route('**/api/send-invite', route => {
            const body = route.request().postDataJSON();
            invites.push([body.email, body.role]);
            return body.email.startsWith('bad') ? route.fulfill({ status: 500, json: { error: 'Mailbox refused.' } }) : route.fulfill({ json: { success: true, rosterUpdated: true } });
            });
        }
    });
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        const task = { id: 'recTask', fields: { Name: 'Book the <b>band</b>', Status: 'blocked' } };
        state.tasks.byProject.set('recPlanA', [task]);
        state.tasks.all.set('recTask', task);
        const { fetchChatMessages } = await import('/api.js');
        await fetchChatMessages('recPlanA');
    });
    const phone = !!options.isMobile;

    // The date and description say how far along they are.
    const date = page.locator('#summary-event-date .task-status-btn');
    assert.equal(await date.getAttribute('aria-label'), 'Event date: To do. Change status');
    assert.match(await date.innerText(), /To do/);
    if (phone) for (const selector of ['#summary-event-date .task-status-btn', '#people-fold', '#collaborators-add-share-btn', '#presentation-add-btn', '#whats-next-btn', '#plan-open-convo-badge']) {
        const { height } = await page.locator(selector).boundingBox();
        assert.ok(height >= 43, `${selector} is ${height}px high`);
    }

    // What's next: the most pressing first, and each opens where it is finished.
    const next = page.locator('#whats-next-btn');
    const list = page.locator('#whats-next-list');
    await next.click();
    const rows = async () => (await list.locator('li').allInnerTexts()).map(text => text.replace(/\s+/g, ' '));
    await list.getByText('Book the <b>band</b>').waitFor();
    await list.getByRole('button', { name: /^Show all/ }).click();
    assert.deepEqual(await rows(), ['Book the <b>band</b> Needs attention', 'Confirm the event date', 'Write a description', 'Who brings speakers? Chat', 'Giant games Confirmed', 'Rose garden Confirmed', 'Security team Confirmed', '3 people haven’t answered RSVP']);
    await shot('next');
    await list.getByText('Write a description').click();
    await page.locator('#summary-event-notes .event-editor').waitFor();
    await page.locator('#summary-event-notes .event-editor').getByRole('button', { name: 'Cancel' }).click();
    await list.getByText('Confirm the event date').click();
    const popup = page.locator('#task-detail-modal-overlay');
    assert.deepEqual(await popup.locator('.option-label').allInnerTexts(), ['To do', 'In progress', 'Done', 'Needs attention']);
    await popup.getByRole('button', { name: /Done/ }).first().click();
    await page.locator('#task-detail-done-btn').click();
    await popup.waitFor({ state: 'detached' });
    await list.getByText('Confirm the event date').waitFor({ state: 'detached' });
    assert.equal(await date.getAttribute('aria-label'), 'Event date: Done. Change status');
    await page.locator('.plan-celebration').waitFor({ state: 'detached' });
    await list.getByText('3 people haven’t answered').click();
    assert.equal(await page.locator('#people-list').isVisible(), true, 'the list unfolds');
    assert.ok(await page.evaluate(() => document.activeElement.matches('.rsvp-person')));

    // An older "no action" reads as done.
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        state.eventDetails.combined.set('_taskStatuses', { 'rsvp:recBo': 'no-action' });
        window.dispatchEvent(new CustomEvent('rsvp-status-changed', { detail: {} }));
    });
    assert.match((await page.locator('.person-row', { hasText: 'Bo' }).innerText()).replace(/\s+/g, ' '), /Maybe Done/);

    // Sending an invitation again keeps what they were invited as.
    const row = page.locator('.person-row', { hasText: 'di@example.com' });
    assert.match(await row.innerText(), /Invite expired/);
    await row.getByRole('button', { name: 'Resend the invitation to di@example.com' }).click();
    await page.locator('#toast-notification.show').getByText('Invitation sent again to di@example.com.').waitFor();
    assert.deepEqual(invites.splice(0), [['di@example.com', 'Editor']]);

    // Several at once. What doesn't go out stays in the box.
    await page.locator('#collaborators-add-share-btn').click();
    const box = page.locator('#invite-email-input');
    const send = page.locator('#invite-send-btn');
    const said = page.locator('#invite-modal-overlay #invite-status');
    await box.fill('ana@example'); await send.click();
    await said.getByText('Please check: ana@example').waitFor();
    assert.equal(invites.length, 0);
    await box.fill('Ana Lee <ana@example.com>, eve@example.com\nbad@example.com; ANA@example.com');
    await page.getByRole('radio', { name: /Editor/ }).check();
    await shot('invite');
    await send.click();
    await said.getByText('2 sent, 1 not sent: Mailbox refused.').waitFor();
    assert.deepEqual(invites.splice(0).map(([email, role]) => [email.toLowerCase(), role]), [['ana@example.com', 'Editor'], ['eve@example.com', 'Editor'], ['bad@example.com', 'Editor']]);
    assert.equal(await box.inputValue(), 'bad@example.com');
    await box.fill('one@example.com'); await send.click();
    await said.getByText('Invitation sent to one@example.com').waitFor();
    await page.locator('#invite-manage-team-btn').click();
    await page.locator('#collaborators-modal').getByRole('button', { name: 'Resend the invitation to cy@example.com' }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off the side');
    await done();
}

/** A guest's page has none of it. */
async function guest(browser, options) {
    const { page, done } = await open(browser, { who: 'guest', options, rsvps: true, answers: [{ userId: 'recBo', name: 'Bo', response: 'yes', partySize: 1 }] });
    await page.locator('#presentation-rsvp-list').getByText('Going (1)').waitFor();
    for (const selector of ['#people-list', '#people-fold', '#whats-next-btn', '#collaborators-add-share-btn', '.task-status-word', '.event-people-head .people-summary']) assert.equal(await page.locator(`${selector}:visible`).count(), 0, selector);
    await page.locator('[data-plan-rsvp="yes"]').click();
    await page.locator('.plan-celebration-stop').click();
    assert.equal(await page.locator('[data-plan-rsvp="yes"]').isVisible(), true, 'their answer keeps its buttons');
    assert.equal(await page.locator('.own-answer').count(), 0);
    await done();
}

(async () => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const computer = { viewport: { width: 1280, height: 900 } };
    const phone = { viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true };
    const results = await Promise.allSettled([host(browser, computer), host(browser, phone), guest(browser, computer), guest(browser, phone)]);
    await browser.close();
    const failed = results.filter(r => r.status === 'rejected');
    if (failed.length) { console.error(failed.map(r => r.reason.stack).join('\n\n')); process.exit(1); }
})();

// Run against any static server on :8889. All reads and writes use fixture data.
// RSVPs in the plan status: everyone invited counts, a host marks them like tasks, answering offers a
// game, and guests see only their own. Also the games and animations settings in the plan's ☰ menu.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { open } = require('./helpers/event-page.cjs');

const status = page => page.locator('.plan-completion-status').innerText();
const settled = page => page.locator('#plan-completion-summary progress').evaluate(bar => [bar.value, bar.max]);
const isSettled = (page, ...values) => page.waitForFunction(([value, max]) => { const bar = document.querySelector('#plan-completion-summary progress'); return bar.value === value && bar.max === max; }, values)
    .catch(async () => assert.deepEqual(await settled(page), values));

async function host(browser, options) {
    const answers = [{ userId: 'recAna', name: 'Ana <b>', response: 'yes', partySize: 3 }, { userId: 'recBo', name: 'Bo', response: 'no', partySize: 1 }];
    const { page, saves, shot, done } = await open(browser, { who: 'host', options, rsvps: true, answers, people: [['recMe', 'Me'], ['recCy', 'Cy'], ['recAna', 'Ana']],
        invitees: [{ id: 7, email: 'di@example.com', status: 'pending', role: 'viewer' }] });
    // The status waits for chats and tasks; say they are here.
    await page.evaluate(async () => {
        window.dispatchEvent(new CustomEvent('plan-messages-loaded', { detail: { sessionId: 'recPlanA', records: [] } }));
        (await import('/components/presentation/completionStatus.js')).updateCompletionStatus();
    });
    const row = name => page.locator('.person-row', { hasText: name });
    const person = name => row(name).locator('.rsvp-person');
    // Everyone once, folded into one line on phones.
    const fold = page.locator('#people-fold');
    const line = page.locator('.event-people-head .people-summary:visible');
    await page.waitForFunction(() => document.querySelector('.people-summary').textContent === '3 going · 1 can’t go · 3 waiting');
    assert.equal(await line.innerText(), '3 going · 1 can’t go · 3 waiting');
    assert.equal(await fold.isVisible(), !!options.isMobile);
    assert.equal(await page.locator('#people-list').isVisible(), !options.isMobile);
    if (options.isMobile) {
        const top = await page.locator('.itinerary-header').evaluate(node => node.getBoundingClientRect().height);
        assert.ok(top < 720, `the header fits a phone's screen: ${top}px`);
        await fold.click();
        assert.equal(await fold.getAttribute('aria-expanded'), 'true');
    }
    const said = async name => (await row(name).innerText()).replace(/\s+/g, ' ');
    assert.match(await said('Ana'), /Ana ✓ Going \+2$/);
    assert.match(await said('Bo'), /Bo ✕ Can’t go$/);
    assert.match(await said('di@example.com'), /di@example.com Invited ○ No answer yet Resend$/);
    assert.equal(await page.locator('.person-row').count(), 6, 'each person once');
    assert.equal(await page.locator('#presentation-rsvp-list').innerText(), '');
    assert.equal(await page.locator('.people-group:visible').count(), 0);
    assert.equal(await page.locator('.rsvp-person').count(), 5, 'Ana, Bo, Cy, me and the invited one; not whoever made the plan');
    // Three items, the date and the description are open; two of five RSVPs are good to go.
    await isSettled(page, 2, 10);
    assert.match(await status(page), /8 to do · 20% done/);
    await page.locator('#people-list').scrollIntoViewIfNeeded();
    await shot('rsvps');

    // Marked like a task: open again, then good to go, which is celebrated with games.
    const choose = async (name, label) => { await person(name).click(); await page.locator('.task-status-picker').getByRole('button', { name: label }).click(); };
    await person('Bo').click();
    assert.deepEqual(await page.locator('.task-status-picker .option-label').allInnerTexts(), ['In progress', 'Done', 'Needs attention']);
    assert.ok(await page.locator('.task-status-picker').evaluate(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }));
    await shot('picker');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.elementId), 'recBo');
    await choose('Bo', 'Needs attention');
    await isSettled(page, 1, 10);
    assert.match(await person('Bo').getAttribute('aria-label'), /Needs attention/);
    await choose('Bo', 'Done');
    await isSettled(page, 2, 10);
    const party = page.locator('.plan-celebration');
    await party.getByText('RSVP is done!').waitFor();
    await party.locator('.plan-celebration-catch button').nth(3).waitFor();
    assert.match(await party.locator('.plan-celebration-counts').innerText(), /2 completed · 8 open/);
    await page.locator('.plan-celebration-stop').click();
    await choose('di@example.com', 'Done');
    await isSettled(page, 3, 10);
    await page.locator('.plan-celebration-stop').click();
    assert.deepEqual(await page.evaluate(() => window.appState.eventDetails.combined.get('_taskStatuses')), { 'rsvp:invite-7': 'gtg' }, 'an answer that is good to go needs no note');

    // Answering counts at once, and taking it back opens it again.
    await page.locator('[data-plan-rsvp="maybe"]').click();
    await isSettled(page, 4, 10);
    await party.getByText('4 completed · 6 open').waitFor();
    await page.locator('.plan-celebration-stop').click();
    // Their own answer is one line now, with the buttons behind "Change".
    assert.equal(await page.locator('.own-answer span').innerText(), 'You said maybe');
    assert.equal(await page.locator('[data-plan-rsvp="maybe"]').isVisible(), false);
    assert.equal(await person('You').locator('.rsvp-person-icon').innerText(), '?', 'a maybe has its own mark');
    await page.getByRole('button', { name: 'Change your answer' }).click();
    assert.equal(await page.evaluate(() => document.activeElement.dataset.planRsvp), 'maybe');
    await page.locator('[data-plan-rsvp="maybe"]').click();
    await isSettled(page, 3, 10);
    await page.locator('.plan-celebration-stop').click();

    // A game finished on the plan is one more thing done, out of one more.
    await page.evaluate(async () => (await import('/utils/planGames.js')).countGame('recPlanA'));
    await isSettled(page, 4, 11);
    assert.match(await status(page), /7 to do · 36% done/);
    await page.getByText('Includes 1 from games and challenges').waitFor();
    await page.locator('#plan-completion-summary').scrollIntoViewIfNeeded();
    await shot('with-games');

    // Settings in the plan's own menu.
    // (Scrolling closes that menu, so get to its button first.)
    await page.locator('#presentation-plan-menu-btn').scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.locator('#presentation-plan-menu-btn').click();
    const menu = page.locator('#presentation-plan-menu');
    assert.match((await menu.innerText()).trim(), /^share/i, 'sharing comes first');
    await menu.getByText('More', { exact: true }).click();
    assert.ok(await menu.getByText('Hire a Host or Help').isVisible(), 'the people who edit a plan can hire for it');
    await page.route('**/providers?*', route => route.fulfill({ status: 204 })); // stays on this page
    const [hiring] = await Promise.all([page.waitForRequest('**/providers?*'), menu.getByText('Hire a Host or Help').click()]);
    assert.match(hiring.url(), /\?plan=recPlanA$/);
    await page.waitForTimeout(200);
    if (!await menu.isVisible()) await page.locator('#presentation-plan-menu-btn').click();
    if (!await menu.locator('.plan-menu-more').evaluate(more => more.open)) await menu.getByText('More', { exact: true }).click();
    assert.equal(await menu.locator('[data-celebration-key="seconds"]').isVisible(), false);
    await menu.getByText('Games & animations').click();
    await menu.locator('[data-celebration-key="seconds"]').selectOption('180');
    await menu.getByText('Count each person’s RSVP').click();
    await isSettled(page, 1, 6);
    assert.equal(await page.locator('button.rsvp-person').count(), 0, 'answers, with no status to change');
    assert.match(await said('Ana'), /Going \+2/);
    await menu.getByText('Count each person’s RSVP').click();
    await isSettled(page, 4, 11);
    assert.equal(await page.locator('.rsvp-person').count(), 5);
    await menu.getByText('Celebration animations').click();
    assert.ok(await menu.isVisible(), 'it stays open');
    await shot('menu');
    await page.locator('#presentation-plan-menu-btn').click();
    await menu.waitFor({ state: 'hidden' });
    await page.locator('#presentation-plan-menu-btn').click();
    assert.equal(await menu.locator('[data-celebration-key="seconds"]').inputValue(), '180', 'shown as chosen when opened again');
    assert.equal(await menu.locator('[data-celebration-key="animations"]').isChecked(), false);
    await page.evaluate(async () => { window.triggerSave ||= (await import('/events.js')).triggerSave; window.triggerSave(); });
    const saved = () => saves.map(save => JSON.parse(save.data?.fields?.['Items with Variations'] || '{}').eventDetails).find(details => details?._celebration?.seconds === 180);
    for (let i = 0; i < 40 && !saved(); i++) await page.waitForTimeout(200);
    assert.deepEqual(saved()._celebration, { seconds: 180, animations: false });
    assert.deepEqual(saved()._taskStatuses, { 'rsvp:invite-7': 'gtg' });
    await page.locator('#presentation-plan-menu-btn').click();

    // The same controls under the plans list, which the main ☰ opens.
    await page.evaluate(async () => (await import('/components/wtfPlansPanel.js')).showWtfPlansPanel({ skipPushState: true }));
    const panel = page.locator('.wtf-plans-celebration');
    await panel.locator('summary').click();
    assert.match(await panel.innerText(), /For everyone on Garden party/);
    assert.equal(await panel.locator('[data-celebration-key="seconds"]').inputValue(), '180');
    await shot('plans-panel');
    await done();
}

async function guest(browser, options) {
    const answers = [{ userId: 'recAna', name: 'Ana', response: 'yes', partySize: 1 }];
    const { page, shot, done } = await open(browser, { who: 'guest', options, rsvps: true, answers });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('plan-messages-loaded', { detail: { sessionId: 'recPlanA', records: [] } })));
    await isSettled(page, 0, 4); // three items and their own RSVP
    assert.equal(await page.locator('.rsvp-person').count(), 0, 'names, nothing to change');
    await page.locator('[data-plan-rsvp="yes"]').click();
    await isSettled(page, 1, 4);
    await page.locator('.plan-celebration-catch button').nth(3).waitFor();
    await shot('answered');
    assert.equal(await page.locator('[data-celebration-settings]:not([hidden])').count(), 0);
    await done();
}

(async () => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const computer = { viewport: { width: 1280, height: 900 } };
    const phone = { viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true };
    const results = await Promise.allSettled([host(browser, computer), host(browser, phone), guest(browser, computer), guest(browser, phone)]);
    await browser.close();
    const failed = results.filter(r => r.status === 'rejected');
    if (failed.length) { console.error(failed.map(r => r.reason.stack).join('\n\n')); process.exit(1); }
})();

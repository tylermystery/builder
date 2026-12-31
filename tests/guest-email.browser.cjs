// Run against any static server on :8889. All reads and writes use fixture data.
// Coming from an email: the answer pressed there is sent as the page opens, without signing in, and can be
// changed on the page. Guests don't see what a free event costs, unless its host shows it.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { open } = require('./helpers/event-page.cjs');

const LINK = 'link-for-ann';
const party = page => page.locator('.plan-celebration');
const buttons = page => page.locator('#presentation-rsvp-buttons');
const total = page => page.locator('#presentation-header-total');

/** The server, as someone who isn't signed in sees it with the link from their email. */
async function withLink(page, { failing = 0 } = {}) {
    const sent = [];
    let mine = null;
    await page.route('**/api/plan-rsvp**', route => {
        const request = route.request();
        const body = request.method() === 'POST' ? request.postDataJSON() : null;
        const known = (body ? body.link : request.headers()['x-rsvp-link']) === LINK;
        if (body) {
            sent.push(body);
            if (!known) return route.fulfill({ status: 401, json: { error: 'Sign in to RSVP.' } });
            if (failing-- > 0) return route.fulfill({ status: 503, json: { error: 'RSVPs are temporarily unavailable.' } });
            if (body.reminders === false) return route.fulfill({ json: { reminders: false } });
            mine = body.response && { response: body.response, partySize: body.partySize || 1 };
        }
        const counts = { yes: 4, maybe: 0, no: 0 };
        if (mine) counts[mine.response] += mine.partySize;
        return route.fulfill({ json: { open: true, canManage: false, counts, mine: known ? mine : null, responses: [] } });
    });
    return sent;
}
async function arrive(browser, options, query, more) {
    let sent;
    const opened = await open(browser, { who: 'visitor', options, address: `?session=recPlanA&view=present&rsvp_link=${LINK}${query}`, before: async page => { sent = await withLink(page, more); } });
    return { ...opened, sent };
}

async function pressesYes(browser, options) {
    const { page, sent, shot, done } = await arrive(browser, options, '&rsvp=yes');
    await party(page).getByText('You’re in!').waitFor();
    await party(page).getByText('5 going').waitFor();
    assert.doesNotMatch(page.url(), /rsvp/, 'the link isn’t left in the address people share');
    assert.deepEqual(sent, [{ sessionId: 'recPlanA', link: LINK, response: 'yes' }]);
    await page.locator('.plan-celebration-stop').click();
    assert.match(await buttons(page).innerText(), /Going/);
    assert.doesNotMatch(await buttons(page).innerText(), /Not sent/);
    await page.locator('.all-set').waitFor();
    assert.equal(await total(page).innerText(), '', 'the cost is the hosts’');
    await shot('from-email');
    // Changed here, still without signing in.
    await page.locator('#plan-rsvp-party').fill('3');
    await page.locator('#plan-rsvp-party').blur();
    await page.getByText('Going (7)').waitFor();
    await buttons(page).getByRole('button', { name: 'No', exact: true }).click();
    await party(page).getByText('Thanks for letting them know').waitFor();
    assert.equal(await page.getByRole('dialog', { name: /Confirm your email/ }).count(), 0);
    assert.deepEqual(sent.slice(1).map(({ response, partySize }) => [response, partySize]), [['yes', 3], ['no', 3]]);
    await done();
}

async function doesntGetThrough(browser, options) {
    const { page, sent, done } = await arrive(browser, options, '&rsvp=maybe', { failing: 1 });
    await page.getByText('Your answer wasn’t saved. RSVPs are temporarily unavailable.').waitFor();
    assert.equal(await party(page).count(), 0);
    await buttons(page).getByRole('button', { name: 'Maybe', exact: true }).click();
    await party(page).getByText('Hope you can make it!').waitFor();
    assert.equal(sent.length, 2);
    await done();
}

async function stopsReminders(browser, options) {
    const { page, sent, done } = await arrive(browser, options, '&reminders=off');
    await page.getByText('You won’t get more reminders for this event.').waitFor();
    assert.deepEqual(sent, [{ sessionId: 'recPlanA', link: LINK, reminders: false }]);
    assert.doesNotMatch(await buttons(page).innerText(), /Going/);
    await done();
}

/** On a published event the answer is kept apart from the accounts' until they make one. */
async function published(browser, options) {
    const { page, done } = await arrive(browser, options, '');
    await page.evaluate(async () => {
        const { state, invalidateRecordsIndex } = await import('/state.js');
        state.records.all = [...state.records.all, { id: 'recEvent1', fields: { Name: 'Garden party', 'Item Type': 'Event', RSVPs: ['recAna'] } }];
        invalidateRecordsIndex();
        history.replaceState(null, '', '?eventId=recEvent1');
        await (await import('/components/presentation/rsvpSection.js')).renderRsvpSection();
    });
    await buttons(page).getByRole('button', { name: 'Yes', exact: true }).click();
    await party(page).getByText('2 going').waitFor();
    assert.match(await buttons(page).innerText(), /Going ✅/);
    await page.locator('.plan-celebration-stop').click();
    await buttons(page).getByRole('button', { name: 'Going' }).click();
    await page.getByText('RSVP removed.').waitFor();
    assert.doesNotMatch(await buttons(page).innerText(), /Going ✅/);
    await done();
}

/** Who sees the cost: hosts, guests once the host shows it, and a signed-out visitor to a plan without RSVPs, who may be paying. */
async function cost(browser, options) {
    const seen = async (who, guestPage, rsvps) => {
        const { page, done } = await open(browser, { who, options, guestPage, rsvps });
        await page.waitForFunction(() => import('/utils/planRsvps.js').then(({ rsvpsOpen }) => rsvpsOpen() !== null));
        await page.waitForTimeout(200);
        const text = await total(page).innerText();
        await done();
        return text;
    };
    const results = await Promise.all([seen('host', null, true), seen('visitor', null, true), seen('guest', null, false), seen('visitor', null, false), seen('visitor', { join: 'rsvp', items: {}, showTotal: true }, true)]);
    assert.deepEqual(results, ['$2000.00', '', '', '$2000.00', '$2000.00']);
}

async function host(browser, options) {
    const { page, saves, shot, done } = await open(browser, { who: 'host', options, rsvps: true });
    await page.locator('#presentation-guest-page').getByRole('button', { name: 'Event & tickets' }).click();
    const dialog = page.locator('dialog.guest-dialog');
    const reminders = dialog.getByRole('switch', { name: 'Email reminders' });
    const show = dialog.getByRole('checkbox', { name: 'Show the event’s total cost to guests' });
    assert.ok(await reminders.isChecked(), 'on unless turned off');
    assert.equal(await show.isChecked(), false);
    await shot('switches');
    await reminders.uncheck();
    await show.check();
    const page_ = () => page.evaluate(() => { const { reminders, showTotal } = window.appState.session.guestPage; return { reminders, showTotal }; });
    assert.deepEqual(await page_(), { reminders: false, showTotal: true });
    await reminders.check();
    await show.uncheck();
    assert.deepEqual(await page_(), { reminders: undefined, showTotal: undefined });
    await dialog.getByRole('radio', { name: /Paid ticket/ }).check();
    assert.equal(await show.isVisible(), false, 'never with tickets');
    for (let i = 0; i < 40 && !saves.length; i++) await page.waitForTimeout(100);
    assert.ok(saves.length, 'saved with the plan');
    await done();
}

(async () => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const computer = { viewport: { width: 1280, height: 900 } };
    const phone = { viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true };
    const results = await Promise.allSettled([pressesYes(browser, phone), pressesYes(browser, computer), doesntGetThrough(browser, phone), stopsReminders(browser, phone), published(browser, computer), cost(browser, computer), host(browser, phone), host(browser, computer)]);
    await browser.close();
    const failed = results.filter(r => r.status === 'rejected');
    if (failed.length) { console.error(failed.map(r => r.reason.stack).join('\n\n')); process.exit(1); }
})();

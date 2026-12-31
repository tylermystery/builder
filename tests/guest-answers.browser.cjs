// Run against any static server on :8889. All reads and writes use fixture data, and Stripe is a stand-in.
// A guest's answer: before signing in it says it isn't sent, the code sends it, a failure is tried again,
// and it is celebrated only then. Buying a ticket is an answer too, celebrated after the confirmation.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { open } = require('./helpers/event-page.cjs');

const party = page => page.locator('.plan-celebration');

async function answers(browser, options) {
    const list = [];
    const { page, shot, done } = await open(browser, { who: 'visitor', options, rsvps: true, answers: list });
    const sent = [];
    let failing = 1;
    let codes = 0;
    await page.route('**/api/auth-start', route => route.fulfill({ json: { channelId: 'c1', pollKey: 'p1', sender: 'hi@example.test' } }));
    await page.route('**/api/auth-email', route => {
        const body = route.request().postDataJSON();
        if (body.action !== 'code') return route.fulfill({ json: { status: 'waiting' } });
        codes++;
        if (body.code !== '123456') return route.fulfill({ status: 400, json: { status: 'wrong', error: 'That code isn’t right.' } });
        return route.fulfill({ json: { status: 'ok', token: 'fixture', user: { id: 'recMe', name: 'Me', email: 'me@example.test' }, ownerData: {} } });
    });
    await page.route('**/api/plan-rsvp', route => {
        if (route.request().method() !== 'POST') return route.fallback();
        if (failing-- > 0) return route.fulfill({ status: 503, json: { error: 'RSVPs are temporarily unavailable.' } });
        const { response, partySize } = route.request().postDataJSON();
        sent.push(response);
        const mine = { userId: 'recMe', name: 'Me', response, partySize };
        list.splice(0, list.length, mine);
        return route.fulfill({ json: { open: true, canManage: false, counts: { yes: partySize, maybe: 0, no: 0 }, mine, responses: list } });
    });
    const popup = page.getByRole('dialog', { name: 'Confirm your email to send your RSVP' });
    const buttons = page.locator('#presentation-rsvp-buttons');
    await page.locator('[data-plan-rsvp="yes"]').click();
    await popup.waitFor();
    await page.waitForTimeout(700);
    assert.equal(await party(page).count(), 0, 'nothing covers the form, and nothing is celebrated yet');
    await shot('answer-email');
    await popup.getByRole('button', { name: 'Not now' }).click();
    assert.match(await buttons.innerText(), /Not sent yet\.\s*Finish your RSVP/);
    assert.doesNotMatch(await buttons.innerText(), /Going/);
    await shot('answer-waiting');
    await buttons.getByRole('button', { name: 'Finish your RSVP' }).click();
    await popup.getByRole('button', { name: 'Continue' }).click();
    await popup.getByText('Enter an email to continue.').waitFor();
    await popup.getByLabel('Email').fill('me@example.test');
    await popup.getByRole('button', { name: 'Continue' }).click();
    await popup.getByLabel('6-digit code').fill('111111');
    await popup.getByText('That code isn’t right.').waitFor();
    await shot('answer-code');
    // Closed and opened again, it still waits for the code.
    await page.keyboard.press('Escape');
    await buttons.getByRole('button', { name: 'Finish your RSVP' }).click();
    await popup.getByLabel('6-digit code').fill('123456');
    await popup.waitFor({ state: 'detached' });
    assert.equal(codes, 2);
    // It didn't get through: kept, said, and not celebrated.
    await buttons.getByRole('button', { name: 'Try again' }).waitFor();
    assert.deepEqual(sent, []);
    assert.equal(await party(page).count(), 0);
    await buttons.getByRole('button', { name: 'Try again' }).click();
    await party(page).getByText('RSVP recorded!').waitFor();
    await page.locator('.plan-celebration-catch button').nth(3).waitFor();
    assert.deepEqual(sent, ['yes']);
    assert.match(await buttons.innerText(), /Going/);
    assert.doesNotMatch(await buttons.innerText(), /Not sent/);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('tempRsvps'))), {});
    await done();
}

async function buys(browser, who, options) {
    const guestPage = { join: 'ticket', showItemPrices: false, items: {}, tickets: { general: { price: 50, onSale: true } } };
    const list = [];
    let made = null;
    const tickets = body => {
        const info = { onSale: true, closed: false, left: null, types: [{ id: 'general', name: '', note: '', price: 50, left: null }], price: 50, card: { source: 'site', publishableKey: null, test: false }, terms: '', direct: [], storeId: 'recShop', mine: made?.status === 'paid' ? [made] : [] };
        if (!body) return [200, info];
        if (body.action === 'start') { made = { id: 'order-1', key: 'k', quantity: 1, unitCents: 5000, feeCents: 0, totalCents: body.totalCents, method: 'card', methodName: 'Card', test: false, status: 'held' }; return [200, { order: made, clientSecret: 's' }]; }
        made = { ...made, status: 'paid' };
        if (who === 'guest') list.push({ userId: 'recMe', name: 'Me', response: 'yes', partySize: 1, ticket: true });
        return [200, { order: made }];
    };
    const { page, shot, done } = await open(browser, { who, options, guestPage, rsvps: true, answers: list, tickets });
    const rsvp = page.locator('#presentation-rsvp-buttons');
    await rsvp.getByText('Not getting a ticket?').waitFor();
    if (who === 'visitor') { // said no first, without sending it; the ticket replaces that
        await rsvp.getByRole('button', { name: 'No', exact: true }).click();
        await page.getByRole('button', { name: 'Not now' }).click();
        await rsvp.getByText('Not sent yet.').waitFor();
    }
    await page.locator('#presentation-guest-page').getByRole('button', { name: 'Get tickets' }).click();
    const checkout = page.getByRole('dialog', { name: 'Get tickets' });
    await checkout.getByLabel('Name').fill('Ann');
    await checkout.getByLabel('Email').fill('ann@example.test');
    await checkout.getByRole('button', { name: /^Pay \$/ }).click();
    await page.getByRole('heading', { name: 'You’re going!' }).waitFor();
    await page.waitForTimeout(600);
    assert.equal(await party(page).count(), 0, 'the confirmation can be read first');
    await page.getByRole('button', { name: 'Done' }).click();
    await party(page).getByText('You’re going!').waitFor();
    await page.locator('.plan-celebration-catch button').nth(3).waitFor();
    await shot('ticket-party');
    await page.locator('.plan-celebration-stop').click();
    await rsvp.getByText('You’re going ✅').waitFor();
    assert.doesNotMatch(await rsvp.innerText(), /Not getting a ticket|Maybe|Not sent/);
    assert.equal(await rsvp.getByRole('button', { name: 'Can’t make it?' }).count(), who === 'guest' ? 1 : 0, 'only someone signed in can say so');
    await shot('ticket-going');
    await done();
}

async function host(browser, options) {
    const answers = [{ userId: 'ticket-1', name: 'Di Lee', email: 'DI@example.com', response: 'yes', partySize: 2, ticket: true }, { userId: 'ticket-2', name: 'Someone', email: 'else@example.com', response: 'yes', partySize: 1, ticket: true }];
    const { page, done } = await open(browser, { who: 'host', options, rsvps: true, answers, invitees: [{ id: 7, email: 'di@example.com', status: 'pending', role: 'viewer' }, { id: 8, email: 'eve@example.com', status: 'pending', role: 'viewer' }] });
    await page.locator('.rsvp-person', { hasText: 'eve@example.com' }).waitFor();
    const text = (await page.locator('#presentation-rsvp-list').innerText()).replace(/\s+/g, ' ');
    assert.match(text, /Going \(3\).*Waiting for/);
    assert.match(text.split('Waiting for')[0], /di@example\.com \(\+1\)/, 'the ticket is matched to the invitation');
    assert.doesNotMatch(text, /Di Lee/);
    await done();
}

/** A plan that is a published event keeps its answers on the event. */
async function published(browser, options) {
    const { page, done } = await open(browser, { who: 'visitor', options });
    await page.evaluate(async () => {
        const { state, invalidateRecordsIndex } = await import('/state.js');
        state.records.all = [...state.records.all, { id: 'recEvent1', fields: { Name: 'Garden party', 'Item Type': 'Event', RSVPs: ['recAna'] } }];
        invalidateRecordsIndex();
        history.replaceState(null, '', '?eventId=recEvent1');
        await (await import('/components/presentation/rsvpSection.js')).renderRsvpSection();
    });
    const buttons = page.locator('#presentation-rsvp-buttons');
    const popup = page.getByRole('dialog', { name: 'Confirm your email to send your RSVP' });
    for (const label of ['Maybe', 'No']) {
        await buttons.getByRole('button', { name: label, exact: true }).click();
        await popup.getByText('Garden party').waitFor();
        await popup.getByRole('button', { name: 'Not now' }).click();
        assert.match(await buttons.innerText(), /Not sent yet/);
        assert.doesNotMatch(await buttons.innerText(), /❓|❌/);
    }
    assert.equal(await party(page).count(), 0);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('tempRsvps')).recEvent1.rsvpType), 'no');
    await done();
}

(async () => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const computer = { viewport: { width: 1280, height: 900 } };
    const phone = { viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true };
    const results = await Promise.allSettled([answers(browser, computer), answers(browser, phone), buys(browser, 'visitor', phone), buys(browser, 'guest', computer), host(browser, computer), published(browser, phone)]);
    await browser.close();
    const failed = results.filter(r => r.status === 'rejected');
    if (failed.length) { console.error(failed.map(r => r.reason.stack).join('\n\n')); process.exit(1); }
})();

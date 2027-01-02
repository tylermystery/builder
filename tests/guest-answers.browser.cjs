// Run against any static server on :8889. All reads and writes use fixture data, and Stripe is a stand-in.
// A guest's answer: before signing in it says it isn't sent, the code sends it, a failure is tried again,
// and it is celebrated only then. Buying a ticket is an answer too, celebrated after the confirmation.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { open } = require('./helpers/event-page.cjs');

const party = page => page.locator('.plan-celebration');
const card = page => page.locator('#presentation-rsvp-section .all-set');
/** A guest hears about the event, never how far along the plan is. */
async function aboutThem(page, title, going) {
    await party(page).getByText(title, { exact: true }).waitFor();
    if (going) await party(page).getByText(going, { exact: true }).waitFor();
    assert.equal(await party(page).locator('.plan-celebration-ring').isVisible(), false);
    assert.doesNotMatch(await party(page).innerText(), /%|completed|open|Everything is done/);
}
const place = page => page.evaluate(() => { window.appState.records.all.find(({ id }) => id === 'recB').fields['Location Details'] = '1 Main St\nSan Diego, CA\n\nHours: 9 to 5'; });

async function answers(browser, options) {
    const list = [];
    const { page, shot, done } = await open(browser, { who: 'visitor', options, rsvps: true, answers: list });
    await place(page);
    const sent = [];
    // Emojis on a computer, numbers on a phone.
    const emojis = options.isMobile ? null : ['🚀', '🔥', '🎉', '🍕', ...'🌊🎲🏆💯🧊🦋🏀🔮🎸⚽🌻🎈🎁🎯🌮🍩'].map((emoji, at) => ({ emoji, name: ['Rocket', 'Fire', 'Party', 'Pizza'][at] || `Number ${at}` }));
    let failing = 1;
    let codes = 0;
    await page.route('**/api/auth-start', route => route.fulfill({ json: { channelId: 'c1', pollKey: 'p1', sender: 'hi@example.test', ...(emojis && { kind: 'emoji', emojis }) } }));
    await page.route('**/api/auth-email', route => {
        const body = route.request().postDataJSON();
        if (body.action !== 'code') return route.fulfill({ json: { status: 'waiting' } });
        codes++;
        if (body.code !== (emojis ? '🚀🔥🎉' : '123456')) return route.fulfill({ status: 400, json: { status: 'wrong', error: 'That code isn’t right.' } });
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
    assert.equal(await card(page).count(), 0, 'not going until it is sent');
    await shot('answer-waiting');
    await buttons.getByRole('button', { name: 'Finish your RSVP' }).click();
    await popup.getByRole('button', { name: 'Continue' }).click();
    await popup.getByText('Enter an email to continue.').waitFor();
    await popup.getByLabel('Email').fill('me@example.test');
    await popup.getByRole('button', { name: 'Continue' }).click();
    const enter = async right => {
        if (!emojis) { await popup.getByLabel('6-digit code').fill(right ? '123456' : '111111'); return; }
        for (const name of ['Rocket', 'Fire', right ? 'Party' : 'Pizza']) await popup.getByRole('button', { name, exact: true }).click();
    };
    await enter(false);
    await popup.getByText('That code isn’t right.').waitFor();
    await shot('answer-code');
    // Closed and opened again, it still waits for the code.
    await page.keyboard.press('Escape');
    await buttons.getByRole('button', { name: 'Finish your RSVP' }).click();
    await enter(true);
    await popup.waitFor({ state: 'detached' });
    assert.equal(codes, 2);
    // It didn't get through: kept, said, and not celebrated.
    await buttons.getByRole('button', { name: 'Try again' }).waitFor();
    assert.deepEqual(sent, []);
    assert.equal(await party(page).count(), 0);
    await buttons.getByRole('button', { name: 'Try again' }).click();
    await aboutThem(page, 'You’re in!', 'You’re the first one going!');
    await page.waitForTimeout(500);
    await shot('answer-party');
    await page.locator('.plan-celebration-catch button').nth(3).waitFor();
    assert.deepEqual(sent, ['yes']);
    assert.match(await buttons.innerText(), /Going/);
    assert.doesNotMatch(await buttons.innerText(), /Not sent/);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('tempRsvps'))), {});
    // What they need next.
    await page.locator('.plan-celebration-stop').click();
    await card(page).getByText('You’re all set').waitFor();
    await card(page).scrollIntoViewIfNeeded();
    await shot('all-set');
    const download = page.waitForEvent('download');
    await card(page).getByRole('button', { name: 'Add to Apple or Outlook' }).click();
    assert.match((await download).suggestedFilename(), /\.ics$/);
    await page.evaluate(() => { window.open = url => { window.opened = url; }; });
    await card(page).getByRole('button', { name: 'Add to Google Calendar' }).click();
    assert.match(await page.evaluate(() => window.opened), /^https:\/\/(www|calendar)\.google\.com\/calendar.*Garden/);
    if (options.isMobile) {
        await page.evaluate(() => { Object.defineProperty(navigator, 'share', { value: async what => { window.shared = what; } }); });
        await card(page).getByRole('button', { name: 'Share' }).click();
        assert.match(await page.evaluate(() => window.shared.url), /recPlanA.*present/);
    }
    // Changing their mind takes the card away.
    await page.waitForTimeout(500);
    await buttons.getByRole('button', { name: 'No', exact: true }).click();
    await aboutThem(page, 'Thanks for letting them know');
    assert.equal(await card(page).count(), 0);
    await page.locator('.plan-celebration-stop').click();
    await buttons.getByRole('button', { name: 'Maybe', exact: true }).click();
    await aboutThem(page, 'Hope you can make it!');
    assert.equal(await card(page).count(), 0);
    await done();
}

async function buys(browser, who, options, rsvps = true) {
    const guestPage = { join: 'ticket', showItemPrices: false, items: { recB: 'location' }, tickets: { general: { price: 50, onSale: true } } };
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
    const { page, shot, done } = await open(browser, { who, options, guestPage, rsvps, answers: list, tickets });
    await place(page);
    const rsvp = page.locator('#presentation-rsvp-buttons');
    if (rsvps) await rsvp.getByText('Not getting a ticket?').waitFor();
    else assert.equal(await rsvp.isVisible(), false);
    if (who === 'visitor' && rsvps) { // said no first, without sending it; the ticket replaces that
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
    const receipt = page.locator('.ticket-window');
    assert.match(await receipt.innerText(), /1 ticket\s+Order ORDER-1/);
    assert.equal(await receipt.getByRole('link', { name: 'Directions' }).getAttribute('href'), `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent('Rose garden, 1 Main St, San Diego, CA')}`);
    await receipt.getByRole('button', { name: 'Add to Google Calendar' }).waitFor();
    await shot('ticket-receipt');
    await page.getByRole('button', { name: 'Done' }).click();
    await aboutThem(page, 'You’re in!', rsvps && (who === 'guest' ? 'You’re the first one going!' : ''));
    await page.locator('.plan-celebration-catch button').nth(3).waitFor();
    await shot('ticket-party');
    await page.locator('.plan-celebration-stop').click();
    await card(page).getByText('Order ORDER-1').waitFor();
    if (!rsvps) { // a ticket is theirs, whether or not RSVPs are on
        assert.equal(await rsvp.innerText(), '');
        await done();
        return;
    }
    await rsvp.getByText('You’re going ✅').waitFor();
    assert.doesNotMatch(await rsvp.innerText(), /Not getting a ticket|Maybe|Not sent/);
    assert.equal(await rsvp.getByRole('button', { name: 'Can’t make it?' }).count(), who === 'guest' ? 1 : 0, 'only someone signed in can say so');
    await shot('ticket-going');
    await done();
}

async function host(browser, options) {
    const answers = [{ userId: 'ticket-1', name: 'Di Lee', email: 'DI@example.com', response: 'yes', partySize: 2, ticket: true }, { userId: 'ticket-2', name: 'Someone', email: 'else@example.com', response: 'yes', partySize: 1, ticket: true }];
    const { page, done } = await open(browser, { who: 'host', options, rsvps: true, answers, invitees: [{ id: 7, email: 'di@example.com', status: 'pending', role: 'viewer' }, { id: 8, email: 'eve@example.com', status: 'pending', role: 'viewer' }] });
    if (options.isMobile) await page.locator('#people-fold').click();
    await page.locator('.person-row', { hasText: 'eve@example.com' }).getByText('No answer yet').waitFor();
    const text = (await page.locator('#people-list').innerText()).replace(/\s+/g, ' ');
    assert.match(await page.locator('#people-fold').textContent(), /^3 going · \d waiting$/);
    assert.match(text, /di@example\.com Invited ✓ Going \+1/, 'the ticket is matched to the invitation');
    assert.doesNotMatch(text, /Di Lee/);
    assert.equal(await card(page).count(), 0, 'for guests');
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
    assert.equal(await card(page).count(), 0);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('tempRsvps')).recEvent1.rsvpType), 'no');
    await done();
}

/** Signed in, on a published event: the same card, the count from the event, and no address to be sent to. */
async function publishedYes(browser, options) {
    const { page, done } = await open(browser, { who: 'guest', options });
    await page.evaluate(async () => {
        const { state, invalidateRecordsIndex } = await import('/state.js');
        const event = { id: 'recEvent1', fields: { Name: 'Garden party', 'Item Type': 'Event', Date: '2027-06-05', RSVPs: ['recAna'] } };
        state.records.all = [...state.records.all, event];
        invalidateRecordsIndex();
        history.replaceState(null, '', '?eventId=recEvent1');
        const real = window.fetch;
        window.fetch = async (url, init) => {
            if (!/api\.airtable\.com|airtable-data/.test(String(url)) || !String(url).includes('recEvent1')) return real(url, init);
            if (init?.body) Object.assign(event.fields, JSON.parse(init.body).fields);
            return new Response(JSON.stringify(event), { headers: { 'Content-Type': 'application/json' } });
        };
        await (await import('/components/presentation/rsvpSection.js')).renderRsvpSection();
    });
    const buttons = page.locator('#presentation-rsvp-buttons');
    await buttons.getByRole('button', { name: 'Yes', exact: true }).click();
    await aboutThem(page, 'You’re in!', '2 going');
    await page.locator('.plan-celebration-stop').click();
    await card(page).getByRole('button', { name: 'Add to Google Calendar' }).waitFor();
    assert.equal(await card(page).getByRole('link').count(), 0, 'no directions without an address');
    await done();
}

(async () => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const computer = { viewport: { width: 1280, height: 900 } };
    const phone = { viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true };
    const results = await Promise.allSettled([answers(browser, computer), answers(browser, phone), buys(browser, 'visitor', phone), buys(browser, 'guest', computer), buys(browser, 'visitor', computer, false), publishedYes(browser, computer), host(browser, computer), published(browser, phone)]);
    await browser.close();
    const failed = results.filter(r => r.status === 'rejected');
    if (failed.length) { console.error(failed.map(r => r.reason.stack).join('\n\n')); process.exit(1); }
})();

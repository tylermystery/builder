// The top of a plan for the people who work on it: a few short lines that open their details, and a ☰ menu
// with this plan's own actions. Needs `python3 -m http.server 8889` in the project folder.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { open } = require('./helpers/event-page.cjs');

const people = [['recAna', 'Ana Ruiz'], ['recBo', 'Bo Chen']];
const answers = [{ userId: 'recAna', name: 'Ana Ruiz', response: 'yes', partySize: 2 }];

async function asHost(browser, options) {
    const { page, shot, done } = await open(browser, { who: 'host', options, people, answers, rsvps: true, folded: true });
    const part = name => page.locator(`[data-opens="${name}"]`);
    const shown = selector => page.locator(selector).isVisible();
    const details = ['#summary-event-date', '#plan-completion-summary', '.event-people'];
    const seen = async () => Promise.all(details.map(shown));
    const fold = page.getByRole('button', { name: 'Show or hide the details' });

    // Folded: the date, the people and what is left, with the items close by.
    await part('about').getByText('Jun 5, 2027').waitFor();
    await part('people').getByText('2 going · 1 waiting').waitFor();
    await part('status').getByText(/^\d+ to do$/).waitFor();
    assert.deepEqual(await seen(), [false, false, false]);
    assert.equal(await fold.getAttribute('aria-expanded'), 'false');
    const header = await page.locator('.itinerary-header').evaluate(node => node.getBoundingClientRect().height);
    assert.ok(header < (options.isMobile ? 290 : 150), `${header}px`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off the side');
    // ✕ is clear of the buttons beside it, and in line with them.
    const [close, arrow] = await Promise.all([page.locator('#presentation-close-btn').boundingBox(), fold.boundingBox()]);
    assert.ok(close.x >= arrow.x + arrow.width && Math.abs(close.y - arrow.y) < 6, JSON.stringify({ close, arrow }));
    await shot('top');
    // Nothing folded away is reached with the keyboard.
    await part('status').focus();
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => !!document.activeElement.closest('#header-details')), false);

    // Each part opens its own details, one at a time.
    for (const [name, expected] of [['about', [true, false, false]], ['people', [false, false, true]], ['status', [false, true, false]]]) {
        await part(name).click();
        assert.deepEqual(await seen(), expected, name);
        assert.equal(await part(name).getAttribute('aria-expanded'), 'true');
        assert.equal(await page.locator('#header-summary [aria-expanded="true"]').count(), 1);
    }
    assert.ok(await page.locator('#whats-next-list').isVisible(), 'the status shows what is next');
    assert.equal(await shown('.event-tickets'), false);
    // From there, what someone hasn't answered leads to them, and the date to its editor.
    await page.locator('#whats-next-list').getByText('Bo Chen hasn’t answered').click();
    assert.deepEqual(await seen(), [false, false, true]);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.elementId), 'recBo');
    assert.ok(await shown('.event-tickets'), 'RSVPs and tickets are with the people');
    await part('status').click();
    await page.locator('#whats-next-list').getByText('Write a description').click();
    await page.locator('#summary-event-notes .event-editor-text').waitFor();
    await page.keyboard.type('Games and music');
    await page.locator('#summary-event-notes .event-editor .is-primary').click();
    await part('about').getByText('Games and music').waitFor();
    await part('about').click();
    assert.deepEqual(await seen(), [false, false, false], 'pressing it again folds it');

    // The button at the end opens everything; other people's changes don't fold it.
    await fold.click();
    assert.deepEqual(await seen(), [true, true, true]);
    assert.equal(await shown('#header-summary'), false);
    await page.evaluate(async () => { (await import('/components/presentation/headerGlance.js')).resetHeader(); });
    assert.deepEqual(await seen(), [true, true, true]);
    await fold.click();
    // The next plan starts folded.
    await part('people').click();
    await page.evaluate(async () => { window.appState.session.id = 'recPlanB'; (await import('/components/presentation/headerGlance.js')).resetHeader(); window.appState.session.id = 'recPlanA'; });
    assert.deepEqual(await seen(), [false, false, false]);

    // ☰: sharing, this plan, and the rest under More.
    const menu = page.locator('#presentation-plan-menu');
    const choices = async () => (await menu.getByRole('menuitem').evaluateAll(items => items.filter(item => item.checkVisibility()).map(item => item.innerText.replace(/^\P{L}+/u, '').trim())));
    await page.locator('#presentation-plan-menu-btn').click();
    assert.deepEqual(await choices(), ['Copy Link', 'Invite Collaborator', 'Duplicate Plan', 'Archive Plan']);
    await menu.getByText('More', { exact: true }).click();
    const all = await choices();
    for (const name of ['New Plan', 'Go Live', 'Hire a Host or Help', 'Make a Collage', 'Add to another plan']) assert.ok(all.includes(name), name);
    assert.ok(all.some(name => /^(Leave|Delete) Plan$/.test(name)));
    assert.ok(!all.some(name => /My Plans|Updates|Calendar|account/i.test(name)), 'those are behind their photo');
    assert.ok(await menu.getByText('Games & animations').isVisible());
    const box = await menu.boundingBox();
    assert.ok(box.x >= 0 && box.y + box.height <= options.viewport.height, 'it stays on the screen');
    // Choosing there still runs the same action.
    await page.evaluate(() => { window.chosen = []; document.getElementById('plan-collage-btn').addEventListener('click', event => { event.stopImmediatePropagation(); window.chosen.push('collage'); }, true); });
    await menu.getByRole('menuitem', { name: 'Make a Collage' }).click();
    await page.waitForFunction(() => window.chosen.length === 1);
    await menu.waitFor({ state: 'hidden' });
    await page.locator('#presentation-plan-menu-btn').click();
    assert.equal((await choices()).length, 4, 'More is closed again the next time');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await done();
}

async function asGuest(browser, options) {
    const { page, done } = await open(browser, { who: 'guest', options, people, answers, rsvps: true });
    await page.locator('#summary-event-date').getByText('June 5, 2027').waitFor();
    assert.ok(await page.locator('.event-people').isVisible());
    assert.equal(await page.locator('#header-summary').isVisible(), false, 'guests have the whole event');
    await done();
}

(async () => {
    const browser = await chromium.launch();
    const computer = { viewport: { width: 1280, height: 850 } };
    const phone = { viewport: { width: 375, height: 740 }, isMobile: true, hasTouch: true };
    try { await Promise.all([asHost(browser, computer), asHost(browser, phone), asGuest(browser, phone), asGuest(browser, computer)]); } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

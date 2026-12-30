// Run against any static server on :8889. All reads and writes use fixture data.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { open } = require('./helpers/event-page.cjs');

const panel = page => page.locator('#presentation-guest-page');

/** The background of an event's own look swings for guests between two points, and for nobody else. */
async function swing(browser, options) {
    const at = page => page.evaluate(async () => (await import('/components/planAtmosphere.js')).getAtmosphereFrame().progress);
    const watch = async (page, seconds) => { const seen = []; for (let i = 0; i < seconds * 5; i++) { seen.push(await at(page)); await page.waitForTimeout(200); } return seen; };
    const spread = seen => Math.max(...seen) - Math.min(...seen);
    const saved = page => page.evaluate(() => window.appState.session.guestPage.sway);
    const host = await open(browser, { who: 'host', options });
    await panel(host.page).getByRole('button', { name: 'Event & tickets' }).click();
    const dialog = host.page.locator('dialog.guest-dialog');
    await dialog.getByRole('tab', { name: 'Look' }).click();
    await dialog.getByRole('switch', { name: 'Give this event its own look' }).check();
    const slider = dialog.getByLabel('Plan progress in the sample');
    const [low, high] = ['Background swings from', 'Background swings to'].map(name => dialog.getByLabel(name));
    await slider.waitFor();
    assert.equal(await low.isVisible(), false);
    assert.equal(await saved(host.page), undefined, 'off until asked for');
    await dialog.getByRole('switch', { name: 'Let the background swing' }).check();
    assert.deepEqual([await slider.isVisible(), await low.isVisible(), await high.isVisible(), await saved(host.page)], [false, true, true, '20-80']);
    // Each end is dragged on its own, and stops short of the other.
    const drag = async (input, from, to) => {
        const box = await input.boundingBox();
        const x = value => box.x + 13 + (value / 100) * (box.width - 26);
        await host.page.mouse.move(x(from), box.y + box.height / 2);
        await host.page.mouse.down();
        await host.page.mouse.move(x(to), box.y + box.height / 2, { steps: 5 });
        await host.page.mouse.up();
    };
    const pair = async () => (await saved(host.page)).split('-').map(Number);
    const near = async (min, max) => { await host.page.waitForTimeout(50); const now = await pair(); assert.ok(Math.abs(now[0] - min) <= 2 && Math.abs(now[1] - max) <= 2, `${now} is not ${min}-${max}`); };
    await low.scrollIntoViewIfNeeded();
    await drag(low, 20, 40);
    await near(40, 80);
    await drag(high, (await pair())[1], 10);
    await near(40, 50);
    await drag(high, (await pair())[1], 100);
    await drag(low, (await pair())[0], 100);
    await near(90, 100);
    await drag(low, 90, 30);
    await near(30, 100);
    await high.press('ArrowLeft');
    await host.page.waitForTimeout(50);
    const sway = await saved(host.page);
    assert.match(sway, /-99$/);
    const dot = () => dialog.locator('.style-sway').evaluate(node => Number(node.style.getPropertyValue('--at')));
    const dots = [];
    for (let i = 0; i < 6; i++) { dots.push(await dot()); await host.page.waitForTimeout(500); }
    assert.ok(spread(dots) > 0.1, 'the sample swings');
    await host.shot('swing');
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), 'nothing runs off the side');
    assert.ok(spread(await watch(host.page, 2)) < 0.001, 'collaborators keep the plan’s own progress');
    const has = save => (save.data?.fields?.['Items with Variations'] || '').includes(`"sway": "${sway}"`);
    for (let i = 0; i < 40 && !host.saves.some(has); i++) await host.page.waitForTimeout(200);
    assert.ok(host.saves.some(has), 'saved');
    const style = await host.page.evaluate(() => window.appState.session.guestPage.style);
    await dialog.getByRole('switch', { name: 'Let the background swing' }).uncheck();
    assert.equal(await saved(host.page), undefined);
    assert.equal(await slider.isVisible(), true);
    await host.done();

    const guestPage = { join: 'rsvp', items: {}, style, sway: '30-90' };
    const guest = await open(browser, { who: 'visitor', options, guestPage });
    await guest.page.waitForTimeout(1500);
    // More than one whole swing, there and back.
    const seen = await watch(guest.page, 14);
    assert.ok(Math.min(...seen) >= 0.299 && Math.min(...seen) < 0.33 && Math.max(...seen) > 0.87 && Math.max(...seen) <= 0.901, `${Math.min(...seen)} to ${Math.max(...seen)}`);
    assert.ok(spread(seen.slice(0, 11)) > 0.1, 'it moves plainly within two seconds');
    assert.ok(seen.every((value, i) => !i || Math.abs(value - seen[i - 1]) < 0.08), 'no jumps');
    await guest.page.evaluate(async () => (await import('/components/presentation.js')).hidePresentationView());
    await guest.page.waitForTimeout(200);
    assert.equal(await guest.page.evaluate(async () => (await import('/components/planAtmosphere.js')).isSwaying()), false, 'only on the event');
    await guest.done();

    // A phone that manages only three pictures a second swings just as fast.
    const slow = await open(browser, { who: 'visitor', options, guestPage });
    const turns = await slow.page.evaluate(async () => {
        const atmosphere = await import('/components/planAtmosphere.js');
        (await import('/components/presentation/backgroundEngine.js')).stopAnimation();
        let now = performance.now() + 1000;
        const draw = seconds => { const seen = []; for (let i = 0; i < seconds * 3; i++) seen.push(atmosphere.tickAtmosphere(now += 1000 / 3).progress); return seen; };
        draw(6);
        const seen = draw(12);
        return Math.max(...seen) - Math.min(...seen);
    });
    assert.ok(turns > 0.5, `one whole swing in its 12 seconds, not ${turns}`);
    await slow.done();

    const calm = await open(browser, { who: 'visitor', options: { ...options, reducedMotion: 'reduce' }, guestPage });
    await calm.page.waitForTimeout(3500);
    const rest = await watch(calm.page, 2);
    assert.ok(spread(rest) < 0.001 && Math.abs(rest[0] - 0.6) < 0.01, `still, halfway: ${rest[0]}`);
    await calm.done();

    const plain = await open(browser, { who: 'visitor', options, guestPage: { join: 'rsvp', items: {}, style } });
    await plain.page.waitForTimeout(3500);
    assert.ok(spread(await watch(plain.page, 2)) < 0.001, 'as before without a swing');
    await plain.done();
}

(async () => {
    const browser = await chromium.launch();
    try {
        await Promise.all([
            swing(browser, { viewport: { width: 1280, height: 850 } }),
            swing(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
        ]);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });

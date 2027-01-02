// Run against any static server on :8889. The group garden with the real endpoint and its storage in memory: the strip in
// the plan, tending, what others do, turns from a finished task and a won game, a guest, a visitor, and turning it off.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const { open } = require('./helpers/event-page.cjs');
const SHOTS = process.env.GARDEN_SHOTS;
const PLAN = 'recPlanA111111111', DAY = 86400000;

async function setup(browser, { label, who, options, garden, dark = false }) {
    const { createPlanGardenHandler } = await import(path.resolve('netlify/functions/plan-garden.mjs'));
    const { emptyGarden } = await import(path.resolve('utils/gardenRules.mjs'));
    const kept = { record: garden ? { ...emptyGarden(), ...garden } : null, down: 0 };
    const records = { read: async () => structuredClone(kept.record), change: async (key, change) => { const next = await change(structuredClone(kept.record)); if (next !== undefined) kept.record = structuredClone(next); return structuredClone(kept.record); } };
    const handler = createPlanGardenHandler({ recordsFor: () => records, load: async () => ({ id: PLAN, fields: {} }), start: async () => ({ ...emptyGarden(), turns: 3 }),
        authenticate: request => (request.headers.get('authorization') ? { id: 'recMe', name: 'Morgan Lee' } : null) });
    const world = await open(browser, { who, options, before: page => page.route('**/api/plan-garden**', async route => {
        const request = route.request(), body = request.postData()?.replace('"recPlanA"', `"${PLAN}"`);
        if (kept.down-- > 0) return route.fulfill({ status: 503, json: { error: 'no' } });
        const answer = await handler(new Request(request.url().replace('recPlanA', PLAN), { method: request.method(), headers: request.headers(), ...(body && { body }) }));
        return route.fulfill({ status: answer.status, json: await answer.json() });
    }) });
    const { page } = world;
    if (dark) await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/css/dark/index.css' })); });
    const win = page.locator('#garden-window'), strip = page.locator('#plan-garden-strip');
    const shot = async name => { if (SHOTS) { await page.waitForTimeout(750); await page.screenshot({ path: `${SHOTS}/garden-${label}-${name}.png` }); } };
    const turns = count => win.locator('.garden-turns', { hasText: new RegExp(`^${count} turns? for everyone$`) }).waitFor();
    const fits = async () => assert.ok(await win.evaluate(e => { const b = e.getBoundingClientRect(); return e.scrollWidth <= e.clientWidth && b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight; }), 'fits the screen');
    return { ...world, kept, win, strip, shot, turns, fits, act: name => win.getByRole('button', { name, exact: true }) };
}

async function tending(browser, label, options, dark) {
    const { page, kept, win, strip, shot, turns, fits, act, done } = await setup(browser, { label, who: 'host', options, dark });
    await strip.getByText('Plant the first seed together').waitFor();
    await strip.scrollIntoViewIfNeeded();
    await shot('strip-new');
    await strip.getByRole('button').click();
    await turns(3);
    await fits();
    await shot('new');
    kept.down = 1; // sent again by itself, and counted once
    await act('Tulip').click();
    await win.getByText('Planted. It will grow').waitFor();
    await turns(2);
    await win.getByText('Morgan planted a tulip').waitFor();
    assert.ok(!/Lee/.test(await win.innerText()));
    assert.equal(await page.evaluate(() => document.activeElement.dataset.plot), '0', 'the keyboard stays with the place');
    await act('✨ Feed').click();
    await win.getByText('Fed.').waitFor();
    assert.ok(await act('✨ Feed').isDisabled());
    await act('💧 Water').click();
    await turns(0);
    await win.getByText('The pot is empty. Finish a task, or win a game bonus').waitFor();
    assert.ok(await act('💧 Water').isDisabled());

    // Someone else tended it, a while ago and now: seen without doing anything.
    const now = Date.now();
    const seeds = ['sunflower', 'tulip', 'daisy', 'lavender', 'poppy', 'strawberry'];
    kept.record = { ...kept.record, turns: 4, weededAt: now - 9 * DAY, plants: [...seeds.map((seed, plot) => ({ plot, seed, growth: 9, wateredAt: now - DAY, by: 'Ana' })),
        ...seeds.slice(0, 5).map((seed, i) => ({ plot: 6 + i, seed, growth: [6, 4, 2, 1, 0][i], wateredAt: now - (i === 1 ? 5 : 1) * DAY, by: 'Bo' }))] };
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('remote-plan-garden')));
    await turns(4);
    await win.getByRole('button', { name: 'Tulip, in bud, thirsty' }).click();
    assert.ok(await act('✨ Feed').isDisabled(), 'water comes first');
    await shot('grown');
    await act('💧 Water').click();
    await win.getByText('Watered.').waitFor();
    await win.getByRole('button', { name: '2 weeds' }).click();
    await act('🌿 Pull a weed').click();
    await win.getByText('Pulled.').waitFor();
    await win.getByRole('button', { name: '1 weed' }).waitFor();
    await turns(2);
    // Two people at once: the other was first, and no turn is lost.
    await win.getByRole('button', { name: 'Empty place 12' }).click();
    kept.record.plants.push({ plot: 11, seed: 'daisy', growth: 0, wateredAt: now, by: 'Ana' });
    await act('Poppy').click();
    await win.getByText('Someone just planted something there').waitFor();
    await turns(2);
    assert.equal(await win.locator('.garden-plot').count(), 16, 'another row once it is full');
    await fits();
    await page.keyboard.press('Escape');
    await win.waitFor({ state: 'detached' });
    await strip.locator('.has-turns', { hasText: /^2 turns/ }).waitFor();
    await strip.scrollIntoViewIfNeeded();
    await shot('strip');

    // A finished task: its turn is said, and the garden is one press away.
    kept.record.turns = 3;
    await page.evaluate(async () => {
        window.dispatchEvent(new CustomEvent('plan-garden-saved', { detail: { planId: 'recPlanA', tasks: true } }));
        (await import('/utils/workDone.js')).workDone({ kind: 'task', how: 'completed', name: 'Book the boats' });
    });
    const button = page.locator('.plan-celebration-garden');
    await button.waitFor();
    await page.getByText('Game bonus: catch a 1-minute game').waitFor();
    await page.waitForTimeout(1500);
    await shot('celebration');
    const overlaps = () => page.evaluate(() => {
        const boxes = [...document.querySelectorAll('.plan-celebration-catch button, .plan-celebration-card, .plan-celebration-stop')].map(e => e.getBoundingClientRect());
        return boxes.some(b => b.left < 0 || b.top < 0 || b.right > innerWidth || b.bottom > innerHeight) || boxes.some((a, i) => boxes.some((b, j) => i < j && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
    });
    assert.equal(await overlaps(), false, 'the games stay clear of the card');
    if (options.isMobile) { // and on its side
        await page.locator('.plan-celebration-stop').click();
        await page.setViewportSize({ width: 740, height: 360 });
        await page.evaluate(async () => (await import('/utils/workDone.js')).workDone({ kind: 'task', how: 'completed', name: 'Book the boats' }));
        await page.waitForTimeout(2200);
        await shot('sideways');
        assert.equal(await overlaps(), false, 'nor on a phone on its side');
    }
    await button.click();
    await turns(3);
    assert.equal(await page.locator('.plan-celebration').count(), 0);
    await fits();
    if (options.isMobile) await page.setViewportSize(options.viewport);

    // A game that is won adds one, one that isn't doesn't.
    await page.keyboard.press('Escape');
    const game = page.locator('#task-game');
    const quiz = async right => {
        await page.evaluate(async () => (await import('/components/taskGame.js')).openTaskGame('fib'));
        for (let last = false; !last;) {
            const question = await game.locator('h3').innerText();
            const answer = await page.evaluate(async said => (await import('/utils/taskGames.mjs')).FIBS.find(([text]) => text === said)[1] ? 'Fact' : 'Fib', question);
            await game.getByRole('button', { name: right ? answer : answer === 'Fact' ? 'Fib' : 'Fact', exact: true }).click();
            last = !await game.getByRole('button', { name: 'Next one' }).count();
            if (!last) await game.getByRole('button', { name: 'Next one' }).click();
        }
    };
    await quiz(false);
    assert.equal(await game.locator('.task-game-bonus').count(), 0);
    await game.getByRole('button', { name: 'Done', exact: true }).click();
    await game.waitFor({ state: 'detached' });
    assert.equal(kept.record.turns, 3);
    await quiz(true);
    await game.getByText('Game bonus: +1 garden turn for everyone!').waitFor();
    assert.equal(kept.record.turns, 4);
    await shot('bonus');
    await game.getByRole('button', { name: 'Tend the garden' }).click();
    await win.getByText('Morgan won a game bonus').waitFor();
    await page.keyboard.press('Escape');

    // The host can do without it.
    await page.evaluate(() => { window.triggerSave = () => {}; });
    await page.evaluate(async () => (await import('/utils/celebrationSettings.js')).setCelebration('garden', false));
    await strip.waitFor({ state: 'hidden' });
    await done();
}

async function others(browser) {
    const phone = { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true };
    const plants = [{ plot: 0, seed: 'daisy', growth: 6, wateredAt: Date.now(), by: 'Ana' }];
    await Promise.all([
        (async () => {
            const { win, strip, turns, fits, act, shot, done } = await setup(browser, { label: 'guest', who: 'guest', options: phone, garden: { turns: 2, plants } });
            await strip.getByRole('button').click();
            await turns(2);
            await win.getByRole('button', { name: 'Daisy, in bloom' }).click();
            await win.getByText('planted by Ana').waitFor();
            await act('💧 Water').click();
            await turns(1);
            await fits();
            await shot('tended');
            await done();
        })(),
        (async () => {
            const { page, win, strip, kept, turns, act, done } = await setup(browser, { label: 'visitor', who: 'visitor', options: phone, garden: { turns: 2, plants } });
            await strip.getByRole('button').click();
            await turns(2);
            await win.getByRole('button', { name: 'Daisy, in bloom' }).click();
            assert.ok(await act('💧 Water').isDisabled());
            assert.ok(!/Ana/.test(await win.innerText()), 'no names for people who aren’t signed in');
            await win.getByRole('button', { name: 'Sign in' }).waitFor();
            await page.keyboard.press('Escape');
            assert.equal(kept.record.turns, 2);
            await done();
        })()
    ]);
}

(async () => {
    const browser = await chromium.launch();
    const desktop = { viewport: { width: 1280, height: 850 } };
    try {
        await Promise.all([tending(browser, 'desktop', desktop), tending(browser, 'dark', desktop, true), tending(browser, 'phone', { viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true })]);
        await others(browser);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

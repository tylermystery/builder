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
    const kept = { record: garden ? { ...emptyGarden(), ...garden } : null, down: 0, fields: {} };
    const records = { read: async () => structuredClone(kept.record), change: async (key, change) => { const next = await change(structuredClone(kept.record)); if (next !== undefined) kept.record = structuredClone(next); return structuredClone(kept.record); } };
    const handler = createPlanGardenHandler({ recordsFor: () => records, load: async () => ({ id: PLAN, fields: kept.fields }), readRole: async () => (who === 'host' ? 'owner' : 'guest'), start: async () => ({ ...emptyGarden(), turns: 3 }),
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
    await win.getByText('The pot is empty. Finish a task for 2 turns, or win a game bonus').waitFor();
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
    // Measured once every game has been thrown all the way in.
    const landed = () => page.waitForFunction(() => { const games = [...document.querySelectorAll('.plan-celebration-catch button')]; return games.length === 4 && games.every(e => { const b = e.getBoundingClientRect(); return b.width >= 84 && b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight; }); });
    await landed();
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
        await landed();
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

const celebration = value => ({ 'Items with Variations': JSON.stringify({ eventDetails: { _celebration: value } }) });

/** What a group reaches and keeps: thank-yous, goals, the host's limits, everything done, and the picture. */
async function together(browser, label, options, dark) {
    const now = Date.now(), seeds = ['sunflower', 'tulip', 'daisy', 'lavender', 'poppy', 'strawberry'];
    const plants = Array.from({ length: 9 }, (_, plot) => ({ plot, seed: seeds[plot % 6], growth: [4, 2, 5, 1, 4, 5, 2, 0, 3][plot], wateredAt: now, by: 'Ana' }));
    const people = { recZoe: { name: 'Zoe', water: 1 }, recAna: { name: 'Ana', plant: 9, water: 6 } };
    const { page, kept, win, strip, shot, turns, fits, act, done } = await setup(browser, { label, who: 'host', options, dark, garden: { turns: 5, plants, people, tasks: { a: 2, b: 2, c: 2, d: 2 }, finishers: { a: 'recAna', b: 'recAna', c: 'recAna', d: 'recAna' } } });
    await strip.getByRole('button').click();
    await turns(5);
    assert.ok(await win.getByRole('button', { name: 'Rose, comes with a group goal: ten finished tasks' }).isDisabled());
    await win.getByText('Thank you', { exact: true }).click();
    assert.deepEqual(await win.locator('.garden-thanks li').allInnerTexts(), ['Ana 4 tasks, 9 seeds planted, 6 waterings', 'Zoe 1 watering']);
    await win.getByText('Group goals').click();
    await win.getByText('A garden bench · 9 of 10').waitFor();
    await act('Daisy').click(); // the tenth plant, by the third person
    await win.locator('.garden-goal').getByText('Ten plants!').waitFor();
    await win.locator('.garden-goal').getByText('Three people tending!').waitFor();
    assert.equal(await win.locator('.garden-far .is-bench, .garden-far .is-lights').count(), 2);
    await win.getByText('Morgan (you)').waitFor();
    await page.waitForTimeout(500);
    await shot('goal');
    await fits();

    // The host's limits: turned on here, and held by the server.
    await page.evaluate(async () => { window.triggerSave = () => {}; const { setCelebration } = await import('/utils/celebrationSettings.js'); setCelebration('turnLimit', 2); setCelebration('bonusLimit', 1); });
    kept.fields = celebration({ turnLimit: 2, bonusLimit: 1 });
    await win.getByRole('button', { name: 'Tulip, growing leaves' }).first().click();
    await win.getByText('1 turn left for you today.').waitFor();
    await act('💧 Water').click();
    await win.getByText('You’ve used your 2 turns for today').waitFor();
    assert.ok(await act('💧 Water').isDisabled());
    await shot('limit');
    await page.keyboard.press('Escape');

    // Everything on the plan is done: it all blooms, and it is said wherever they are.
    await page.evaluate(async () => {
        const state = window.appState;
        const { getPlanCompletion, updateCompletionStatus } = await import('/components/presentation/completionStatus.js');
        state.session.completedItems = new Set(['recA', 'recB', 'recC']);
        state.eventDetails.combined.set('_celebration', { ...state.eventDetails.combined.get('_celebration'), games: false, people: false });
        const details = state.eventDetails.combined;
        details.set('_taskStatuses', { 'detail:date': 'gtg', 'detail:goals': 'gtg' });
        updateCompletionStatus();
        if (getPlanCompletion().completion.status !== 'complete') throw new Error(JSON.stringify(getPlanCompletion().completion));
    });
    await page.getByText('The group garden reached a goal: Everything on the plan done!').waitFor();
    await shot('done-toast');
    assert.ok(kept.record.plants.every(plant => plant.growth === 9));
    await strip.getByRole('button').click();
    await win.locator('.garden-far .is-fountain').waitFor();
    assert.equal(await win.locator('.garden-pond svg').count(), 1);
    await shot('bloom');
    await fits();
    await page.keyboard.press('Escape');

    // After the event it is something to keep.
    await page.evaluate(() => { window.appState.eventDetails.combined.set('date', '2026-06-05'); window.dispatchEvent(new CustomEvent('plan-remote-applied')); });
    await strip.getByText('Your garden, to keep and share').waitFor();
    await strip.getByRole('button').click();
    await win.getByText('this garden is yours to keep').waitFor();
    await shot('keep');
    const [download] = await Promise.all([page.waitForEvent('download'), win.getByRole('button', { name: 'Save a picture' }).click()]);
    assert.equal(download.suggestedFilename(), 'Garden-party-garden.png');
    if (SHOTS) await download.saveAs(`${SHOTS}/keepsake-${label}.png`);
    await win.getByText('The picture is saved.').waitFor();
    await done();
}

/** The two limits in the host's settings start without one. */
async function settings(browser) {
    const { page, done } = await setup(browser, { label: 'settings', who: 'host', options: { viewport: { width: 1280, height: 850 } } });
    const found = await page.evaluate(async () => {
        const { bonusLimit, turnLimit, setCelebration } = await import('/utils/celebrationSettings.js');
        window.triggerSave = () => {};
        const select = key => document.querySelector(`select[data-celebration-key="${key}"]`);
        const choose = (key, value) => { const list = select(key); list.value = value; list.dispatchEvent(new Event('change', { bubbles: true })); };
        const was = [select('turnLimit')?.selectedOptions[0].text, select('bonusLimit')?.selectedOptions[0].text, turnLimit(), bonusLimit()];
        choose('turnLimit', '5'); choose('bonusLimit', '3');
        const then = [turnLimit(), bonusLimit(), { ...window.appState.eventDetails.combined.get('_celebration') }];
        choose('turnLimit', '0');
        setCelebration('garden', false);
        return { was, then, now: [turnLimit(), select('turnLimit').disabled, select('bonusLimit').disabled, select('seconds').disabled] };
    });
    assert.deepEqual(found, { was: ['No limit', 'No limit', 0, 0], then: [5, 3, { turnLimit: 5, bonusLimit: 3 }], now: [0, true, true, false] });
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

// All of it, or the parts named: node tests/plan-garden.browser.cjs tending together others
(async () => {
    const browser = await chromium.launch();
    const desktop = { viewport: { width: 1280, height: 850 } }, phone = { viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true };
    const parts = {
        tending: () => Promise.all([tending(browser, 'desktop', desktop), tending(browser, 'dark', desktop, true), tending(browser, 'phone', phone)]),
        together: () => Promise.all([together(browser, 'together', desktop), together(browser, 'together-dark', desktop, true), together(browser, 'together-phone', phone)]),
        others: () => Promise.all([others(browser), settings(browser)])
    };
    const chosen = process.argv.slice(2);
    try { for (const part of chosen.length ? chosen : Object.keys(parts)) await parts[part](); } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

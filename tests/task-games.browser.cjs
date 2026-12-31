// Run against Netlify dev (or any static server) on :8889. Nothing is read from or written to a live service.
// The games offered after a completed task: catching one, missing it, the minute running out, every
// game by hand, suggesting a challenge, and turning it off.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const SHOTS = process.env.GAME_SHOTS;

async function run(browser, { name, options }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const shot = async label => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/game-${name}-${label}.png` }); };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b(?![^>]*theme\.js)[^>]*>[\s\S]*?<\/script>/gi, '');
    const errors = [];
    const sent = [];
    const ideas = [{ id: 'one', text: 'Walk backwards to the door <b>and back</b>' }];
    let refuse = null;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (/^\/(api|\.netlify)\//.test(url.pathname)) { sent.push(`${route.request().method()} ${url.pathname}`);
            if (url.pathname === '/api/challenge-ideas') {
                if (route.request().method() === 'GET') return route.fulfill({ json: { ideas } });
                if (refuse) return route.fulfill({ status: 409, json: { error: refuse } });
                return route.fulfill({ status: 201, json: { idea: { id: 'two', text: route.request().postDataJSON().text } } });
            }
            return route.fulfill({ json: {} }); }
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(() => {
        document.getElementById('loading-message').hidden = true;
        document.documentElement.classList.remove('app-booting');
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        window.reached = [];
        import('/state.js').then(({ state }) => { state.ui.activeShopId = 'rec00000000000001'; });
        for (const type of ['click', 'keydown', 'mousedown']) document.addEventListener(type, () => window.reached.push(type));
    });
    const done = what => page.evaluate(async w => { (await import('/utils/workDone.js')).workDone(w); }, { kind: 'task', how: 'completed', name: 'Book the boats', ...what });
    const party = page.locator('.plan-celebration');
    const catches = page.locator('.plan-celebration-catch button');
    const hint = page.locator('.plan-celebration-hint');
    // As a person would: at where it is now, wherever it has drifted to.
    const grab = async kind => {
        const target = page.locator(`.plan-celebration-catch button[data-kind="${kind}"]`);
        await target.waitFor();
        await page.waitForTimeout(1000);
        const box = await target.boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };
    const later = ms => page.evaluate(by => { const real = window.realNow ||= Date.now; window.ahead = (window.ahead || 0) + by; Date.now = () => real() + window.ahead; }, ms);
    const game = page.locator('#task-game');
    const open = which => page.evaluate(async w => { (await import('/components/taskGame.js')).openTaskGame(w); }, which);
    const press = label => game.getByRole('button', { name: label, exact: true }).click();
    const fits = async () => assert.ok(await game.evaluate(e => { const b = e.getBoundingClientRect(); return e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1 && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; }), 'fits the screen');

    // ----- Only a completed task offers it, and ignoring it is enough.
    await done({ kind: 'chat', how: 'resolved' });
    await party.waitFor();
    assert.equal(await hint.isVisible(), false);
    await done();
    await catches.nth(3).waitFor();
    await page.waitForTimeout(250);
    await shot('flying');
    await page.waitForTimeout(900);
    await shot('offer');
    assert.deepEqual((await catches.evaluateAll(all => all.map(b => b.dataset.kind))).sort(), ['number', 'person', 'trivia', 'word']);
    const overlaps = await page.evaluate(() => {
        const boxes = [...document.querySelectorAll('.plan-celebration-catch button, .plan-celebration-card')].map(e => e.getBoundingClientRect());
        const off = boxes.some(b => b.left < 0 || b.top < 0 || b.right > innerWidth || b.bottom > innerHeight);
        return off || boxes.some((a, i) => boxes.some((b, j) => i < j && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
    });
    assert.equal(overlaps, false, 'on the screen, apart from each other and the card');
    assert.ok((await catches.first().boundingBox()).height >= 44);
    await page.waitForFunction(() => document.querySelectorAll('.plan-celebration-catch button:not(:disabled)').length === 0);
    assert.equal(await party.count(), 1, 'missed: they are confetti again while the card is still there');
    await shot('missed');
    await party.waitFor({ state: 'detached' });
    assert.equal(await game.count(), 0);

    await done({ kind: 'rsvp', name: 'Boat day' });
    await party.getByText('RSVP recorded!').waitFor();
    await grab('trivia');
    await game.locator('.is-trivia').waitFor();
    await game.getByRole('button', { name: 'Close game' }).click();

    // ----- Inside an open modal window it can still be pressed, and it outlives that window.
    await page.evaluate(() => { const d = document.createElement('dialog'); d.id = 'other'; d.innerHTML = '<input>'; d.addEventListener('close', () => d.remove()); document.body.append(d); d.showModal(); });
    await done();
    await catches.nth(3).waitFor();
    await page.evaluate(() => document.getElementById('other').close());
    await page.waitForFunction(() => document.querySelector('.plan-celebration')?.parentNode === document.body && document.querySelector('.plan-celebration').matches(':popover-open'));
    await page.evaluate(() => { const d = document.createElement('dialog'); d.id = 'other'; d.innerHTML = '<input>'; document.body.append(d); d.showModal(); });
    await done();
    await page.evaluate(() => { window.reached = []; });
    await grab('number');
    await game.waitFor();
    assert.equal(await game.locator('h2').innerText(), 'Mini Sudoku');
    assert.match(await game.locator('.task-game-timer').innerText(), /^(1:00|0:5\d)$/);
    assert.equal(await party.count(), 0);
    assert.deepEqual(await page.evaluate(() => window.reached), [], 'the page underneath does not see the press');
    await page.keyboard.press('Escape');
    await game.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement.closest('dialog')?.id), 'other', 'back where they were');
    await page.evaluate(() => document.getElementById('other').remove());

    // ----- Mini Sudoku, solved by hand with a mistake on the way.
    await open('sudoku');
    const cells = game.locator('.task-game-cell');
    const read = async () => (await cells.allTextContents()).map(Number);
    const grid = await read();
    const answer = await page.evaluate(async start => {
        const { countSolutions } = await import('/utils/taskGames.mjs');
        const g = [...start];
        g.forEach((v, i) => { if (!v) for (let n = 1; n <= 4; n++) { g[i] = n; const row = g.filter((x, j) => j !== i && x === n && (j % 4 === i % 4 || (j >> 2) === (i >> 2) || ((j >> 3) === (i >> 3) && ((j % 4) >> 1) === ((i % 4) >> 1)))); if (!row.length && countSolutions(g) === 1) break; } });
        return g;
    }, grid);
    const empty = grid.map((v, i) => v ? -1 : i).filter(i => i >= 0);
    await fits();
    const wrong = grid.find((v, i) => v && (i >> 2) === (empty[0] >> 2) || v && i % 4 === empty[0] % 4);
    await cells.nth(empty[0]).click();
    await press(String(wrong));
    assert.ok(await game.locator('.is-clash').count() >= 2);
    await shot('sudoku');
    await press('Clear');
    assert.equal(await game.locator('.is-clash').count(), 0);
    await press('Hint');
    assert.equal((await read())[empty[0]], answer[empty[0]]);
    for (const [i, cell] of empty.slice(1).entries()) {
        await cells.nth(cell).click();
        if (i % 2) await page.keyboard.press(String(answer[cell])); else await press(String(answer[cell]));
    }
    await game.getByText('Solved!').waitFor();
    assert.deepEqual(await read(), answer);
    await fits();

    assert.equal(await game.locator('.task-game-timer').isVisible(), false, 'the clock stops when it is solved');

    // ----- Another is a different one. Trivia: one wrong, two right.
    await press('Play another');
    assert.notEqual(await game.locator('h2').innerText(), 'Mini Sudoku');
    await press('Close game');
    await game.waitFor({ state: 'detached' });
    await open('trivia');
    for (let q = 0; q < 3; q++) {
        const question = await game.locator('h3').innerText();
        const right = await page.evaluate(async text => (await import('/utils/taskGames.mjs')).TRIVIA.find(t => t[0] === text)[1], question);
        const choices = game.locator('.task-game-choice');
        const texts = await choices.allTextContents();
        await choices.nth(q === 0 ? texts.findIndex(t => t !== right) : texts.indexOf(right)).click();
        assert.equal(await game.locator('.is-right').innerText(), right);
        if (q === 0) { assert.match(await game.locator('.task-game-status').innerText(), /It’s/); await shot('trivia'); await fits(); }
        if (q < 2) await press('Next question');
    }
    assert.match(await game.locator('.task-game-status').innerText(), /You got 2 of 3/);
    await press('Done');
    await game.waitFor({ state: 'detached' });

    // ----- Word scramble: tapped, typed, and with hints.
    await open('words');
    const word = async () => page.evaluate(async text => (await import('/utils/taskGames.mjs')).WORDS.find(w => w[1] === text)[0], await game.locator('h3').innerText());
    const spelled = async () => (await game.locator('.task-game-answer span').allTextContents()).join('');
    let target = await word();
    await fits();
    for (const letter of target) await game.locator('.task-game-letter:enabled', { hasText: letter }).first().click();
    await press('Next word');
    target = await word();
    await page.keyboard.type(target.slice(0, 3));
    await page.keyboard.press('Backspace');
    assert.equal(await spelled(), target.slice(0, 2));
    await shot('words');
    await page.keyboard.type(target.slice(2));
    await press('Next word');
    target = await word();
    await page.keyboard.type([...target].reverse().join(''));
    if (await spelled() !== target) assert.match(await game.locator('.task-game-status').innerText(), /Not quite/);
    for (let i = 0; i < target.length && await game.getByRole('button', { name: 'Hint', exact: true }).count(); i++) await press('Hint');
    await game.getByText('All three!').waitFor();

    // ----- The minute runs out: it stops there, and can be finished without the clock.
    await press('Done');
    await open('word');
    await press('Close game');
    await open('words');
    target = await word();
    await page.keyboard.type(target.slice(0, 2));
    await later(61000);
    await page.locator('.task-game-status', { hasText: 'Time’s up' }).waitFor();
    await page.keyboard.type(target.slice(2));
    assert.equal(await spelled(), target.slice(0, 2), 'nothing goes in once it is up');
    await shot('time-up');
    await fits();
    await press('Finish anyway');
    await page.keyboard.type(target.slice(2));
    await game.getByRole('button', { name: 'Next word' }).waitFor();
    assert.equal(await game.locator('.task-game-timer').isVisible(), false);
    await press('Close game');

    // ----- In person: pick one, do it or not.
    assert.deepEqual(sent, [], 'nothing about the puzzles is sent');
    await done();
    await grab('person');
    await game.locator('.task-game-challenge').nth(2).waitFor();
    assert.equal(await game.locator('.task-game-timer').isVisible(), false, 'no clock while choosing');
    assert.equal(await game.locator('.task-game-challenge').count(), 3);
    await game.getByText('Walk backwards to the door <b>and back</b>').waitFor(); // as it was written
    await shot('challenges');
    await fits();
    await press('Show others');
    await game.locator('.task-game-challenge').first().click();
    await game.locator('.task-game-timer').waitFor();
    await shot('challenge');
    await later(61000);
    await game.getByText('Did you do it?').waitFor();
    await shot('did-you');
    await press('Not this time');
    await press('Another challenge');
    await game.locator('.task-game-challenge').first().click();
    await press('Did it!');
    await game.getByText('You did it!').waitFor();
    await press('Another challenge');

    // ----- Suggesting one: signed out, then signed in, refused, and shared.
    await game.locator('.task-game-suggest').click();
    await game.getByText('Sign in to suggest').waitFor();
    await press('Back');
    await page.evaluate(() => localStorage.setItem('jwt', 'x'));
    await game.locator('.task-game-suggest').click();
    await game.locator('textarea').fill('short');
    await press('Share it');
    await game.getByText('Say a little more').waitFor();
    await game.locator('textarea').fill('  Name ten animals   in ten seconds ');
    await shot('suggest');
    await fits();
    refuse = 'Someone already suggested that one.';
    await press('Share it');
    await game.getByText(refuse).waitFor();
    assert.match(await game.locator('textarea').inputValue(), /Name ten/, 'what they wrote is kept');
    refuse = null;
    await press('Share it');
    await game.getByText('It’s live!').waitFor();
    await press('See challenges');
    await game.locator('.task-game-challenge').first().waitFor();
    for (let i = 0; i < 3 && !await game.getByText('Name ten animals in ten seconds').count(); i++) await press('Show others');
    assert.equal(await game.getByText('Name ten animals in ten seconds').count(), 1);
    assert.deepEqual([...new Set(sent)], ['GET /api/challenge-ideas', 'POST /api/challenge-ideas']);
    await page.evaluate(() => localStorage.removeItem('jwt'));

    // ----- In the dark.
    await page.evaluate(() => window.siteTheme.set('dark'));
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await press('Close game');
    await game.waitFor({ state: 'detached' });
    await done();
    await catches.nth(3).waitFor();
    await page.waitForTimeout(1200);
    await shot('dark-offer');
    await party.waitFor({ state: 'detached' });
    for (const which of ['sudoku', 'trivia', 'words', 'challenge']) {
        await open(which);
        await shot(`dark-${which}`);
        await press('Close game');
        await game.waitFor({ state: 'detached' });
    }

    // ----- Off, and on again, here and in the settings.
    await open('trivia');
    const settings = () => page.evaluate(() => [...document.querySelectorAll('input[data-task-games]')].map(i => i.checked));
    await press('Don’t offer games');
    assert.deepEqual(await settings(), [false, false, false]);
    await press('Close game');
    await done();
    await party.waitFor();
    assert.equal(await hint.isVisible(), false, 'turned off: celebrated as before');
    await page.evaluate(() => document.querySelector('#account-task-games').click());
    assert.deepEqual(await settings(), [true, true, true]);
    await done();
    await hint.waitFor();
    await party.waitFor({ state: 'detached' });

    // ----- Less motion: they are simply there, still, and for longer.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await done();
    await catches.nth(3).waitFor();
    const places = () => catches.evaluateAll(all => all.map(b => { const r = b.getBoundingClientRect(); return [r.x, r.y]; }));
    const before = await places();
    await page.waitForTimeout(6000);
    assert.deepEqual(await places(), before);
    await party.waitFor({ state: 'detached' });

    // A move and clearing a Yes/Maybe RSVP both offer a fresh game.
    await done({ kind: 'task', how: 'moved' });
    await party.getByText('Task moved!').waitFor();
    await grab('number');
    await game.getByRole('heading', { name: 'Mini Sudoku' }).waitFor();
    await press('Close game');
    await done({ kind: 'rsvp', how: 'removed' });
    await grab('trivia');
    await game.locator('.is-trivia').waitFor();
    await press('Close game');

    // The plan switches work independently.
    await page.evaluate(() => {
        document.querySelector('[data-celebration-animations]').click();
        document.querySelector('[data-celebration-progress]').click();
    });
    await done();
    await catches.nth(3).waitFor();
    assert.equal(await party.locator('.plan-celebration-card').isVisible(), false);
    assert.equal(await party.locator('canvas').isVisible(), false);
    await grab('trivia');
    await game.locator('.is-trivia').waitFor();
    await press('Close game');

    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter(k => /game/i.test(k))), ['taskGames'], 'only the choice is kept');
    assert.deepEqual(errors, []);
    await context.close();
}

(async () => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const results = await Promise.allSettled([
        run(browser, { name: 'desktop', options: { viewport: { width: 1280, height: 900 } } }),
        run(browser, { name: 'mobile', options: { viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true } })
    ]);
    await browser.close();
    const failed = results.map((r, i) => r.status === 'rejected' ? `${['desktop', 'mobile'][i]}: ${r.reason.stack}` : null).filter(Boolean);
    if (failed.length) { console.error(failed.join('\n\n')); process.exit(1); }
    console.log('Passed catching and missing a game, the minute, all the games, suggesting a challenge, and turning it off (desktop and mobile).');
})();

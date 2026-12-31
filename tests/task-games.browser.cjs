// Run against Netlify dev (or any static server) on :8889. Nothing is read from or written to a live service.
// The game offered after a completed task: the offer, all three games by hand, and turning it off.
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
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (/^\/(api|\.netlify)\//.test(url.pathname)) { sent.push(url.pathname); return route.fulfill({ json: {} }); }
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(() => {
        document.getElementById('loading-message').hidden = true;
        document.documentElement.classList.remove('app-booting');
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        window.reached = [];
        for (const type of ['click', 'keydown', 'mousedown']) document.addEventListener(type, () => window.reached.push(type));
    });
    const done = what => page.evaluate(async w => { (await import('/utils/workDone.js')).workDone(w); }, { kind: 'task', how: 'completed', name: 'Book the boats', ...what });
    const party = page.locator('.plan-celebration');
    const play = page.locator('.plan-celebration-play');
    const game = page.locator('#task-game');
    const open = which => page.evaluate(async w => { (await import('/components/taskGame.js')).openTaskGame(w); }, which);
    const press = label => game.getByRole('button', { name: label, exact: true }).click();
    const fits = async () => assert.ok(await game.evaluate(e => { const b = e.getBoundingClientRect(); return e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1 && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; }), 'fits the screen');

    // ----- Only a completed task offers it, and ignoring it is enough.
    await done({ kind: 'chat', how: 'resolved' });
    await party.waitFor();
    assert.equal(await play.isVisible(), false);
    await done();
    await play.waitFor();
    await page.waitForTimeout(700);
    await shot('offer');
    assert.ok((await play.boundingBox()).height >= 44);
    await party.waitFor({ state: 'detached' });
    assert.equal(await game.count(), 0);

    // ----- Inside an open modal window it can still be pressed, and it outlives that window.
    await page.evaluate(() => { const d = document.createElement('dialog'); d.id = 'other'; d.innerHTML = '<input>'; d.addEventListener('close', () => d.remove()); document.body.append(d); d.showModal(); });
    await done();
    await play.waitFor();
    await page.evaluate(() => document.getElementById('other').close());
    await page.waitForFunction(() => document.querySelector('.plan-celebration')?.parentNode === document.body && document.querySelector('.plan-celebration').matches(':popover-open'));
    await page.evaluate(() => { const d = document.createElement('dialog'); d.id = 'other'; d.innerHTML = '<input>'; document.body.append(d); d.showModal(); });
    await done();
    await page.waitForTimeout(700);
    await page.evaluate(() => { window.reached = []; });
    await play.click();
    await game.waitFor();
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

    // ----- In the dark.
    await page.evaluate(() => window.siteTheme.set('dark'));
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await press('Done');
    for (const which of ['sudoku', 'trivia', 'words']) {
        await open(which);
        await shot(`dark-${which}`);
        await press('Close game');
        await game.waitFor({ state: 'detached' });
    }

    // ----- Off, and on again, here and in the settings.
    await open('trivia');
    const settings = () => page.evaluate(() => [...document.querySelectorAll('input[data-task-games]')].map(i => i.checked));
    await press('Don’t offer games');
    assert.deepEqual(await settings(), [false, false]);
    await press('Close game');
    await done();
    await party.waitFor();
    assert.equal(await play.isVisible(), false, 'turned off: celebrated as before');
    await page.evaluate(() => document.querySelector('#account-task-games').click());
    assert.deepEqual(await settings(), [true, true]);
    await done();
    await play.waitFor();

    assert.deepEqual(sent, [], 'nothing about a game is sent');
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
    console.log('Passed the game offer, all three games, and turning it off (desktop and mobile).');
})();

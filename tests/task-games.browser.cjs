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
    const played = { done: 4, posts: [], fail: 0 };
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (/^\/(api|\.netlify)\//.test(url.pathname)) { sent.push(`${route.request().method()} ${url.pathname}`);
            if (url.pathname === '/api/plan-games') {
                if (route.request().method() === 'POST') {
                    const body = route.request().postDataJSON();
                    if (played.fail-- > 0) return route.fulfill({ status: 503, json: { error: 'no' } });
                    if (!played.posts.some(({ id }) => id === body.id)) played.done += body.count;
                    played.posts.push(body);
                }
                return route.fulfill({ json: { done: played.done } });
            }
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
        import('/state.js').then(({ state }) => {
            window.appState = state;
            state.ui.activeShopId = 'rec00000000000001';
        });
        window.saves = 0;
        window.triggerSave = () => { window.saves++; };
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

    // ----- Whatever is finished offers it, archiving doesn't, and ignoring it is enough.
    await done({ kind: 'task', how: 'archived' });
    await party.waitFor();
    assert.equal(await hint.isVisible(), false);
    for (const what of [{ kind: 'chat', how: 'resolved' }, { kind: 'item', how: 'done' }, { kind: 'detail', how: 'settled' }, { kind: 'rsvp', how: 'settled' }]) {
        await done(what);
        await page.waitForFunction(() => document.querySelector('.plan-celebration-hint')?.hidden === false);
        await page.locator('.plan-celebration-stop').click();
        await page.locator('.plan-celebration-undo').waitFor();
    }
    await done();
    await catches.nth(3).waitFor();
    await page.waitForTimeout(250);
    await shot('flying');
    await page.waitForTimeout(900);
    await shot('offer');
    assert.deepEqual((await catches.evaluateAll(all => all.map(b => b.dataset.kind))).sort(), ['brain', 'number', 'person', 'word']);
    assert.ok(await catches.evaluateAll(all => all.every(b => !b.innerText.trim() && b.querySelector('svg') && b.getAttribute('aria-label'))), 'a glyph, named only for screen readers');
    const overlaps = await page.evaluate(() => {
        const boxes = [...document.querySelectorAll('.plan-celebration-catch button, .plan-celebration-card, .plan-celebration-stop')].map(e => e.getBoundingClientRect());
        const off = boxes.some(b => b.left < 0 || b.top < 0 || b.right > innerWidth || b.bottom > innerHeight);
        return off || boxes.some((a, i) => boxes.some((b, j) => i < j && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
    });
    assert.equal(overlaps, false, 'on the screen, apart from each other and the card');
    assert.ok((await catches.first().boundingBox()).height >= 80);
    // It covers three quarters of the screen, and what is behind it can't be pressed.
    const covered = await page.evaluate(() => {
        const canvas = document.querySelector('.plan-celebration canvas');
        const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
        let solid = 0, all = 0;
        for (let i = 3; i < data.length; i += 44) { all++; if (data[i] > 240) solid++; }
        return solid / all;
    });
    assert.ok(covered > 0.7 && covered < 0.85, `covers ${covered}`);
    await page.evaluate(() => { window.reached = []; });
    await page.mouse.click(await page.evaluate(() => innerWidth / 2), await page.evaluate(() => innerHeight / 2 + 60));
    assert.deepEqual(await page.evaluate(() => window.reached), []);
    await page.waitForFunction(() => document.querySelectorAll('.plan-celebration-catch button:not(:disabled)').length === 0);
    assert.equal(await party.count(), 1, 'missed: they are confetti again while the card is still there');
    await shot('missed');
    await party.waitFor({ state: 'detached' });
    assert.equal(await game.count(), 0);

    // ----- Stopped from the middle of the screen at once, and brought back.
    await done({ kind: 'rsvp', name: 'Boat day' });
    await party.getByText('RSVP recorded!').waitFor();
    const stop = page.locator('.plan-celebration-stop');
    const middle = await stop.boundingBox();
    assert.deepEqual(await page.evaluate(() => [innerWidth / 2, innerHeight / 2]), [middle.x + middle.width / 2, middle.y + middle.height / 2].map(Math.round));
    await stop.click();
    assert.equal(await party.count(), 0);
    await shot('undo');
    await page.getByRole('button', { name: 'Resume' }).click();
    await party.getByText('RSVP recorded!').waitFor();
    assert.equal(await page.locator('.plan-celebration-undo').count(), 0);
    await grab('brain');
    await game.locator('.is-trivia, .is-fib, .is-pairs').waitFor();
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
    assert.ok(['Mini Sudoku', 'Mini 2048', 'Make 24'].includes(await game.locator('h2').innerText()));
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

    const clock = game.locator('.task-game-timer');
    const swap = game.getByRole('button', { name: 'Try a different one' });
    const stopped = await clock.innerText();
    await page.waitForTimeout(1300);
    assert.equal(await clock.innerText(), stopped, 'the clock pauses when it is solved');
    assert.equal(await swap.isVisible(), false, 'Play another is there instead');

    // ----- Another is a different one. Trivia: one wrong, two right.
    await press('Play another');
    assert.notEqual(await game.locator('h2').innerText(), 'Mini Sudoku');
    // Swapped as often as they like, always for a different one, on the same clock.
    await later(20000);
    for (let i = 0; i < 6; i++) {
        const before = await game.locator('h2').innerText();
        await swap.click();
        assert.notEqual(await game.locator('h2').innerText(), before);
        await fits();
    }
    await shot('swap');
    const remaining = await clock.innerText();
    assert.match(remaining, /^0:([0-3]\d|40)$/, `it goes on with what was left: ${stopped}, then ${remaining}`);
    await later(41000);
    await page.locator('.task-game-status', { hasText: 'Time’s up' }).waitFor();
    assert.equal(await swap.isVisible(), false, 'no more once the time is up');
    assert.deepEqual(await game.locator('.task-game-actions button').allTextContents(), ['Finish anyway', 'Done']);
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

    // ----- Tiny crossword: tapped, typed, a mistake, and with hints.
    for (let i = 0; i < 40; i++) { // long clues and many letters fit too
        await open('crossword');
        await fits();
        await page.evaluate(() => document.getElementById('task-game').close());
        await game.waitFor({ state: 'detached' });
    }
    await open('crossword');
    const clues = () => page.evaluate(async () => (await import('/utils/taskGames.mjs')).CROSSWORD_WORDS);
    const list = await clues();
    const said = async () => (await game.locator('h3').innerText()).replace(/^\d (across|down): /, '');
    const wordFor = async () => list.find(([, clue]) => clue === said.text)[0];
    said.text = await said();
    await fits();
    for (const letter of await wordFor()) await game.locator('.task-game-letter', { hasText: letter }).click();
    // Squares that are already filled by a crossing word are skipped.
    const missing = async () => {
        const filled = await game.locator('.task-game-square.is-word').evaluateAll(all => all.map(square => square.lastChild?.nodeType === 3 ? square.lastChild.data : ''));
        return [...await wordFor()].filter((_, i) => !filled[i]).join('');
    };
    for (const [clue, how] of [[/^3 across/, 'type'], [/^1 down/, 'tap'], [/^2 down/, 'wrong']]) {
        assert.match(await game.locator('h3').innerText(), clue, 'on to the next word');
        said.text = await said();
        const letters = await missing();
        if (how === 'tap') { await shot('crossword'); for (const letter of letters) await game.locator('.task-game-letter', { hasText: letter }).click(); }
        else await page.keyboard.type(how === 'type' ? letters : letters.slice(0, -1) + (letters.at(-1) === 'x' ? 'y' : 'x'));
    }
    await game.getByText('something isn’t right').waitFor();
    await press('Hint');
    await game.getByText('Solved!').waitFor();
    await press('Play another');
    assert.ok(['Word scramble', 'Picture words'].includes(await game.locator('h2').innerText()), 'another one of the same kind');
    await press('Close game');

    // ----- Picture words and fact or fib.
    for (const [which, rounds, next] of [['rebus', 3, 'Next question'], ['fib', 5, 'Next one']]) {
        await open(which);
        await fits();
        for (let q = 0; q < rounds; q++) {
            const right = await page.evaluate(async ([w, text]) => {
                const { REBUS, FIBS } = await import('/utils/taskGames.mjs');
                return w === 'rebus' ? REBUS.find(r => r[0] === text)[1] : FIBS.find(f => f[0] === text)[1] ? 'Fact' : 'Fib';
            }, [which, await game.locator('h3').textContent()]);
            await press(right);
            if (q === 0) { await fits(); await shot(which); }
            if (q < rounds - 1) await press(next);
        }
        await game.getByText(`You got ${rounds} of ${rounds}`).waitFor();
        await press('Done');
    }

    // ----- Mini 2048: arrows, keys and a swipe; it ends one way or the other.
    await open('merge');
    await fits();
    const tiles = async () => (await game.locator('.task-game-tile').allTextContents()).join(',');
    const grew = tiles();
    const field = await game.locator('.task-game-tiles').boundingBox();
    for (const [dx, dy] of [[80, 0], [0, 80]]) {
        await page.mouse.move(field.x + 60, field.y + 60);
        await page.mouse.down();
        await page.mouse.move(field.x + 60 + dx, field.y + 60 + dy, { steps: 3 });
        await page.mouse.up();
    }
    assert.notEqual(await tiles(), await grew, 'a swipe moves them');
    const ways = ['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowDown'];
    await game.getByRole('button', { name: 'Slide left' }).click();
    for (let i = 0; i < 400 && !await game.getByRole('button', { name: 'Play another' }).count(); i++) await page.keyboard.press(i % 23 === 22 ? 'ArrowUp' : ways[i % 4]);
    assert.match(await game.locator('.task-game-status').innerText(), /64! Nicely done|No moves left/);
    await shot('merge');
    await press('Done');

    // ----- Make 24, by following the hints, with a step taken back.
    await open('make24');
    await fits();
    const made = game.locator('.task-game-make button');
    await made.nth(0).click();
    await game.getByRole('button', { name: 'plus', exact: true }).click();
    await made.nth(1).click();
    assert.equal(await made.count(), 3);
    await press('Undo');
    assert.equal(await made.count(), 4);
    for (let left = 4; left > 1; left--) {
        await press('Hint');
        if (left === 4) await shot('make24');
        const [, sign, second] = (await game.locator('.task-game-status').innerText()).match(/Try \S+ (\S) (\S+)\.$/);
        assert.ok(sign);
        const texts = await made.allTextContents();
        const pressed = await made.evaluateAll(all => all.findIndex(b => b.getAttribute('aria-pressed') === 'true'));
        await made.nth(texts.findIndex((text, i) => i !== pressed && text === second)).click();
    }
    await game.getByText('24! Nicely done.').waitFor();
    await press('Done');

    // ----- Find the pairs.
    await open('pairs');
    await fits();
    const cards = game.locator('.task-game-card');
    const where = new Map();
    for (let i = 0; i < 12; i++) {
        await cards.nth(i).click();
        const [, picture] = (await cards.nth(i).getAttribute('aria-label')).match(/: ([^,]+)/);
        where.set(picture, [...(where.get(picture) || []), i]);
    }
    await shot('pairs');
    for (const pair of where.values()) for (const i of pair) if (!/found/.test(await cards.nth(i).getAttribute('aria-label'))) await cards.nth(i).click();
    if (await game.getByText('All six pairs!').count() === 0) for (const pair of where.values()) for (const i of pair) if (!/found/.test(await cards.nth(i).getAttribute('aria-label'))) await cards.nth(i).click();
    await game.getByText('All six pairs!').waitFor();
    await press('Done');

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
    assert.equal(await game.getByRole('button', { name: 'Another challenge' }).count(), 0, 'the time is up');
    await press('Done');
    await open('challenge');
    await game.locator('.task-game-challenge').first().click();
    await later(20000);
    await swap.click();
    await game.getByText(/You have 0:(3\d|40) left/).waitFor();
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
    for (const which of ['sudoku', 'trivia', 'words', 'challenge', 'crossword', 'merge', 'make24', 'pairs']) {
        await open(which);
        await shot(`dark-${which}`);
        await press('Close game');
        await game.waitFor({ state: 'detached' });
    }

    // ----- The host's choice for everyone on the plan, from a game and from the settings.
    await open('trivia');
    assert.equal(await game.locator('.task-game-offer').isVisible(), false, 'no plan is open');
    await press('Close game');
    await page.evaluate(() => {
        Object.assign(window.appState.session, { id: 'recPlanA', user: { id: 'recMe', name: 'Me', isAuthenticated: true }, userProfiles: new Map(), loadedCollaborators: ['recMe'] });
        window.appState.planAccess = { planId: 'recPlanA', userId: 'recMe', role: 'owner', guests: [], members: [], shared: new Set() };
        window.dispatchEvent(new CustomEvent('plan-access-changed', { detail: {} }));
    });
    // ----- What is finished in time counts on the plan: each question, puzzle and challenge.
    const count = () => page.evaluate(async () => (await import('/utils/planGames.js')).planGameCount());
    const reaches = async total => { for (let i = 0; i < 40 && played.done !== total; i++) await page.waitForTimeout(100); assert.equal(played.done, total); };
    await page.evaluate(async () => (await import('/utils/planGames.js')).loadPlanGames());
    assert.equal(await count(), 4);
    await open('trivia');
    await game.locator('.task-game-choice').first().click();
    assert.equal(await count(), 5, 'at once, right or wrong');
    await press('Next question');
    await game.locator('.task-game-choice').first().click();
    await swap.click(); // what was answered still counts
    await press('Close game');
    await reaches(6);
    assert.equal(played.posts.length, 1, 'sent together');
    assert.deepEqual(Object.keys(played.posts[0]).sort(), ['count', 'id', 'sessionId'], 'only how many');
    await open('challenge');
    await game.locator('.task-game-challenge').first().click();
    await later(61000);
    played.fail = 1;
    await press('Yes, did it!');
    await game.getByText('1 done here for the plan').waitFor();
    await shot('counted');
    await fits();
    await press('Done');
    assert.equal(await count(), 7, 'kept while it could not be sent');
    await reaches(7);
    assert.equal(await count(), 7);
    await open('trivia');
    await later(61000);
    await press('Finish anyway');
    await game.locator('.task-game-choice').first().click();
    assert.equal(await count(), 7, 'not after the time is up');
    await press('Close game');
    played.done = 12; // someone else played
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('remote-plan-games')));
    for (let i = 0; i < 40 && await count() !== 12; i++) await page.waitForTimeout(50);
    assert.equal(await count(), 12);

    const kept = () => page.evaluate(() => window.appState.eventDetails.combined.get('_celebration'));
    const settings = () => page.evaluate(() => [...document.querySelectorAll('[data-celebration-settings]:not([hidden]) [data-celebration-key="games"]')].map(i => i.checked));
    await open('trivia');
    await press('Turn games off for this plan');
    assert.deepEqual(await settings(), [false, false], 'in the plan’s menu and under the plans');
    assert.deepEqual(await kept(), { games: false });
    assert.equal(await page.evaluate(() => window.saves), 1, 'saved with the plan');
    await press('Close game');
    await done();
    await party.waitFor();
    assert.equal(await hint.isVisible(), false, 'turned off: celebrated without them');
    await page.evaluate(() => document.querySelector('[data-celebration-key="games"]').click());
    assert.deepEqual(await settings(), [true, true]);
    // Without each person as a piece of the plan, an RSVP is celebrated without games.
    await page.evaluate(() => document.querySelector('[data-celebration-key="people"]').click());
    assert.deepEqual(await kept(), { people: false });
    await done({ kind: 'rsvp', how: 'completed' });
    await party.getByText('RSVP recorded!').waitFor();
    assert.equal(await hint.isVisible(), false);
    await done();
    await hint.waitFor();
    await page.evaluate(() => document.querySelector('[data-celebration-key="people"]').click());
    assert.deepEqual(await kept(), {});
    await page.evaluate(() => { const list = document.querySelector('[data-celebration-key="seconds"]'); list.value = '120'; list.dispatchEvent(new Event('change', { bubbles: true })); });
    assert.deepEqual(await kept(), { seconds: 120 });
    await done();
    await hint.getByText(/catch a 2-minute game/i).waitFor();
    await page.locator('.plan-celebration-stop').click();
    await open('trivia');
    assert.match(await game.locator('.task-game-timer').innerText(), /^(2:00|1:5\d)$/);
    await press('Close game');
    await page.evaluate(() => { const list = document.querySelector('[data-celebration-key="seconds"]'); list.value = '0'; list.dispatchEvent(new Event('change', { bubbles: true })); });
    await open('trivia');
    assert.equal(await game.locator('.task-game-timer').isVisible(), false, 'no time limit');
    await press('Close game');
    // A guest sees the host's choice and no controls.
    await page.evaluate(() => { window.appState.planAccess.role = 'guest'; window.dispatchEvent(new CustomEvent('plan-access-changed', { detail: {} })); });
    assert.deepEqual(await settings(), []);
    await open('trivia');
    assert.equal(await game.locator('.task-game-offer').isVisible(), false);
    await press('Close game');
    await page.evaluate(() => { window.appState.planAccess.role = 'owner'; window.dispatchEvent(new CustomEvent('plan-access-changed', { detail: {} })); });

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
    await game.locator('.is-sudoku, .is-merge, .is-make24').waitFor();
    await press('Close game');
    await done({ kind: 'rsvp', how: 'removed' });
    await grab('brain');
    await game.locator('.is-trivia, .is-fib, .is-pairs').waitFor();
    await press('Close game');

    // The plan switches work independently.
    await page.evaluate(() => {
        document.querySelector('[data-celebration-key="animations"]').click();
        document.querySelector('[data-celebration-key="progress"]').click();
    });
    await done();
    await catches.nth(3).waitFor();
    assert.equal(await party.locator('.plan-celebration-card').isVisible(), false);
    assert.equal(await party.locator('canvas').isVisible(), false);
    await grab('brain');
    await game.locator('.is-trivia, .is-fib, .is-pairs').waitFor();
    await press('Close game');

    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter(k => /game|celebration/i.test(k))), [], 'nothing is kept on the device');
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

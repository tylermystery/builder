// A quick game after a task, RSVP or anything else on a plan: words, numbers, something for the brain
// or an in-person challenge, against the clock. The plan's host chooses how long (celebrationSettings.js);
// that is for everything played until the window is closed, and a game can be swapped for another as
// often as people like. Each game, challenge or question finished in that time counts as something
// done on the plan (utils/planGames.js); how it went is not saved or sent. People can suggest a
// challenge for everyone at the store. It is downloaded when someone catches one of the buttons in
// the celebration (planCelebration.js). The puzzles are in utils/taskGames.mjs.
import { state } from '../state.js';
import { challengeRequest } from '../utils/challengeApi.js';
import { CHALLENGES, CHALLENGES_SHOWN, IDEA_MAX, checkIdea } from '../utils/challenges.mjs';
import {
    KINDS, nextGame, pickFresh, shuffle, makeSudoku, sudokuClashes, scramble, WORDS, TRIVIA, WORD_COUNT, TRIVIA_COUNT, makeCrossword, REBUS,
    MERGE_GOAL, mergeStart, addTile, slideTiles, canSlide, OPERATIONS, step24, make24, FIBS, FIB_COUNT, PAIR_COUNT, makePairs
} from '../utils/taskGames.mjs';
import { countGame, sendGames } from '../utils/planGames.js';
import { getPlanCompletion } from './presentation/completionStatus.js';
import { isPlanGuest } from '../utils/planAccess.js';
import { canChangeCelebration, gameSeconds, gamesOffered, gardenOn, setCelebration } from '../utils/celebrationSettings.js';

const TITLES = {
    words: 'Word scramble', crossword: 'Tiny crossword', rebus: 'Picture words', sudoku: 'Mini Sudoku', merge: 'Mini 2048', make24: 'Make 24',
    trivia: 'Quick trivia', fib: 'Fact or fib?', pairs: 'Find the pairs', challenge: 'In person'
};
const lastOf = new Map(); // until the page is closed: a different game of each kind, questions and words each time
const seen = { trivia: new Set(), rebus: new Set(), fib: new Set(), words: new Set(), challenges: new Set(), ideas: new Set() };
const ideas = new Map(); // what people suggested, by store
const LOW_SECONDS = 10;
const IDEAS_WAIT_MS = 1500; // the built-in challenges don't wait longer than this for the others

/** An element with attributes, text or children. */
function make(tag, attributes = {}, ...children) {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) if (value !== false) element.setAttribute(name, value === true ? '' : value);
    element.append(...children);
    return element;
}
const button = (text, attributes, onClick) => {
    const made = make('button', { type: 'button', ...attributes }, text);
    made.addEventListener('click', onClick);
    return made;
};

const signedIn = () => { try { return !!localStorage.getItem('jwt'); } catch { return false; } };
const storeInUse = () => state.ui?.activeShopId || state.session?.storeId || null;

/** The store's suggested challenges, or none when they can't be had in time. */
async function loadIdeas(storeId) {
    if (!storeId) return [];
    if (!ideas.has(storeId)) {
        const found = await challengeRequest(`?${new URLSearchParams({ storeId })}`, null, AbortSignal.timeout(IDEAS_WAIT_MS)).catch(() => null);
        if (!found) return []; // asked again next time
        ideas.set(storeId, found.ideas);
    }
    return ideas.get(storeId);
}

/** @param {'word'|'number'|'person'|'brain'|string} which a kind of game, or one game */
export function openTaskGame(which = null) {
    if (document.getElementById('task-game')) return;
    const dialog = make('dialog', { id: 'task-game', class: 'task-game', 'aria-labelledby': 'task-game-title' });
    const title = make('h2', { id: 'task-game-title', tabindex: '-1' });
    const timer = make('span', { class: 'task-game-timer', role: 'timer', 'aria-label': 'Time left', hidden: true });
    const swap = button('↻', { class: 'task-game-swap', title: 'Try a different one', 'aria-label': 'Try a different one', hidden: true }, () => play());
    const how = make('p', { class: 'task-game-how', id: 'task-game-how' });
    const board = make('div', { class: 'task-game-board' });
    const status = make('p', { class: 'task-game-status', role: 'status' });
    const actions = make('div', { class: 'task-game-actions' });
    const offer = make('p', { class: 'task-game-offer' });
    dialog.append(
        make('div', { class: 'task-game-head' }, title, timer, swap, button('×', { class: 'task-game-close', 'aria-label': 'Close game' }, () => dialog.close())),
        how, board, status, actions, offer);

    const games = KINDS[which] || Object.values(KINDS).find(kind => kind.includes(which)); // another one stays with the kind
    const planId = state.session?.id;
    const limit = gameSeconds() * 1000; // 0: no time limit
    let left = limit; // of everything played here
    let ends = 0;
    let over = false;
    let counted = 0;
    let onKey = null;
    let ticking = 0;
    const say = text => { status.textContent = text; };

    function showOffer() {
        offer.hidden = !canChangeCelebration(); // the host's choice, for everyone on the plan
        if (offer.hidden) return;
        const on = gamesOffered();
        offer.replaceChildren(on ? '' : 'Games are off for everyone on this plan. The ☰ menu has this setting too. ',
            button(on ? 'Turn games off for this plan' : 'Turn back on', {}, () => { setCelebration('games', !on); showOffer(); offer.querySelector('button').focus(); }));
    }

    const clockText = () => { const all = Math.ceil(left / 1000); return `${Math.floor(all / 60)}:${String(all % 60).padStart(2, '0')}`; };

    /** Pauses it: what is left is for the next game. */
    function stopClock() {
        if (ticking) left = Math.max(0, ends - Date.now());
        clearInterval(ticking);
        ticking = 0;
    }

    /** Goes on with what is left. Counted by the clock, so a phone that was put down for a challenge keeps time. */
    function startClock(onEnd = timeUp) {
        stopClock();
        if (!limit || over) return;
        ends = Date.now() + left;
        const show = () => {
            left = Math.max(0, ends - Date.now());
            timer.textContent = clockText();
            timer.classList.toggle('is-low', left <= LOW_SECONDS * 1000);
            if (left) return;
            stopClock();
            over = true;
            timer.hidden = swap.hidden = true;
            onEnd();
        };
        timer.hidden = false;
        ticking = setInterval(show, 250);
        show();
    }

    /** One more thing done on the plan, unless the time ran out before it was. */
    function count(inTime = !over) {
        if (inTime && countGame(planId)) counted++;
    }

    /** Everything stops where it is, until they choose to finish without the clock or to leave it. */
    function timeUp() {
        const held = { key: onKey, actions: [...actions.childNodes], said: status.textContent, focus: document.activeElement };
        onKey = null;
        board.inert = true;
        say('⏰ Time’s up!');
        const more = button('Finish anyway', {}, () => {
            board.inert = false;
            onKey = held.key;
            actions.replaceChildren(...held.actions);
            say(held.said);
            const back = dialog.contains(held.focus) && !held.focus.disabled && !held.focus.hidden ? held.focus : title;
            back.focus();
        });
        actions.replaceChildren(more, button('Done', { class: 'is-main' }, () => dialog.close()));
        more.focus();
    }

    /** The game bonus: a game won is one more turn in the plan's garden, for everyone. */
    function bonus() {
        if (!gardenOn() || !/^rec/.test(planId || '')) return [];
        const won = make('p', { class: 'task-game-bonus', role: 'status' }, '🎁 Game bonus: adding a garden turn…');
        import('../utils/planGarden.js').then(({ winBonus }) => winBonus(planId))
            .then(problem => { won.textContent = problem || '🎁 Game bonus: +1 garden turn for everyone!'; })
            .catch(error => { won.textContent = 'The garden turn couldn’t be added this time.'; console.warn('[Garden] Bonus not counted:', error?.message); });
        status.after(won);
        return [button('🌱 Garden', { 'aria-label': 'Tend the garden' }, () => {
            dialog.close();
            import('./garden/gardenPreview.js').then(({ openGarden }) => openGarden()).catch(error => console.warn('[Garden] Not opened:', error?.message));
        })];
    }

    /** `again` starts another with the time that is left. `won`: it earns the game bonus. */
    function finished(text, { again = 'Play another', won = !over } = {}) {
        stopClock();
        onKey = null;
        swap.hidden = true;
        say(text);
        if (counted) {
            const completion = isPlanGuest() ? null : getPlanCompletion().completion; // how far along it is, is the hosts' business
            how.textContent = `✅ ${counted} done here for the plan${completion?.total ? ` · ${completion.percent}% done` : ''}`;
        }
        const done = button('Done', { class: 'is-main', 'aria-describedby': counted ? 'task-game-how' : false }, () => dialog.close());
        actions.replaceChildren(...(over ? [] : [button(again, {}, () => play())]), ...(won ? bonus() : []), done);
        done.focus();
    }

    function play(game = nextGame(lastOf.get(games), games)) {
        lastOf.set(games, game);
        onKey = null;
        stopClock();
        board.inert = false;
        dialog.querySelector('.task-game-bonus')?.remove();
        swap.hidden = game === 'challenge'; // choosing one has its own button for others
        title.textContent = TITLES[game];
        say('');
        board.replaceChildren();
        actions.replaceChildren();
        board.className = `task-game-board is-${game}`;
        ({
            sudoku: playSudoku, merge: playMerge, make24: playMake24, words: playWords, crossword: playCrossword, rebus: playRebus,
            trivia: playTrivia, fib: playFib, pairs: playPairs, challenge: playChallenge
        })[game]();
        if (game !== 'challenge') startClock(); // a challenge starts it once one is picked
    }

    // ---- Mini Sudoku
    function playSudoku() {
        how.textContent = 'Put 1 to 4 once in every row, column and 2 by 2 box.';
        const { puzzle, solution } = makeSudoku();
        const grid = [...puzzle];
        let at = grid.indexOf(0);
        const cells = grid.map((_, cell) => button('', { class: `task-game-cell${puzzle[cell] ? ' is-given' : ''}` }, () => select(cell)));
        const numbers = make('div', { class: 'task-game-numbers', role: 'group', 'aria-label': 'Numbers' },
            ...[1, 2, 3, 4].map(value => button(String(value), {}, () => put(value))), button('Clear', {}, () => put(0)));
        board.append(make('div', { class: 'task-game-grid', role: 'group', 'aria-label': 'Sudoku' }, ...cells), numbers);

        function draw() {
            const clashes = sudokuClashes(grid);
            cells.forEach((element, cell) => {
                const clash = clashes.includes(cell);
                element.textContent = grid[cell] || '';
                element.tabIndex = cell === at ? 0 : -1;
                element.classList.toggle('is-selected', cell === at);
                element.classList.toggle('is-clash', clash);
                element.setAttribute('aria-label', `Row ${Math.floor(cell / 4) + 1}, column ${cell % 4 + 1}: ${grid[cell] || 'empty'}${puzzle[cell] ? ', fixed' : ''}${clash ? ', repeated' : ''}`);
                if (cell === at) element.setAttribute('aria-current', 'true'); else element.removeAttribute('aria-current');
            });
            return clashes;
        }
        function select(cell, focus = false) {
            at = cell;
            draw();
            if (focus) cells[cell].focus();
        }
        function put(value) {
            if (puzzle[at]) { say('That number is part of the puzzle. Pick an empty square.'); return; }
            grid[at] = value;
            const clashes = draw();
            say(clashes.length ? 'That number is there twice. Look for the marked squares.' : '');
            // One answer only, so a full grid without repeats is the answer.
            if (!clashes.length && !grid.includes(0)) {
                cells.concat([...numbers.children]).forEach(element => { element.disabled = true; });
                count();
                finished('🎉 Solved! Nicely done.');
            }
        }
        actions.append(button('Hint', {}, () => {
            const wrong = grid.findIndex((value, cell) => value && value !== solution[cell]);
            const cell = wrong >= 0 ? wrong : grid[at] ? grid.indexOf(0) : at;
            select(cell);
            put(solution[cell]);
        }));
        onKey = event => {
            const move = { ArrowLeft: at % 4 ? -1 : 0, ArrowRight: at % 4 < 3 ? 1 : 0, ArrowUp: at > 3 ? -4 : 0, ArrowDown: at < 12 ? 4 : 0 }[event.key];
            if (move !== undefined) select(at + move, true);
            else if (/^[1-4]$/.test(event.key)) put(Number(event.key));
            else if (['Backspace', 'Delete', '0'].includes(event.key)) put(0);
            else return;
            event.preventDefault();
        };
        select(at, true);
    }

    // ---- Quick trivia
    const playTrivia = () => playQuestions(pickFresh(TRIVIA, TRIVIA_COUNT, seen.trivia));
    const playRebus = () => playQuestions(pickFresh(REBUS, TRIVIA_COUNT, seen.rebus), { ask: 'What do the pictures say?' });
    const playFib = () => playQuestions(pickFresh(FIBS, FIB_COUNT, seen.fib).map(([statement, isTrue, why]) => [statement, isTrue ? 'Fact' : 'Fib', isTrue ? 'Fib' : 'Fact', why]), { fib: true });

    /** Questions with a right answer among several. */
    function playQuestions(questions, { ask: line = '', fib = false } = {}) {
        let right = 0;
        const ask = number => {
            const [question, answer, ...others] = questions[number];
            const why = fib ? others.pop() : '';
            const last = number === questions.length - 1;
            how.textContent = `${fib ? 'Statement' : 'Question'} ${number + 1} of ${questions.length}${line && `. ${line}`}`;
            say('');
            actions.replaceChildren();
            const heading = make('h3', { tabindex: '-1' }, question);
            const choices = (fib ? ['Fact', 'Fib'] : shuffle([answer, ...others])).map(text => button(text, { class: 'task-game-choice' }, event => {
                const correct = text === answer;
                if (correct) right++;
                count(); // answered, right or wrong
                choices.forEach(choice => {
                    choice.disabled = true;
                    if (choice.textContent === answer) choice.classList.add('is-right');
                });
                if (!correct) event.currentTarget.classList.add('is-wrong');
                const result = (correct ? '✓ Right!' : fib ? `✗ It’s a ${answer.toLowerCase()}.` : `✗ It’s ${answer}.`) + (why && ` ${why}`);
                if (last) { finished(`${result} You got ${right} of ${questions.length}${right === questions.length ? '. 🎉 Perfect!' : '.'}`, { won: !over && right * 2 >= questions.length }); return; }
                say(result);
                const next = button(fib ? 'Next one' : 'Next question', { class: 'is-main' }, () => ask(number + 1));
                actions.replaceChildren(next);
                next.focus();
            }));
            board.replaceChildren(heading, ...choices);
            heading.focus();
        };
        ask(0);
    }

    // ---- Word scramble
    function playWords() {
        const words = pickFresh(WORDS, WORD_COUNT, seen.words);
        const ask = number => {
            const [word, clue] = words[number];
            const letters = [...scramble(word)];
            let used = []; // which tile is in each place of the answer
            let solved = false;
            how.textContent = `Word ${number + 1} of ${words.length}. Tap or type the letters in order.`;
            say('');
            const heading = make('h3', { tabindex: '-1' }, clue);
            const answer = make('div', { class: 'task-game-answer', role: 'img' });
            const tiles = letters.map((letter, tile) => button(letter, { class: 'task-game-letter' }, () => add(tile)));
            const spelled = () => used.map(tile => letters[tile]).join('');
            const back = button('Undo', {}, () => { used.pop(); say(''); draw(); });
            const hint = button('Hint', {}, () => {
                // Keep what is right so far, then add the next letter.
                let good = 0;
                while (good < used.length && letters[used[good]] === word[good]) good++;
                used = used.slice(0, good);
                add(letters.findIndex((letter, tile) => letter === word[good] && !used.includes(tile)));
            });

            function draw() {
                answer.replaceChildren(...[...word].map((_, place) => make('span', {}, letters[used[place]] || '')));
                answer.setAttribute('aria-label', `Your answer: ${used.length ? spelled().toUpperCase().split('').join(' ') : 'empty'}, ${word.length} letters`);
                answer.classList.toggle('is-right', solved);
                tiles.forEach((element, tile) => { element.disabled = solved || used.includes(tile); });
                back.disabled = solved || !used.length;
                hint.disabled = solved;
            }
            function add(tile) {
                if (solved || tile < 0 || used.length === word.length) return;
                const focused = document.activeElement === tiles[tile];
                used.push(tile);
                solved = spelled() === word;
                draw();
                if (solved) {
                    onKey = null;
                    count();
                    if (number === words.length - 1) { finished('🎉 All three! Nicely done.'); return; }
                    say(`✓ ${word[0].toUpperCase()}${word.slice(1)}!`);
                    const next = button('Next word', { class: 'is-main' }, () => ask(number + 1));
                    actions.replaceChildren(next);
                    next.focus();
                    return;
                }
                say(used.length === word.length ? 'Not quite. Undo a letter or take a hint.' : '');
                if (focused) (tiles.find(element => !element.disabled) || back).focus(); // a used tile cannot keep the keyboard
            }
            onKey = event => {
                if (event.key === 'Backspace') { if (!back.disabled) back.click(); }
                else if (/^[a-z]$/i.test(event.key)) add(letters.findIndex((letter, tile) => letter === event.key.toLowerCase() && !used.includes(tile)));
                else return;
                event.preventDefault();
            };
            board.replaceChildren(heading, answer, make('div', { class: 'task-game-letters', role: 'group', 'aria-label': 'Letters' }, ...tiles));
            actions.replaceChildren(back, hint);
            draw();
            heading.focus();
        };
        ask(0);
    }

    // ---- Tiny crossword
    function playCrossword() {
        const { size, cells: solution, words } = makeCrossword();
        const grid = solution.map(letter => (letter ? '' : null));
        let word = words[0];
        let at = word.cells[0];
        let solved = false;
        how.textContent = 'Tap a square, then its letters.';
        const clue = make('h3', { tabindex: '-1', 'aria-live': 'polite' });
        const starts = new Map(words.map(({ number, cells }) => [cells[0], number]));
        const squares = solution.map((letter, cell) => (letter ? button('', { class: 'task-game-square' }, () => choose(cell)) : make('span', { 'aria-hidden': 'true' })));
        const letters = [...new Set(solution.filter(Boolean))].sort();
        const keys = make('div', { class: 'task-game-letters', role: 'group', 'aria-label': 'Letters' }, ...letters.map(letter => button(letter, { class: 'task-game-letter' }, () => put(letter))));
        const next = button('Next clue', {}, () => { word = words[(words.indexOf(word) + 1) % words.length]; at = word.cells.find(cell => !grid[cell]) ?? word.cells[0]; draw(); });
        const hint = button('Hint', {}, () => {
            if (grid[at] === solution[at]) choose(grid.findIndex((letter, cell) => letter !== solution[cell]));
            put(solution[at]);
        });

        function draw() {
            clue.textContent = `${word.number} ${word.down ? 'down' : 'across'}: ${word.clue}`;
            squares.forEach((square, cell) => {
                if (!solution[cell]) return;
                square.replaceChildren(...(starts.has(cell) ? [make('small', { 'aria-hidden': 'true' }, String(starts.get(cell)))] : []), grid[cell]);
                square.classList.toggle('is-word', word.cells.includes(cell));
                square.classList.toggle('is-selected', cell === at && !solved);
                square.classList.toggle('is-right', solved);
                square.tabIndex = cell === at ? 0 : -1;
                square.setAttribute('aria-label', `Row ${Math.floor(cell / size) + 1}, column ${cell % size + 1}: ${grid[cell] || 'empty'}`);
            });
        }
        /** Pressing the chosen square again turns to the other word through it. */
        function choose(cell) {
            const through = words.filter(({ cells }) => cells.includes(cell));
            word = cell === at ? through[(through.indexOf(word) + 1) % through.length] : through.includes(word) ? word : through[0];
            at = cell;
            draw();
        }
        function put(letter) {
            if (solved) return;
            grid[at] = letter;
            solved = grid.every((value, cell) => value === solution[cell]);
            if (!solved) {
                const full = !grid.includes('');
                say(full ? 'Every square is filled, but something isn’t right yet.' : '');
                // On to the word's next empty square, or to the next word once this one is right.
                const here = word.cells.indexOf(at);
                const empty = word.cells.find((cell, i) => i > here && !grid[cell]) ?? word.cells.find(cell => !grid[cell]);
                if (empty !== undefined) at = empty;
                else if (word.cells.every(cell => grid[cell] === solution[cell])) next.click();
            }
            draw();
            if (solved) {
                for (const element of [...keys.children, ...squares.filter(square => square.tagName === 'BUTTON')]) element.disabled = true;
                count();
                finished('🎉 Solved! Nicely done.');
            }
        }
        onKey = event => {
            const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -size, ArrowDown: size }[event.key];
            if (step) {
                const cell = at + step;
                if (!solution[cell] || (Math.abs(step) === 1 && Math.floor(cell / size) !== Math.floor(at / size))) return;
                word = words.find(entry => entry.down === (Math.abs(step) === size) && entry.cells.includes(cell)) || words.find(({ cells }) => cells.includes(cell));
                at = cell;
                draw();
                squares[at].focus();
            } else if (/^[a-z]$/i.test(event.key)) put(event.key.toLowerCase());
            else if (event.key === 'Backspace') {
                const here = word.cells.indexOf(at);
                if (!grid[at] && here > 0) at = word.cells[here - 1];
                grid[at] = '';
                say('');
                draw();
            } else return;
            event.preventDefault();
        };
        board.append(clue, make('div', { class: 'task-game-crossword', role: 'group', 'aria-label': 'Crossword' }, ...squares), keys);
        actions.append(next, hint);
        draw();
        clue.focus();
    }

    // ---- Mini 2048
    function playMerge() {
        how.textContent = `Swipe or use the arrows. Equal tiles join: make ${MERGE_GOAL}.`;
        let tiles = mergeStart();
        const cells = tiles.map(() => make('span', { class: 'task-game-tile' }));
        const grid = make('div', { class: 'task-game-tiles', role: 'img' }, ...cells);
        const ways = { ArrowLeft: ['left', '←'], ArrowUp: ['up', '↑'], ArrowDown: ['down', '↓'], ArrowRight: ['right', '→'] };
        const pad = make('div', { class: 'task-game-pad', role: 'group', 'aria-label': 'Slide the tiles' },
            ...Object.values(ways).map(([way, arrow]) => button(arrow, { 'aria-label': `Slide ${way}` }, () => slide(way))));
        const draw = () => {
            cells.forEach((cell, i) => { cell.textContent = tiles[i] || ''; cell.dataset.value = tiles[i]; });
            grid.setAttribute('aria-label', [0, 4, 8, 12].map((row, i) => `Row ${i + 1}: ${tiles.slice(row, row + 4).map(value => value || 'empty').join(', ')}`).join('. '));
        };
        const end = (text, won) => { [...pad.children].forEach(element => { element.disabled = true; }); count(); finished(text, { won: won && !over }); };
        function slide(way) {
            if (!onKey) return; // over, or out of time
            const next = slideTiles(tiles, way);
            if (next.every((value, i) => value === tiles[i])) { say('Nothing moves that way.'); return; }
            tiles = next;
            const best = Math.max(...tiles);
            if (best >= MERGE_GOAL) { draw(); end(`🎉 ${MERGE_GOAL}! Nicely done.`, true); return; }
            tiles = addTile(tiles);
            draw();
            say(`Best so far: ${best}`);
            if (!canSlide(tiles)) end(`No moves left. You got to ${best}.`, false);
        }
        onKey = event => {
            if (!ways[event.key]) return;
            event.preventDefault();
            slide(ways[event.key][0]);
        };
        let from = null;
        grid.addEventListener('pointerdown', event => { from = [event.clientX, event.clientY]; grid.setPointerCapture?.(event.pointerId); });
        grid.addEventListener('pointercancel', () => { from = null; });
        grid.addEventListener('pointerup', event => {
            if (!from) return;
            const [x, y] = [event.clientX - from[0], event.clientY - from[1]];
            from = null;
            if (Math.max(Math.abs(x), Math.abs(y)) < 20) return;
            slide(Math.abs(x) > Math.abs(y) ? (x > 0 ? 'right' : 'left') : (y > 0 ? 'down' : 'up'));
        });
        board.append(grid, pad);
        draw();
        pad.firstChild.focus();
    }

    // ---- Make 24
    function playMake24() {
        how.textContent = 'Tap a number, a sign and another number. Use all four to make 24.';
        const start = make24();
        let steps = [start];
        let first = null;
        let sign = null;
        const show = value => String(Number.isInteger(value) ? value : Math.round(value * 100) / 100);
        const numbers = make('div', { class: 'task-game-make', role: 'group', 'aria-label': 'Numbers' });
        const signs = Object.keys(OPERATIONS).map(text => button(text, { 'aria-label': { '+': 'plus', '−': 'minus', '×': 'times', '÷': 'divided by' }[text], 'aria-pressed': 'false' }, () => {
            if (first === null) { say('Start with a number.'); return; }
            sign = text;
            draw();
        }));
        const signRow = make('div', { class: 'task-game-signs', role: 'group', 'aria-label': 'Signs' }, ...signs);
        const back = button('Undo', {}, () => { steps.pop(); first = sign = null; say(''); draw(); });
        const hint = button('Hint', {}, () => {
            const step = step24(steps.at(-1), ['+', '−', '×']) || step24(steps.at(-1)); // without dividing, if it can be
            if (!step) { say('24 can’t be reached from here. Undo a step.'); return; }
            const now = steps.at(-1);
            first = step.a;
            sign = step.sign;
            draw();
            say(`Try ${show(now[step.a])} ${step.sign} ${show(now[step.b])}.`);
        });

        function draw(focus = null) {
            numbers.replaceChildren(...steps.at(-1).map((value, i) => button(show(value), { 'aria-pressed': String(i === first) }, () => press(i))));
            signs.forEach(element => element.setAttribute('aria-pressed', String(element.textContent === sign)));
            back.disabled = steps.length === 1;
            if (focus !== null) numbers.children[focus]?.focus();
        }
        function press(i) {
            const now = steps.at(-1);
            if (first === null || !sign || i === first) {
                first = i === first ? null : i;
                sign = null;
                draw(i);
                return;
            }
            const value = OPERATIONS[sign](now[first], now[i]);
            if (!Number.isFinite(value)) { say('Nothing can be divided by zero.'); return; }
            say(`${show(now[first])} ${sign} ${show(now[i])} = ${show(value)}`);
            steps.push([...now.filter((_, place) => place !== first && place !== i), value]);
            first = sign = null;
            const left = steps.at(-1);
            draw(left.length - 1);
            if (left.length > 1) return;
            if (Math.abs(value - 24) > 1e-6) { say(`That makes ${show(value)}. Undo and try another way.`); return; }
            [...numbers.children, ...signs].forEach(element => { element.disabled = true; });
            count();
            finished('🎉 24! Nicely done.');
        }
        board.append(numbers, signRow);
        actions.append(back, hint);
        draw(0);
    }

    // ---- Find the pairs
    function playPairs() {
        how.textContent = 'Turn over two at a time and find the six pairs.';
        const pictures = makePairs();
        const found = new Set();
        let up = [];
        const cards = pictures.map((_, i) => button('', { class: 'task-game-card' }, () => turn(i)));
        const draw = () => cards.forEach((card, i) => {
            const shown = up.includes(i) || found.has(i);
            card.textContent = shown ? pictures[i][0] : '';
            card.classList.toggle('is-up', shown);
            card.classList.toggle('is-right', found.has(i));
            card.setAttribute('aria-label', `Card ${i + 1}: ${shown ? pictures[i][1] : 'face down'}${found.has(i) ? ', found' : ''}`);
        });
        function turn(i) {
            if (found.has(i) || up.includes(i)) return;
            if (up.length === 2) up = []; // two that didn't match go back when the next is turned
            up.push(i);
            if (up.length === 2) {
                const match = pictures[up[0]] === pictures[up[1]];
                if (match) { up.forEach(card => found.add(card)); up = []; }
                say(match ? `✓ ${found.size / 2} of ${PAIR_COUNT} pairs` : 'Not a pair. Keep them in mind.');
            }
            draw();
            if (found.size === pictures.length) { cards.forEach(card => { card.disabled = true; }); count(); finished('🎉 All six pairs! Nicely done.'); }
        }
        board.append(make('div', { class: 'task-game-cards', role: 'group', 'aria-label': 'Cards' }, ...cards));
        draw();
        cards[0].focus();
    }

    // ---- In-person challenge
    async function playChallenge() {
        how.textContent = 'Finding challenges…';
        title.focus();
        const storeId = storeInUse();
        const suggested = await loadIdeas(storeId);
        if (!dialog.isConnected) return;
        const pick = () => {
            stopClock();
            swap.hidden = true;
            how.textContent = !limit ? 'Pick one and take your time.' : left === limit ? 'Pick one. Your time starts when you do.' : `Pick one. You have ${clockText()} left.`;
            say('');
            const some = suggested.length ? pickFresh(suggested, 1, seen.ideas) : [];
            const offered = [...pickFresh(CHALLENGES, CHALLENGES_SHOWN - some.length, seen.challenges), ...some.map(({ text }) => [text, ''])];
            board.replaceChildren(...offered.map(challenge => button('', { class: 'task-game-choice task-game-challenge' }, () => go(challenge))),
                button('💡 Suggest a challenge', { class: 'task-game-choice task-game-suggest' }, suggest));
            offered.forEach(([name, what], i) => board.children[i].append(make('span', {}, name), make('small', {}, what || 'Suggested by someone here')));
            actions.replaceChildren(button('Show others', {}, () => { pick(); board.firstChild.focus(); }));
        };
        function go([name, what]) {
            how.textContent = 'Put the screen down and go!';
            say('');
            const heading = make('h3', { tabindex: '-1' }, name);
            board.replaceChildren(heading, ...(what ? [make('p', {}, what)] : []));
            const did = () => { count(true); finished('🎉 You did it! Nicely done.', { again: 'Another challenge', won: true }); }; // also said once the time is up
            swap.hidden = false;
            actions.replaceChildren(button('Did it!', { class: 'is-main' }, did));
            heading.focus();
            startClock(() => {
                say('⏰ Time’s up! Did you do it?');
                const yes = button('Yes, did it!', { class: 'is-main' }, did);
                actions.replaceChildren(button('Not this time', {}, () => finished('Good try. There’s always the next one.', { again: 'Another challenge', won: false })), yes);
                yes.focus();
            });
        }
        function suggest() {
            say('');
            const back = button('Back', {}, () => { pick(); board.firstChild.focus(); });
            if (!storeId || !signedIn()) {
                how.textContent = storeId ? 'Sign in to suggest a challenge for everyone here.' : 'Open a store first, then suggest a challenge for it.';
                board.replaceChildren();
                const signIn = button('Sign in', { class: 'is-main' }, () => {
                    dialog.close();
                    import('../auth.js').then(({ showUserModal }) => showUserModal()).catch(error => console.error('Could not open sign-in:', error));
                });
                actions.replaceChildren(back, ...(storeId ? [signIn] : []));
                actions.lastChild.focus();
                return;
            }
            how.textContent = 'What should people try in person?';
            const text = make('textarea', { id: 'task-game-idea', rows: '3', maxlength: String(IDEA_MAX), 'aria-describedby': 'task-game-idea-note' });
            text.addEventListener('input', () => say(''));
            const send = button('Share it', { class: 'is-main' }, async () => {
                const checked = checkIdea(text.value);
                if (checked.error) { say(checked.error); text.focus(); return; }
                send.disabled = back.disabled = text.readOnly = true;
                say('Sharing…');
                try {
                    const { idea } = await challengeRequest('', { storeId, action: 'suggest', text: checked.text });
                    ideas.set(storeId, [...(ideas.get(storeId) || suggested), idea]);
                    if (!dialog.isConnected) return;
                    board.replaceChildren(make('h3', {}, idea.text));
                    finished('🎉 It’s live! Others can try it now.', { again: 'See challenges', won: false });
                } catch (error) {
                    send.disabled = back.disabled = text.readOnly = false;
                    say(error.status === 401 ? 'Your sign-in has ended. Sign in again to share it.' : error.message);
                    text.focus();
                }
            });
            board.replaceChildren(make('label', { for: 'task-game-idea' }, 'Your challenge'), text,
                make('small', { id: 'task-game-idea-note' }, 'Everyone at this store sees it right away. Only its publishers see your name.'));
            actions.replaceChildren(back, send);
            text.focus();
        }
        pick();
        board.firstChild.focus();
    }

    // Nothing pressed here reaches the plan underneath.
    dialog.addEventListener('keydown', event => {
        event.stopPropagation();
        if (!event.ctrlKey && !event.metaKey && !event.altKey) onKey?.(event);
    });
    dialog.addEventListener('click', event => event.stopPropagation());
    dialog.addEventListener('close', () => { stopClock(); sendGames(); dialog.remove(); }, { once: true });
    document.body.append(dialog);
    showOffer();
    dialog.showModal();
    play(KINDS[which] || !which ? undefined : which);
}

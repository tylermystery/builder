// A quick game after a task is completed: a mini Sudoku, three trivia questions or three
// scrambled words. Only for fun: no result is saved or sent. It is downloaded when someone
// presses Play in the celebration (planCelebration.js). The puzzles are in utils/taskGames.mjs.
import { nextGame, pickFresh, shuffle, makeSudoku, sudokuClashes, scramble, WORDS, TRIVIA, WORD_COUNT, TRIVIA_COUNT } from '../utils/taskGames.mjs';
import { gamesOffered, offerGames } from '../utils/taskGameChoice.js';

const TITLES = { sudoku: 'Mini Sudoku', trivia: 'Quick trivia', words: 'Word scramble' };
let lastGame = null; // until the page is closed: a different game, questions and words each time
const seen = { trivia: new Set(), words: new Set() };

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

export function openTaskGame(which = null) {
    if (document.getElementById('task-game')) return;
    const dialog = make('dialog', { id: 'task-game', class: 'task-game', 'aria-labelledby': 'task-game-title' });
    const title = make('h2', { id: 'task-game-title', tabindex: '-1' });
    const how = make('p', { class: 'task-game-how' });
    const board = make('div', { class: 'task-game-board' });
    const status = make('p', { class: 'task-game-status', role: 'status' });
    const actions = make('div', { class: 'task-game-actions' });
    const offer = make('p', { class: 'task-game-offer' });
    dialog.append(
        make('div', { class: 'task-game-head' }, title, button('×', { class: 'task-game-close', 'aria-label': 'Close game' }, () => dialog.close())),
        how, board, status, actions, offer);

    let onKey = null;
    const say = text => { status.textContent = text; };

    function showOffer() {
        const on = gamesOffered();
        offer.replaceChildren(on ? '' : 'Games are off. You can also turn them on under your plans or in Account. ',
            button(on ? 'Don’t offer games' : 'Turn back on', {}, () => { offerGames(!on); showOffer(); offer.querySelector('button').focus(); }));
    }

    function finished(text) {
        onKey = null;
        say(text);
        const done = button('Done', { class: 'is-main' }, () => dialog.close());
        actions.replaceChildren(button('Play another', {}, () => play()), done);
        done.focus();
    }

    function play(game = nextGame(lastGame)) {
        lastGame = game;
        onKey = null;
        title.textContent = TITLES[game];
        say('');
        board.replaceChildren();
        actions.replaceChildren();
        board.className = `task-game-board is-${game}`;
        ({ sudoku: playSudoku, trivia: playTrivia, words: playWords })[game]();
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
    function playTrivia() {
        const questions = pickFresh(TRIVIA, TRIVIA_COUNT, seen.trivia);
        let right = 0;
        const ask = number => {
            const [question, answer, ...others] = questions[number];
            const last = number === questions.length - 1;
            how.textContent = `Question ${number + 1} of ${questions.length}`;
            say('');
            actions.replaceChildren();
            const heading = make('h3', { tabindex: '-1' }, question);
            const choices = shuffle([answer, ...others]).map(text => button(text, { class: 'task-game-choice' }, event => {
                const correct = text === answer;
                if (correct) right++;
                choices.forEach(choice => {
                    choice.disabled = true;
                    if (choice.textContent === answer) choice.classList.add('is-right');
                });
                if (!correct) event.currentTarget.classList.add('is-wrong');
                const result = correct ? '✓ Right!' : `✗ It’s ${answer}.`;
                if (last) { finished(`${result} You got ${right} of ${questions.length}${right === questions.length ? '. 🎉 Perfect!' : '.'}`); return; }
                say(result);
                const next = button('Next question', { class: 'is-main' }, () => ask(number + 1));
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

    // Nothing pressed here reaches the plan underneath.
    dialog.addEventListener('keydown', event => {
        event.stopPropagation();
        if (!event.ctrlKey && !event.metaKey && !event.altKey) onKey?.(event);
    });
    dialog.addEventListener('click', event => event.stopPropagation());
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    showOffer();
    dialog.showModal();
    play(which || undefined);
}

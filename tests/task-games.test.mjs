import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CROSSWORD_WORDS, FIBS, GAMES, KINDS, OPERATIONS, PAIR_COUNT, PAIR_PICTURES, REBUS, SUDOKU_GIVENS, TRIVIA, WORDS, addTile, canSlide, countSolutions,
    make24, makeCrossword, makePairs, makeSudoku, mergeStart, nextGame, pickFresh, scramble, slideTiles, step24, sudokuClashes
} from '../utils/taskGames.mjs';

test('every mini Sudoku has seven numbers and exactly one answer', () => {
    for (let i = 0; i < 300; i++) {
        const { puzzle, solution } = makeSudoku();
        assert.equal(puzzle.filter(Boolean).length, SUDOKU_GIVENS);
        assert.equal(countSolutions(puzzle, 5), 1);
        assert.ok(solution.every(value => value >= 1 && value <= 4));
        assert.deepEqual(sudokuClashes(solution), []);
        assert.ok(puzzle.every((value, cell) => !value || value === solution[cell]));
    }
});

test('a repeated number is found in its row, column and box', () => {
    const grid = (...cells) => { const g = Array(16).fill(0); cells.forEach(c => { g[c] = 1; }); return g; };
    assert.deepEqual(sudokuClashes(grid(0, 3)), [0, 3]);
    assert.deepEqual(sudokuClashes(grid(1, 13)), [1, 13]);
    assert.deepEqual(sudokuClashes(grid(10, 15)), [10, 15]);
    assert.deepEqual(sudokuClashes(grid(0, 6)), []);
});

test('the same game never comes up twice in a row', () => {
    for (const last of GAMES) for (let i = 0; i < 50; i++) assert.notEqual(nextGame(last), last);
    assert.ok(GAMES.includes(nextGame()));
});

test('each kind has three games of its own and picks among all of them, never the last one again', () => {
    assert.deepEqual(Object.keys(KINDS), ['word', 'number', 'person', 'brain']);
    for (const kind of ['word', 'number', 'brain']) {
        assert.equal(KINDS[kind].length, 3);
        assert.deepEqual(new Set(Array.from({ length: 200 }, () => nextGame(null, KINDS[kind]))), new Set(KINDS[kind]));
        for (const last of KINDS[kind]) for (let i = 0; i < 50; i++) assert.notEqual(nextGame(last, KINDS[kind]), last);
    }
    assert.equal(new Set(GAMES).size, 9, 'no game is in two kinds');
    assert.equal(nextGame('challenge', KINDS.person), 'challenge', 'a single one repeats');
});

test('every tiny crossword has two words across and two down that agree where they cross', () => {
    const made = new Set();
    for (let i = 0; i < 300; i++) {
        const { cells, words } = makeCrossword();
        assert.equal(new Set(words.map(({ word }) => word)).size, 4);
        assert.deepEqual(words.map(({ down }) => down), [false, false, true, true]);
        for (const { word, cells: where } of words) assert.equal(where.map(cell => cells[cell]).join(''), word);
        for (const { cells: where } of words) assert.equal(where.filter(cell => words.filter(other => other.cells.includes(cell)).length === 2).length, 2, 'each crosses two');
        // Read off the finished squares, there are no other words than those with a clue.
        const runs = lines => lines.flatMap(line => line.map(cell => cells[cell] || ' ').join('').split(' ')).filter(run => run.length > 1);
        const rows = [0, 1, 2, 3, 4].map(r => [0, 1, 2, 3, 4].map(c => r * 5 + c));
        const columns = [0, 1, 2, 3, 4].map(c => [0, 1, 2, 3, 4].map(r => r * 5 + c));
        assert.deepEqual([...runs(rows), ...runs(columns)].sort(), words.map(({ word }) => word).sort());
        made.add(words.map(({ word }) => word).join());
    }
    assert.ok(made.size > 100, `${made.size} different ones`);
    for (const [word, clue] of CROSSWORD_WORDS) {
        assert.match(word, /^[a-z]{4,5}$/);
        assert.ok(!clue.toLowerCase().includes(word), word);
    }
    assert.equal(new Set(CROSSWORD_WORDS.map(([word]) => word)).size, CROSSWORD_WORDS.length);
});

test('2048 tiles slide and join once each', () => {
    const row = (...values) => [...values, ...Array(12).fill(0)];
    assert.deepEqual(slideTiles(row(2, 2, 2, 2), 'left'), row(4, 4, 0, 0));
    assert.deepEqual(slideTiles(row(2, 2, 4, 0), 'right'), row(0, 0, 4, 4));
    assert.deepEqual(slideTiles(row(4, 0, 0, 2), 'down').slice(12), [4, 0, 0, 2]);
    assert.deepEqual(slideTiles([2, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'up')[0], 4);
    assert.equal(mergeStart().filter(Boolean).length, 2);
    const full = [2, 4, 2, 4, 4, 2, 4, 2, 2, 4, 2, 4, 4, 2, 4, 2];
    assert.equal(canSlide(full), false);
    assert.deepEqual(addTile(full), full);
    assert.equal(canSlide([4, ...full.slice(1)]), true);
});

test('four numbers always make 24, and the hints lead there', () => {
    for (let i = 0; i < 200; i++) {
        let numbers = make24();
        assert.ok(numbers.length === 4 && numbers.every(value => value >= 1 && value <= 9));
        while (numbers.length > 1) {
            const { a, b, sign } = step24(numbers);
            numbers = [...numbers.filter((_, place) => place !== a && place !== b), OPERATIONS[sign](numbers[a], numbers[b])];
        }
        assert.ok(Math.abs(numbers[0] - 24) < 1e-6);
    }
    assert.equal(step24([1, 1, 1, 1]), null);
});

test('pairs, picture words and facts are well formed', () => {
    const pairs = makePairs();
    assert.equal(pairs.length, PAIR_COUNT * 2);
    assert.ok(pairs.every(picture => pairs.filter(other => other === picture).length === 2));
    assert.equal(new Set(PAIR_PICTURES.map(([picture]) => picture)).size, PAIR_PICTURES.length);
    for (const [pictures, ...answers] of REBUS) assert.equal(new Set(answers).size, 4, pictures);
    for (const [statement, isTrue, why] of FIBS) assert.ok(statement.endsWith('.') && typeof isTrue === 'boolean' && why);
    assert.ok(FIBS.filter(([, isTrue]) => isTrue).length > 8 && FIBS.filter(([, isTrue]) => !isTrue).length > 8);
});

test('questions and words do not repeat until most have been used', () => {
    const seen = new Set();
    const shown = Array.from({ length: Math.floor(TRIVIA.length / 3) }, () => pickFresh(TRIVIA, 3, seen)).flat();
    assert.equal(new Set(shown).size, shown.length);
    assert.equal(pickFresh(TRIVIA, 3, seen).length, 3, 'then it starts again');
});

test('the questions and words are well formed', () => {
    for (const [question, ...answers] of TRIVIA) {
        assert.match(question, /\?$/);
        assert.equal(new Set(answers).size, 4, question);
    }
    assert.equal(new Set(TRIVIA.map(([question]) => question)).size, TRIVIA.length);
    const spelled = WORDS.map(([word]) => [...word].sort().join(''));
    assert.equal(new Set(spelled).size, WORDS.length);
    for (const [word, clue] of WORDS) {
        assert.match(word, /^[a-z]{6,8}$/);
        assert.ok(clue && !clue.toLowerCase().includes(word));
        const mixed = scramble(word);
        assert.notEqual(mixed, word);
        assert.deepEqual([...mixed].sort(), [...word].sort());
    }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { GAMES, KINDS, SUDOKU_GIVENS, TRIVIA, WORDS, countSolutions, makeSudoku, nextGame, pickFresh, scramble, sudokuClashes } from '../utils/taskGames.mjs';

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

test('each kind has its own games, and one with a single game repeats it', () => {
    assert.deepEqual(Object.keys(KINDS), ['word', 'number', 'person', 'trivia']);
    assert.equal(nextGame('words', KINDS.word), 'trivia');
    assert.equal(nextGame('sudoku', KINDS.number), 'sudoku');
    assert.equal(nextGame('trivia', KINDS.person), 'challenge');
    assert.equal(nextGame('trivia', KINDS.trivia), 'trivia');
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

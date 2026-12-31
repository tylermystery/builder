// The puzzles offered after a task: how each one is made and checked. No page code here;
// components/taskGame.js draws them. Each is sized to take an adult about a minute.

export const GAMES = ['sudoku', 'trivia', 'words'];
/** What can be caught in the celebration, and the games behind each. In person is a challenge away from the screen. */
export const KINDS = { word: ['words', 'trivia'], number: ['sudoku'], person: ['challenge'], trivia: ['trivia'] };
export const ROUND_SECONDS = 60;
export const SUDOKU_GIVENS = 7;
export const TRIVIA_COUNT = 3;
export const WORD_COUNT = 3;

/** A shuffled copy. */
export function shuffle(list, random = Math.random) {
    const mixed = [...list];
    for (let i = mixed.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [mixed[i], mixed[j]] = [mixed[j], mixed[i]];
    }
    return mixed;
}

/** Any of the games but the last one played, unless it is the only one. */
export function nextGame(last = null, games = GAMES, random = Math.random) {
    return shuffle(games.filter(game => game !== last), random)[0] || games[0];
}

/** `count` entries, leaving out those already seen until there are too few left. `seen` is updated. */
export function pickFresh(list, count, seen, random = Math.random) {
    let fresh = list.filter(entry => !seen.has(entry));
    if (fresh.length < count) {
        seen.clear();
        fresh = list;
    }
    const picked = shuffle(fresh, random).slice(0, count);
    picked.forEach(entry => seen.add(entry));
    return picked;
}

// ---- Mini Sudoku: 4 by 4, numbers 1 to 4. Cells run left to right, top to bottom; 0 is empty.

const boxOf = cell => Math.floor(cell / 8) * 2 + Math.floor((cell % 4) / 2);
/** The cells sharing a row, column or box with each cell. */
const PEERS = Array.from({ length: 16 }, (_, a) => Array.from({ length: 16 }, (_, b) => b)
    .filter(b => b !== a && (a % 4 === b % 4 || Math.floor(a / 4) === Math.floor(b / 4) || boxOf(a) === boxOf(b))));

/** How many ways a grid can be filled in, counting no further than `limit`. */
export function countSolutions(grid, limit = 2) {
    const cell = grid.indexOf(0);
    if (cell < 0) return 1;
    let found = 0;
    for (let value = 1; value <= 4 && found < limit; value++) {
        if (PEERS[cell].some(peer => grid[peer] === value)) continue;
        const next = [...grid];
        next[cell] = value;
        found += countSolutions(next, limit - found);
    }
    return found;
}

/** Cells whose number is repeated in their row, column or box. */
export function sudokuClashes(grid) {
    return grid.map((value, cell) => cell).filter(cell => grid[cell] && PEERS[cell].some(peer => grid[peer] === grid[cell]));
}

function solvedGrid(random) {
    const fill = grid => {
        const cell = grid.indexOf(0);
        if (cell < 0) return grid;
        for (const value of shuffle([1, 2, 3, 4], random)) {
            if (PEERS[cell].some(peer => grid[peer] === value)) continue;
            const next = [...grid];
            next[cell] = value;
            const full = fill(next);
            if (full) return full;
        }
        return null;
    };
    return fill(Array(16).fill(0));
}

/** @returns {{ puzzle: number[], solution: number[] }} a puzzle with exactly one answer */
export function makeSudoku(random = Math.random) {
    for (;;) {
        const solution = solvedGrid(random);
        const puzzle = [...solution];
        let givens = 16;
        for (const cell of shuffle([...puzzle.keys()], random)) {
            if (givens === SUDOKU_GIVENS) break;
            puzzle[cell] = 0;
            if (countSolutions(puzzle) === 1) givens--;
            else puzzle[cell] = solution[cell];
        }
        if (givens === SUDOKU_GIVENS) return { puzzle, solution };
    }
}

// ---- Word scramble

/** The letters of a word in another order. */
export function scramble(word, random = Math.random) {
    let mixed;
    do mixed = shuffle(word, random).join(''); while (mixed === word);
    return mixed;
}

/** Words with one common answer, and a clue for each. */
export const WORDS = [
    ['confetti', 'Little bits of paper thrown at a party'], ['picnic', 'A meal on a blanket'],
    ['balloon', 'It floats, until it pops'], ['karaoke', 'Everyone gets a turn at the microphone'],
    ['costume', 'What you wear to be someone else'], ['lantern', 'A light you can carry'],
    ['popcorn', 'A snack for the movies'], ['bonfire', 'Everyone gathers round it at night'],
    ['birthday', 'It comes once a year'], ['cupcake', 'A small treat with frosting'],
    ['treasure', 'X marks the spot'], ['carnival', 'Rides, games and parades'],
    ['trophy', 'The winner takes it home'], ['festival', 'Music and food for a whole weekend'],
    ['champion', 'The one who beat everyone'], ['surprise', 'Hide, then jump out and shout it'],
    ['barbecue', 'Cooking outdoors over coals'], ['playlist', 'Songs in an order you chose'],
    ['sandwich', 'Lunch between two slices'], ['lemonade', 'A sour fruit makes this sweet drink'],
    ['mystery', 'Something for a detective to solve'], ['magician', 'Pulls a rabbit from a hat'],
    ['souvenir', 'Something to remember a trip by'], ['hammock', 'A bed between two trees'],
    ['fountain', 'Water leaps up from it'], ['umbrella', 'You hope you won’t need it'],
    ['pancake', 'Flipped in a pan for breakfast'], ['musician', 'Plays for the crowd']
];

// ---- Trivia: [question, right answer, three wrong ones]. Only facts that will not change.

export const TRIVIA = [
    ['Which country did pizza Margherita come from?', 'Italy', 'Greece', 'Spain', 'France'],
    ['What is the main ingredient in guacamole?', 'Avocado', 'Cucumber', 'Green pepper', 'Peas'],
    ['What is hummus mostly made from?', 'Chickpeas', 'Lentils', 'White beans', 'Potatoes'],
    ['Which nut is used to make marzipan?', 'Almond', 'Walnut', 'Cashew', 'Pecan'],
    ['Which spice comes from a crocus flower?', 'Saffron', 'Turmeric', 'Paprika', 'Cumin'],
    ['What do you call a dried plum?', 'Prune', 'Raisin', 'Date', 'Fig'],
    ['Which country did sushi as we know it come from?', 'Japan', 'Vietnam', 'Thailand', 'Mongolia'],
    ['How many strings does a standard violin have?', '4', '5', '6', '8'],
    ['How many keys are on a standard piano?', '88', '76', '92', '100'],
    ['Which family of instruments does the trumpet belong to?', 'Brass', 'Woodwind', 'Strings', 'Percussion'],
    ['Which band recorded “Hey Jude”?', 'The Beatles', 'Queen', 'ABBA', 'The Rolling Stones'],
    ['Which band recorded “Dancing Queen”?', 'ABBA', 'Queen', 'Blondie', 'Bee Gees'],
    ['In which city is the Eiffel Tower?', 'Paris', 'Lyon', 'Brussels', 'Rome'],
    ['What is the capital of Australia?', 'Canberra', 'Sydney', 'Melbourne', 'Perth'],
    ['What is the capital of Canada?', 'Ottawa', 'Toronto', 'Montreal', 'Vancouver'],
    ['In which country is Machu Picchu?', 'Peru', 'Mexico', 'Chile', 'Bolivia'],
    ['Which is the largest ocean on Earth?', 'Pacific', 'Atlantic', 'Indian', 'Arctic'],
    ['Which US state is made up entirely of islands?', 'Hawaii', 'Florida', 'Alaska', 'Rhode Island'],
    ['Which country gave the Statue of Liberty to the United States?', 'France', 'Italy', 'Spain', 'Germany'],
    ['Which planet is known as the Red Planet?', 'Mars', 'Venus', 'Jupiter', 'Mercury'],
    ['Which planet is closest to the Sun?', 'Mercury', 'Venus', 'Earth', 'Mars'],
    ['How many hearts does an octopus have?', '3', '1', '2', '8'],
    ['How many legs does a spider have?', '8', '6', '10', '12'],
    ['Which is the tallest animal alive?', 'Giraffe', 'Elephant', 'Ostrich', 'Camel'],
    ['What is a group of lions called?', 'A pride', 'A pack', 'A herd', 'A flock'],
    ['What is a baby kangaroo called?', 'A joey', 'A kit', 'A cub', 'A calf'],
    ['How many sides does a hexagon have?', '6', '5', '7', '8'],
    ['How many cards are in a standard deck, without jokers?', '52', '48', '50', '54'],
    ['How many squares are on a chessboard?', '64', '49', '81', '100'],
    ['Which chess piece can only move diagonally?', 'Bishop', 'Rook', 'Knight', 'King'],
    ['What do the opposite faces of a standard die add up to?', '7', '6', '8', '9'],
    ['How many pins do you start with in ten-pin bowling?', '10', '9', '12', '15'],
    ['In golf, what is one stroke under par called?', 'A birdie', 'An eagle', 'A bogey', 'An albatross'],
    ['How many rings are on the Olympic flag?', '5', '4', '6', '7'],
    ['What is a perfect score in a game of ten-pin bowling?', '300', '100', '200', '500'],
    ['Which anniversary is known as golden?', '50th', '25th', '40th', '60th'],
    ['Which anniversary is known as silver?', '25th', '10th', '20th', '50th'],
    ['On which date is Halloween?', 'October 31', 'October 30', 'November 1', 'November 5'],
    ['Who painted the Mona Lisa?', 'Leonardo da Vinci', 'Michelangelo', 'Raphael', 'Claude Monet'],
    ['Who wrote “Romeo and Juliet”?', 'William Shakespeare', 'Charles Dickens', 'Jane Austen', 'Oscar Wilde'],
    ['Which colour do you get by mixing blue and yellow paint?', 'Green', 'Purple', 'Orange', 'Brown'],
    ['What is the chemical symbol for gold?', 'Au', 'Go', 'Ag', 'Gd']
];

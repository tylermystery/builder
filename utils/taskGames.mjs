// The puzzles offered after a task: how each one is made and checked. No page code here;
// components/taskGame.js draws them. Each is sized to take an adult about a minute.

/** What can be caught in the celebration, and the games behind each: one is picked at random. In person is a
    challenge away from the screen, with its own list to choose from (challenges.mjs). */
export const KINDS = { word: ['words', 'crossword', 'rebus'], number: ['sudoku', 'merge', 'make24'], person: ['challenge'], brain: ['trivia', 'fib', 'pairs'] };
export const GAMES = [...KINDS.word, ...KINDS.number, ...KINDS.brain];
export const SUDOKU_GIVENS = 7;
export const TRIVIA_COUNT = 3;
export const WORD_COUNT = 3;
export const FIB_COUNT = 5;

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

// ---- Tiny crossword: two words across and two down that cross in four places, on 5 by 5 squares.

/** Words of 4 or 5 letters, each with its clue. */
export const CROSSWORD_WORDS = [
    ['party', 'Balloons, music and friends'], ['pizza', 'It comes in slices'], ['dance', 'Move to the music'], ['music', 'You hear it at a concert'],
    ['laugh', 'What a good joke makes you do'], ['beach', 'Sand and waves'], ['table', 'Dinner is served on it'], ['chair', 'You sit on it'],
    ['heart', 'It beats in your chest'], ['smile', 'Say “cheese!”'], ['light', 'The opposite of dark'], ['night', 'When the stars come out'],
    ['train', 'It runs on rails'], ['tiger', 'A big cat with stripes'], ['lemon', 'A sour yellow fruit'], ['honey', 'Bees make it'],
    ['bread', 'A baker bakes it'], ['apple', 'One a day keeps the doctor away'], ['ocean', 'The Pacific, for one'], ['river', 'It flows to the sea'],
    ['cloud', 'It may bring rain'], ['storm', 'Thunder and lightning'], ['piano', 'It has 88 keys'], ['drum', 'You beat it with sticks'],
    ['cake', 'It has candles on a birthday'], ['game', 'Chess or tag, for example'], ['team', 'They play together'], ['gift', 'It comes wrapped with a bow'],
    ['kite', 'It flies on a string'], ['lake', 'Water with land all round it'], ['tent', 'You sleep in it when camping'], ['star', 'It twinkles at night'],
    ['moon', 'It circles the Earth'], ['rain', 'Bring an umbrella for it'], ['snow', 'It is white, cold and falls in winter'], ['tree', 'It has a trunk and leaves'],
    ['rose', 'A flower with thorns'], ['bear', 'It sleeps through the winter'], ['lion', 'King of the jungle'], ['duck', 'It quacks'],
    ['goat', 'A farm animal with a beard'], ['frog', 'A green jumper in a pond'], ['fish', 'It has fins and gills'], ['soup', 'Eat it with a spoon'],
    ['taco', 'A folded tortilla with a filling'], ['milk', 'It comes from cows'], ['door', 'Knock on it'], ['home', 'There’s no place like it'],
    ['road', 'Cars drive on it'], ['boat', 'It floats on the water'], ['book', 'It is full of pages'], ['song', 'You sing it'],
    ['clock', 'It tells the time'], ['camel', 'It has one hump or two'], ['robot', 'A machine that may do your chores'], ['candy', 'Trick-or-treaters collect it'],
    ['magic', 'What a wizard does'], ['queen', 'She wears a crown'], ['crown', 'A king wears it'], ['tulip', 'A spring flower from a bulb'],
    ['eagle', 'A large bird of prey'], ['zebra', 'It looks like a striped horse'], ['igloo', 'A house made of snow'], ['onion', 'Cutting it can make you cry'],
    ['ring', 'It goes on a finger'], ['king', 'The most important chess piece'], ['sing', 'What a choir does'], ['nest', 'A bird’s home'],
    ['east', 'Where the sun rises'], ['echo', 'Your voice coming back to you'], ['idea', 'A light bulb over your head'], ['iron', 'It takes the creases out of a shirt']
];

/**
 * Two across (from the left edge) and two down (from the top edge), so the first of each share the corner.
 * @returns {{ size: 5, cells: (string|null)[], words: { number: number, down: boolean, word: string, clue: string, cells: number[] }[] }}
 */
export function makeCrossword(random = Math.random, list = CROSSWORD_WORDS) {
    const words = shuffle(list, random);
    for (const across of words) for (const down of words) {
        if (down === across || down[0][0] !== across[0][0]) continue;
        for (const column of shuffle([2, 3, 4], random)) for (const row of shuffle([2, 3, 4], random)) {
            const top = across[0][column];
            const left = down[0][row];
            if (!top || !left) continue;
            const second = words.find(entry => entry !== across && entry !== down && entry[0][0] === top && entry[0].length > row
                && words.some(last => ![across, down, entry].includes(last) && last[0][0] === left && last[0][column] === entry[0][row]));
            if (!second) continue;
            const last = words.find(entry => ![across, down, second].includes(entry) && entry[0][0] === left && entry[0][column] === second[0][row]);
            const place = ([word, clue], number, start, isDown) => ({ number, down: isDown, word, clue, cells: [...word].map((_, i) => start + i * (isDown ? 5 : 1)) });
            const placed = [place(across, 1, 0, false), place(last, 3, row * 5, false), place(down, 1, 0, true), place(second, 2, column, true)];
            const cells = Array(25).fill(null);
            for (const { word, cells: where } of placed) where.forEach((cell, i) => { cells[cell] = word[i]; });
            return { size: 5, cells, words: placed };
        }
    }
    return null;
}

// ---- Picture words: [pictures, answer, three wrong ones]

export const REBUS = [
    ['🌧️ 🏹', 'Rainbow', 'Snowman', 'Archery', 'Raincoat'], ['🌞 🌻', 'Sunflower', 'Sunset', 'Flowerpot', 'Daylight'],
    ['🔥 🪰', 'Firefly', 'Butterfly', 'Campfire', 'Dragonfly'], ['🧈 🪰', 'Butterfly', 'Dragonfly', 'Buttercup', 'Firefly'],
    ['⭐ 🐟', 'Starfish', 'Goldfish', 'Jellyfish', 'Stardust'], ['🥇 🐟', 'Goldfish', 'Starfish', 'Swordfish', 'Medal'],
    ['🏀 🧺', 'Basketball', 'Football', 'Laundry', 'Baseball'], ['❄️ 🧍', 'Snowman', 'Snowflake', 'Iceberg', 'Frostbite'],
    ['🥞 🍳 ☕', 'Breakfast', 'Dinner', 'Dessert', 'Picnic'], ['👁️ 🍦', 'Ice cream', 'Eyelash', 'Popsicle', 'Snowball'],
    ['🚪 🔔', 'Doorbell', 'Doorstep', 'Alarm clock', 'Church bell'], ['🌙 💡', 'Moonlight', 'Flashlight', 'Midnight', 'Sunlight'],
    ['🎂 📅', 'Birthday', 'Holiday', 'Cupcake', 'Weekend'], ['🐴 👟', 'Horseshoe', 'Racehorse', 'Footprint', 'Snowshoe'],
    ['🧠 ⛈️', 'Brainstorm', 'Headache', 'Thunderbolt', 'Daydream'], ['🍿 🎬', 'Movie night', 'Birthday party', 'Road trip', 'Book club'],
    ['🏖️ 🏐', 'Beach volleyball', 'Table tennis', 'Surfing', 'Bowling'], ['🔥 👷', 'Firefighter', 'Builder', 'Chef', 'Campfire'],
    ['🦷 🪥', 'Toothbrush', 'Toothache', 'Hairbrush', 'Dentist'], ['💍 👰 🤵', 'Wedding', 'Graduation', 'Prom', 'Funeral'],
    ['🗺️ ❌ 💰', 'Treasure hunt', 'Bank robbery', 'Road trip', 'Garage sale'], ['🎤 🎶 🍻', 'Karaoke night', 'Book club', 'Movie night', 'Spelling bee']
];

// ---- Mini 2048: slide the tiles on 4 by 4; equal ones join. 0 is empty.

export const MERGE_GOAL = 64;

/** Two tiles to start with. */
export const mergeStart = (random = Math.random) => addTile(addTile(Array(16).fill(0), random), random);

export function addTile(tiles, random = Math.random) {
    const free = tiles.map((value, cell) => (value ? -1 : cell)).filter(cell => cell >= 0);
    if (!free.length) return tiles;
    const next = [...tiles];
    next[free[Math.floor(random() * free.length)]] = random() < 0.8 ? 2 : 4;
    return next;
}

/** The tiles after a slide, before a new one is added. @param {'left'|'right'|'up'|'down'} way */
export function slideTiles(tiles, way) {
    const next = Array(16).fill(0);
    for (let line = 0; line < 4; line++) {
        const cells = [0, 1, 2, 3].map(i => (way === 'left' || way === 'right' ? line * 4 + i : i * 4 + line));
        if (way === 'right' || way === 'down') cells.reverse();
        const values = cells.map(cell => tiles[cell]).filter(Boolean);
        const joined = [];
        for (let i = 0; i < values.length; i++) {
            if (values[i] === values[i + 1]) joined.push(values[i++] * 2); // each joins once in a slide
            else joined.push(values[i]);
        }
        joined.forEach((value, i) => { next[cells[i]] = value; });
    }
    return next;
}

export const canSlide = tiles => ['left', 'right', 'up', 'down'].some(way => slideTiles(tiles, way).some((value, cell) => value !== tiles[cell]));

// ---- Make 24: join four numbers, two at a time, until 24 is left.

export const OPERATIONS = { '+': (a, b) => a + b, '−': (a, b) => a - b, '×': (a, b) => a * b, '÷': (a, b) => (b ? a / b : NaN) };
const is24 = value => Math.abs(value - 24) < 1e-6;

/** The next step on a way to 24: { a, b, sign } by place in the list, or null when there is none. */
export function step24(numbers, signs = Object.keys(OPERATIONS)) {
    for (let a = 0; a < numbers.length; a++) for (let b = 0; b < numbers.length; b++) {
        if (a === b) continue;
        for (const sign of signs) {
            const value = OPERATIONS[sign](numbers[a], numbers[b]);
            if (!Number.isFinite(value)) continue;
            const rest = [...numbers.filter((_, i) => i !== a && i !== b), value];
            if (rest.length === 1 ? is24(value) : step24(rest, signs)) return { a, b, sign };
        }
    }
    return null;
}

/** Four numbers from 1 to 9 that make 24 without dividing. */
export function make24(random = Math.random) {
    for (;;) {
        const numbers = Array.from({ length: 4 }, () => 1 + Math.floor(random() * 9));
        if (step24(numbers, ['+', '−', '×'])) return numbers;
    }
}

// ---- Fact or fib: [statement, whether it is true, why]

export const FIBS = [
    ['A group of flamingos can be called a flamboyance.', true, 'It suits them.'],
    ['Octopuses have blue blood.', true, 'Copper in it makes it blue.'],
    ['To a botanist, a banana is a berry.', true, 'It grows from one flower with one ovary.'],
    ['To a botanist, a strawberry is a berry.', false, 'It isn’t, though bananas are.'],
    ['Venus spins the opposite way to most planets.', true, 'The Sun rises in the west there.'],
    ['You can see the Great Wall of China from the Moon.', false, 'It is far too narrow to see from there.'],
    ['Lightning never strikes the same place twice.', false, 'Tall buildings are struck many times a year.'],
    ['Goldfish forget everything after three seconds.', false, 'They can remember things for months.'],
    ['Bats are blind.', false, 'All bats can see.'],
    ['Sharks are mammals.', false, 'They are fish.'],
    ['Sound travels faster in water than in air.', true, 'More than four times as fast.'],
    ['People use only ten percent of their brains.', false, 'We use all of it.'],
    ['Wombats leave cube-shaped droppings.', true, 'The cubes don’t roll away.'],
    ['An ostrich’s eye is bigger than its brain.', true, 'Its eyes are about 5 cm across.'],
    ['Bulls charge because they see red.', false, 'It is the cape’s movement that sets them off.'],
    ['The Eiffel Tower is taller in summer than in winter.', true, 'Iron expands as it warms up.'],
    ['Wild penguins live at the North Pole.', false, 'Almost all live south of the equator.'],
    ['The unicorn is Scotland’s national animal.', true, 'It has been on its coat of arms for centuries.'],
    ['Butterflies taste with their feet.', true, 'It tells them which leaves are good for eggs.'],
    ['Antarctica is a desert.', true, 'Hardly any rain or snow falls there.'],
    ['Polar bears have black skin.', true, 'Their fur only looks white.'],
    ['Spiders are insects.', false, 'They are arachnids, with eight legs.'],
    ['A tomato is a fruit to a botanist.', true, 'It grows from a flower and holds the seeds.'],
    ['Dogs sweat mainly through their tongues.', false, 'They pant to cool down, and sweat through their paws.']
];

// ---- Find the pairs

export const PAIR_COUNT = 6;
export const PAIR_PICTURES = [['🎈', 'balloon'], ['🍕', 'pizza'], ['🎸', 'guitar'], ['🚀', 'rocket'], ['🦊', 'fox'], ['🌵', 'cactus'], ['🎲', 'die'], ['🍩', 'doughnut'],
    ['🐙', 'octopus'], ['🌈', 'rainbow'], ['⚓', 'anchor'], ['🍓', 'strawberry'], ['🦋', 'butterfly'], ['🎩', 'top hat'], ['🔑', 'key'], ['🐢', 'turtle']];

/** Six pictures, each twice, face down in any order. */
export function makePairs(random = Math.random) {
    const some = shuffle(PAIR_PICTURES, random).slice(0, PAIR_COUNT);
    return shuffle([...some, ...some], random);
}

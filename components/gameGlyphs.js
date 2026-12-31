// What each kind of game looks like: a glyph in glowing rings of colour, instead of a name. The name is
// still there for screen readers.
export const GAME_NAMES = { word: 'Word and symbol games', number: 'Number games', person: 'In-person challenges', brain: 'Brain games' };

// Each line is drawn several times, wide to narrow, which leaves a ring of every colour around it.
const RINGS = {
    word: ['#ff4fa3', '#ffd23f', '#6a2be0', '#fff'],
    number: ['#19e3c2', '#ff8a1f', '#0a3d91', '#fff'],
    person: ['#ffe14d', '#ff3d6e', '#5a1390', '#fff'],
    brain: ['#5cf2ff', '#ff62d3', '#26108a', '#fff']
};
const WIDTHS = [21, 15.5, 10, 4.5];

const LINES = {
    // An A with an eye in it, a Z and a star.
    word: '<path d="M16 88 38 24 60 88M25 66H51M72 58H96L72 88H98"/><path d="M84 16V40M72 28H96M76 20 92 36M92 20 76 36"/>',
    // 1, 2 and 3, stepping up.
    number: '<path d="M14 62 24 54V96M42 48C44 34 66 36 62 52C60 60 46 68 42 76H66M80 22H102L89 36C106 36 106 60 90 60C84 60 80 57 78 53"/>',
    // Someone leaping, the way they would be painted on a wall.
    person: '<circle cx="66" cy="20" r="7"/><path d="M62 38 54 64 74 76 68 100M54 64 38 82 16 80M62 38 84 50 100 36M62 38 38 40 26 56"/>',
    // A brain: two halves, folded.
    brain: '<path d="M58 24C46 12 28 20 30 34C14 38 12 58 24 66C20 82 36 94 48 86C52 92 58 90 58 84ZM58 24C70 12 88 20 86 34C102 38 104 58 92 66C96 82 80 94 68 86C64 92 58 90 58 84"/><path d="M30 34C36 32 42 36 42 42M24 66C30 60 40 62 42 70M86 34C80 32 74 36 74 42M92 66C86 60 76 62 74 70"/>'
};

export function gameGlyph(kind) {
    const lines = LINES[kind];
    return `<svg class="game-glyph" viewBox="0 0 116 112" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">${
        WIDTHS.map((width, i) => `<g stroke="${RINGS[kind][i]}" stroke-width="${width}">${lines}</g>`).join('')}</svg>`;
}

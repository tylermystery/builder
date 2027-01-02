// The garden's pictures, drawn here so they look the same on every device, and its styles.
import { stageOf } from '../../utils/gardenRules.mjs';

let styles = null;
/** The garden's styles, loaded with the first garden. */
export function loadGardenStyles() {
    return styles ||= new Promise(resolve => {
        const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/css/garden.css', onload: resolve, onerror: () => { styles = null; resolve(); } });
        document.head.append(link);
    });
}

const GREEN = '#3f9142', DEEP = '#2c6e35';
const petals = (count, x, y, out, rx, ry, color) => Array.from({ length: count }, (_, i) => {
    const turn = 360 / count * i;
    return `<ellipse cx="${x}" cy="${y - out}" rx="${rx}" ry="${ry}" fill="${color}" transform="rotate(${turn} ${x} ${y})"/>`;
}).join('');
const dot = (x, y, r, color) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`;
const leaf = (x, y, side, size = 1) => `<path d="M${x} ${y}q${side * 6 * size} ${-11 * size} ${side * 17 * size} ${-9 * size}q${-side * 3 * size} ${11 * size} ${-side * 17 * size} ${9 * size}z" fill="${side > 0 ? GREEN : DEEP}"/>`;
const stem = (x, top, bend = 0) => `<path d="M40 88Q${40 + bend} ${(88 + top) / 2} ${x} ${top}" fill="none" stroke="${DEEP}" stroke-width="3.4" stroke-linecap="round"/>`;

/** An open flower at a place, by what was planted. */
const HEADS = {
    sunflower: (x, y, s) => petals(12, x, y, 10.5 * s, 3.4 * s, 7 * s, '#f9b81f') + petals(12, x, y, 8 * s, 2.4 * s, 5 * s, '#ffd75e') + dot(x, y, 6.8 * s, '#6b3f1d') + dot(x, y, 3.6 * s, '#8a5529'),
    tulip: (x, y, s) => `<path d="M${x - 9 * s} ${y - 9 * s}q${4.5 * s} ${4 * s} ${4.5 * s} ${5 * s}q${1 * s} ${-6 * s} ${4.5 * s} ${-9 * s}q${3.5 * s} ${3 * s} ${4.5 * s} ${9 * s}q0 ${-1 * s} ${4.5 * s} ${-5 * s}q${2.5 * s} ${18 * s} ${-9 * s} ${19 * s}q${-11.5 * s} ${-1 * s} ${-9 * s} ${-19 * s}z" fill="#ee4f83"/><path d="M${x} ${y - 11 * s}q${4.5 * s} ${9 * s} 0 ${20 * s}q${-4.5 * s} ${-11 * s} 0 ${-20 * s}z" fill="#ff86ac"/>`,
    daisy: (x, y, s) => petals(11, x, y, 8.5 * s, 2.8 * s, 6.6 * s, '#fff') + dot(x, y, 5 * s, '#f6b91a'),
    lavender: (x, y, s) => [0, 1, 2, 3, 4].map(i => `<ellipse cx="${x - 3.6 * s}" cy="${y - 10 * s + i * 5.6 * s}" rx="${(2.6 + i * 0.5) * s}" ry="${3.5 * s}" fill="#8457d6"/><ellipse cx="${x + 3.6 * s}" cy="${y - 7.5 * s + i * 5.6 * s}" rx="${(2.6 + i * 0.5) * s}" ry="${3.5 * s}" fill="#a98af0"/>`).join('') + `<ellipse cx="${x}" cy="${y - 14 * s}" rx="${2.6 * s}" ry="${4 * s}" fill="#9a75e6"/>`,
    poppy: (x, y, s) => dot(x - 6 * s, y - 2 * s, 8 * s, '#d9322e') + dot(x + 6 * s, y - 2 * s, 8 * s, '#e8463b') + dot(x, y - 7 * s, 7.6 * s, '#f0594a') + dot(x, y + 4 * s, 7.6 * s, '#f0594a') + dot(x, y - 1 * s, 4 * s, '#2b1a2e') + dot(x, y - 1 * s, 1.6 * s, '#e7d9a8'),
    strawberry: (x, y, s) => `<path d="M${x - 7.5 * s} ${y - 5 * s}q${7.5 * s} ${-5 * s} ${15 * s} 0q${1 * s} ${10 * s} ${-7.5 * s} ${16 * s}q${-8.5 * s} ${-6 * s} ${-7.5 * s} ${-16 * s}z" fill="#e03142"/>` + [[-3, 0], [3, 0], [0, 4.5], [0, -3.5]].map(([a, b]) => dot(x + a * s, y + b * s, 0.9 * s, '#ffe08a')).join('') + petals(5, x, y - 6.5 * s, 3.4 * s, 1.7 * s, 3.8 * s, GREEN)
};
const BUDS = { sunflower: '#f9b81f', tulip: '#ee4f83', daisy: '#fff', lavender: '#8457d6', poppy: '#d9322e', strawberry: '#fff' };
const TOPS = { sunflower: 26, tulip: 34, daisy: 34, lavender: 34, poppy: 34, strawberry: 50 };

function growing(seed, stage) {
    if (stage === 'seed') return '<ellipse cx="40" cy="85" rx="4.4" ry="3" fill="#e9cf9b" transform="rotate(-18 40 85)"/>';
    if (stage === 'sprout') return stem(40, 73) + leaf(40, 75, 1, 0.75) + leaf(40, 75, -1, 0.75);
    const bush = seed === 'strawberry' ? leaf(40, 84, 1, 1.35) + leaf(40, 84, -1, 1.35) : '';
    if (stage === 'leaves') return stem(40, 58) + bush + leaf(40, 78, 1) + leaf(40, 72, -1) + leaf(40, 62, 1, 0.7) + leaf(40, 61, -1, 0.7);
    const top = TOPS[seed];
    const leaves = bush + leaf(40, 79, 1) + leaf(40, 70, -1) + (top < 45 ? leaf(40, 62, 1, 0.8) : '');
    if (stage === 'bud') return stem(40, top + 12) + leaves + `<ellipse cx="40" cy="${top + 7}" rx="5" ry="8" fill="${BUDS[seed]}"/><path d="M34.600 ${top + 9}q5.400 9 10.800 0q-1 9-5.400 9t-5.400-9z" fill="${GREEN}"/>`;
    const head = HEADS[seed];
    if (stage === 'bloom') return stem(40, top + 6) + leaves + head(40, top, 1);
    return stem(21, top + 22, -12) + stem(60, top + 18, 12) + stem(40, top + 2) + leaves + head(21, top + 18, 0.72) + head(60, top + 14, 0.78) + head(40, top - 1, 1.12);
}

/** A plant as it is now. It says nothing by itself: what it stands in names it. */
export const plantPicture = ({ seed, growth }, thirsty = false) => `<svg class="garden-plant${thirsty ? ' is-thirsty' : ''}" viewBox="0 0 80 96" aria-hidden="true">
    <ellipse cx="40" cy="89" rx="19" ry="5" fill="#57351d"/><g>${growing(seed, stageOf(growth)[1])}</g></svg>`;

export const seedPicture = seed => `<svg class="garden-seed" viewBox="0 0 40 40" aria-hidden="true">${HEADS[seed](20, seed === 'lavender' ? 21 : 20, 0.95)}</svg>`;

export const WEED = `<svg class="garden-weed-picture" viewBox="0 0 40 34" aria-hidden="true"><g fill="none" stroke="#6d8b2c" stroke-width="3" stroke-linecap="round"><path d="M20 32Q18 18 9 10M20 32Q20 16 21 5M20 32Q23 19 32 12M20 32Q14 26 5 24M20 32Q27 27 35 25"/></g><circle cx="21" cy="6" r="3.400" fill="#c9b53c"/></svg>`;

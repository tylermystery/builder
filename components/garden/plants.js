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
    strawberry: (x, y, s) => `<path d="M${x - 7.5 * s} ${y - 5 * s}q${7.5 * s} ${-5 * s} ${15 * s} 0q${1 * s} ${10 * s} ${-7.5 * s} ${16 * s}q${-8.5 * s} ${-6 * s} ${-7.5 * s} ${-16 * s}z" fill="#e03142"/>` + [[-3, 0], [3, 0], [0, 4.5], [0, -3.5]].map(([a, b]) => dot(x + a * s, y + b * s, 0.9 * s, '#ffe08a')).join('') + petals(5, x, y - 6.5 * s, 3.4 * s, 1.7 * s, 3.8 * s, GREEN),
    bluebell: (x, y, s) => `<path d="M${x} ${y + 12 * s}Q${x - 1 * s} ${y - 12 * s} ${x + 9 * s} ${y - 12 * s}" fill="none" stroke="${DEEP}" stroke-width="${2 * s}" stroke-linecap="round"/>` + [[9, -11], [3.5, -8], [-4.5, -3], [5, 1], [-5, 6]].map(([a, b], i) => `<path d="M${x + (a - 2.6) * s} ${y + b * s}q${2.6 * s} ${-3 * s} ${5.2 * s} 0l${1.5 * s} ${7.5 * s}l${-2.1 * s} ${-1.4 * s}l${-2 * s} ${1.9 * s}l${-2 * s} ${-1.9 * s}l${-2.100 * s} ${1.4 * s}z" fill="${i % 2 ? '#7488f0' : '#5468d8'}"/>`).join(''),
    rose: (x, y, s) => petals(5, x, y, 5.5 * s, 7 * s, 6.5 * s, '#c81e4a') + petals(5, x, y + 0.5 * s, 3 * s, 5.4 * s, 4.6 * s, '#e23a63') + dot(x, y, 4.6 * s, '#f0587d') + `<path d="M${x - 2.6 * s} ${y + 0.6 * s}a${2.8 * s} ${2.8 * s} 0 1 1 ${3 * s} ${2.2 * s}a${1.7 * s} ${1.7 * s} 0 0 1 ${-1.2 * s} ${-2.800 * s}" fill="none" stroke="#a3143a" stroke-width="${1.2 * s}" stroke-linecap="round"/>`
};
const BUDS = { bluebell: '#5468d8', rose: '#c81e4a', sunflower: '#f9b81f', tulip: '#ee4f83', daisy: '#fff', lavender: '#8457d6', poppy: '#d9322e', strawberry: '#fff' };
const TOPS = { bluebell: 32, rose: 32, sunflower: 26, tulip: 34, daisy: 34, lavender: 34, poppy: 34, strawberry: 50 };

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

/** A plant as it is now. The picture says nothing by itself: what it stands in names it. */
export const plantDrawing = ({ seed, growth }) => `<ellipse cx="40" cy="89" rx="19" ry="5" fill="#57351d"/><g>${growing(seed, stageOf(growth)[1])}</g>`;
export const plantPicture = ({ seed, growth }, thirsty = false) => `<svg class="garden-plant${thirsty ? ' is-thirsty' : ''}" viewBox="0 0 80 96" aria-hidden="true">${plantDrawing({ seed, growth })}</svg>`;

export const seedPicture = seed => `<svg class="garden-seed" viewBox="0 0 40 40" aria-hidden="true">${HEADS[seed](20, seed === 'lavender' ? 21 : 20, 0.95)}</svg>`;

export const WEED = `<svg class="garden-weed-picture" viewBox="0 0 40 34" aria-hidden="true"><g fill="none" stroke="#6d8b2c" stroke-width="3" stroke-linecap="round"><path d="M20 32Q18 18 9 10M20 32Q20 16 21 5M20 32Q23 19 32 12M20 32Q14 26 5 24M20 32Q27 27 35 25"/></g><circle cx="21" cy="6" r="3.400" fill="#c9b53c"/></svg>`;

const bulb = (x, y, color) => `<path d="M${x} ${y - 4}v3" stroke="#655d8a" stroke-width="1.6"/><circle cx="${x}" cy="${y + 2}" r="4" fill="${color}"/>`;
/** What goals bring to the garden. Each stands on its lower edge, except the lights, which hang across. */
export const DECOR = {
    lights: { box: '0 0 400 44', drawing: `<path d="M0 4Q50 40 100 5Q150 40 200 5Q250 40 300 5Q350 40 400 4" fill="none" stroke="#655d8a" stroke-width="1.8"/>${[0, 100, 200, 300].flatMap(x => [[x + 24, 19], [x + 50, 24], [x + 76, 19]]).map(([x, y], i) => bulb(x, y, ['#ffd75e', '#ff86ac', '#8fd6ff', '#b7e07a'][i % 4])).join('')}` },
    bench: { box: '0 0 90 50', drawing: '<g fill="#9a6136"><rect x="6" y="6" width="78" height="7" rx="2"/><rect x="6" y="16" width="78" height="7" rx="2"/></g><rect x="2" y="28" width="86" height="7" rx="2.5" fill="#b97a48"/><g fill="#5d3b21"><rect x="10" y="4" width="5" height="46" rx="1.5"/><rect x="75" y="4" width="5" height="46" rx="1.5"/></g>' },
    fountain: { box: '0 0 90 74', drawing: '<g fill="none" stroke="#7cc8ee" stroke-width="3" stroke-linecap="round"><path d="M45 30Q45 4 30 10T22 36M45 30Q45 4 60 10T68 36M45 30V6"/></g><rect x="40" y="28" width="10" height="28" fill="#a9afbd"/><path d="M20 36h50q-4 12-25 12t-25-12z" fill="#c6cbd6"/><path d="M4 54h82l-8 20H12z" fill="#a9afbd"/><ellipse cx="45" cy="55" rx="41" ry="6" fill="#7cc8ee"/><ellipse cx="45" cy="55" rx="41" ry="6" fill="none" stroke="#c6cbd6" stroke-width="3"/>' },
    pond: { box: '0 0 130 40', drawing: '<ellipse cx="65" cy="22" rx="62" ry="17" fill="#8a9a8c"/><ellipse cx="65" cy="21" rx="57" ry="14" fill="#5fb4dc"/><path d="M30 17q12-5 24 0M72 27q14-5 28 0" fill="none" stroke="#bfe6f7" stroke-width="2" stroke-linecap="round"/><path d="M82 14a9 4.500 0 1 0 9 4.500l-9-0.500z" fill="#3f9142"/><circle cx="85" cy="13" r="3.500" fill="#ff86ac"/>' }
};
export const decorPicture = id => `<svg class="garden-decor is-${id}" viewBox="${DECOR[id].box}" aria-hidden="true">${DECOR[id].drawing}</svg>`;

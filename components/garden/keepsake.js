// A picture of the plan's garden to keep or share: everything that grew, what the group reached and who
// helped. Drawn in the browser from the same pictures, so nothing is uploaded.
import { state } from '../../state.js';
import { GOALS } from '../../utils/gardenRules.mjs';
import { DECOR, plantDrawing } from './plants.js';

const WIDTH = 1200, ACROSS = 8, CELL = 138, ROW = 150, SKY = 300, NAMED = 8;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (value, most) => (value.length > most ? `${value.slice(0, most - 1).trimEnd()}…` : value);
const many = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function dayText(date) {
    const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})/.exec(date || '') || [];
    return day ? new Date(Date.UTC(year, month - 1, day)).toLocaleDateString(undefined, { dateStyle: 'long', timeZone: 'UTC' }) : '';
}

function helpersText(people) {
    const names = people.filter(person => person.name !== 'A guest').map(person => person.name);
    if (!names.length) return '';
    const shown = names.slice(0, NAMED), more = names.length - shown.length;
    const last = more ? many(more, 'other') : shown.length > 1 ? shown.pop() : '';
    return `Grown together by ${shown.join(', ')}${last ? ` and ${last}` : ''}`;
}

/** The picture as SVG: { svg, width, height }. */
export function keepsakeSvg({ plants, goals, people, finished }, { name, date }) {
    const rows = Math.max(1, Math.ceil(plants.length / ACROSS));
    const height = SKY + rows * ROW + 130;
    const place = (id, x, bottom, width) => { const [, , w, h] = DECOR[id].box.split(' ').map(Number); return `<svg x="${x}" y="${bottom - width * h / w}" width="${width}" height="${width * h / w}" viewBox="${DECOR[id].box}">${DECOR[id].drawing}</svg>`; };
    const has = id => GOALS.some(goal => goal.decor === id && goals[goal.id]);
    const beds = Array.from({ length: rows }, (_, row) => {
        const here = plants.slice(row * ACROSS, (row + 1) * ACROSS), y = SKY + row * ROW;
        const left = (WIDTH - here.length * CELL) / 2;
        return `<rect x="36" y="${y + 92}" width="${WIDTH - 72}" height="46" rx="16" fill="#6b4426"/>` + here.map((plant, i) => `<svg x="${left + i * CELL + 10}" y="${y - 12}" width="118" height="141.600" viewBox="0 0 80 96" overflow="visible">${plantDrawing(plant)}</svg>`).join('');
    }).join('');
    const text = (y, size, weight, words) => `<text x="${WIDTH / 2}" y="${y}" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="${size}" font-weight="${weight}" fill="#1f3b2a">${esc(words)}</text>`;
    const done = [many(plants.length, 'plant'), finished && many(finished, 'finished task')].filter(Boolean).join(' · ');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}">
        <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a9d9f0"/><stop offset="1" stop-color="#e9f6e0"/></linearGradient><linearGradient id="grass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8cbf63"/><stop offset="1" stop-color="#6ba048"/></linearGradient></defs>
        <rect width="${WIDTH}" height="${SKY - 30}" fill="url(#sky)"/><rect y="${SKY - 30}" width="${WIDTH}" height="${height - SKY + 30}" fill="url(#grass)"/>
        ${has('lights') ? `<svg x="0" y="0" width="${WIDTH}" height="100" viewBox="0 0 400 33">${DECOR.lights.drawing}</svg>` : ''}
        ${has('bench') ? place('bench', 70, SKY - 14, 150) : ''}${has('fountain') ? place('fountain', WIDTH - 220, SKY - 10, 150) : ''}${has('pond') ? place('pond', WIDTH / 2 - 100, SKY - 2, 200) : ''}
        ${text(146, 52, 800, short(name || 'Our garden', 36))}${text(188, 26, 600, dayText(date))}
        ${beds}
        <rect y="${height - 96}" width="${WIDTH}" height="96" fill="#f4faef"/>${text(height - 56, 26, 700, short(helpersText(people) || 'Our group garden', 84))}${text(height - 22, 22, 500, done)}
    </svg>`;
    return { svg, width: WIDTH, height };
}

async function toPicture({ svg, width, height }) {
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    canvas.getContext('2d').drawImage(image, 0, 0);
    return new Promise((resolve, reject) => { canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('No picture'))), 'image/png'); });
}

const details = () => ({ name: state.eventDetails.combined.get('eventName'), date: state.eventDetails.combined.get('date') });
const fileFor = blob => new File([blob], `${(details().name || 'Our').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'Our'}-garden.png`, { type: 'image/png' });

/** Phones offer their own share window; elsewhere the picture is saved. */
export const canShare = () => { try { return matchMedia('(pointer: coarse)').matches && !!navigator.canShare?.({ files: [new File([''], 'a.png', { type: 'image/png' })] }); } catch { return false; } };

/** Returns what happened: 'shared', 'saved', or '' when they changed their mind. */
export async function keepGarden(garden) {
    const file = fileFor(await toPicture(keepsakeSvg(garden, details())));
    if (canShare()) {
        try { await navigator.share({ files: [file] }); return 'shared'; } catch (error) { if (error.name === 'AbortError') return ''; }
    }
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    return 'saved';
}

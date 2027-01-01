// A collage of photos: what one is, its ready-made layouts, and how it is laid out. No DOM and no
// network, so the editor (components/collage/) and the server (/api/collages) share the rules.
//
//   { v, ratio, layout, gap, colour, pieces: [piece] }
//   photo piece   { id, kind: 'photo', url, itemId, zoom, fx, fy, flip }: fills the layout's next frame,
//                 in the order of `pieces`; fx and fy (0–1) say which part of it shows
//   cutout piece  { id, kind: 'cutout', url, itemId, want, x, y, w, turn, flip }: on top of the photos,
//                 its middle at x, y and its width w; `want` is what was cut out, '' for the main subject
//
// Places and sizes are parts of the collage's own width and height, so it looks the same on any screen.
// Every piece keeps the photo and the item it came from, so a later version can build on them.

export const RATIOS = {
    '16:9': { label: 'Wide', value: 16 / 9 }, '4:3': { label: 'Classic', value: 4 / 3 },
    '1:1': { label: 'Square', value: 1 }, '4:5': { label: 'Tall', value: 4 / 5 }, '9:16': { label: 'Story', value: 9 / 16 }
};
export const GAPS = { none: 0, thin: 0.012, wide: 0.03 };
export const MOST_PHOTOS = 9;
export const MOST_CUTOUTS = 8;
/** The long side of the finished picture, in pixels. */
export const PICTURE_SIZE = 2000;

const grid = (columns, rows, [x, y, w, h] = [0, 0, 1, 1]) => Array.from({ length: columns * rows }, (_, i) =>
    [x + (i % columns) * w / columns, y + Math.floor(i / columns) * h / rows, w / columns, h / rows]);
const rows = (...counts) => counts.flatMap((count, row) => grid(count, 1, [0, row / counts.length, 1, 1 / counts.length]));
// Frames are [x, y, width, height, turn in degrees]. Written for wide collages; tall ones get them turned on their side.
const LAYOUTS = {
    1: { full: [[0, 0, 1, 1]] },
    2: { even: grid(2, 1), lead: [[0, 0, 0.64, 1], [0.64, 0, 0.36, 1]] },
    3: { lead: [[0, 0, 0.62, 1], ...grid(1, 2, [0.62, 0, 0.38, 1])], even: grid(3, 1), top: [[0, 0, 1, 0.58], ...grid(2, 1, [0, 0.58, 1, 0.42])] },
    4: { lead: [[0, 0, 0.62, 1], ...grid(1, 3, [0.62, 0, 0.38, 1])], even: grid(2, 2), top: [[0, 0, 1, 0.62], ...grid(3, 1, [0, 0.62, 1, 0.38])] },
    5: { lead: [[0, 0, 0.5, 1], ...grid(2, 2, [0.5, 0, 0.5, 1])], rows: rows(2, 3), middle: [[0.28, 0, 0.44, 1], ...grid(1, 2, [0, 0, 0.28, 1]), ...grid(1, 2, [0.72, 0, 0.28, 1])] },
    6: { lead: [[0, 0, 2 / 3, 2 / 3], ...grid(1, 2, [2 / 3, 0, 1 / 3, 2 / 3]), ...grid(3, 1, [0, 2 / 3, 1, 1 / 3])], even: grid(3, 2) },
    7: { lead: [[0, 0, 0.5, 1], ...grid(2, 3, [0.5, 0, 0.5, 1])], rows: rows(3, 4) },
    8: { even: grid(4, 2), rows: rows(3, 2, 3) },
    9: { even: grid(3, 3), lead: [[0, 0, 0.5, 2 / 3], ...grid(2, 2, [0.5, 0, 0.5, 2 / 3]), ...grid(4, 1, [0, 2 / 3, 1, 1 / 3])] }
};
// Tilted prints that overlap, drawn in a white frame.
const SCRAPBOOK = {
    2: [[0.05, 0.13, 0.48, 0.68, -5], [0.47, 0.2, 0.48, 0.68, 4]],
    3: [[0.03, 0.06, 0.45, 0.6, -6], [0.5, 0.05, 0.45, 0.6, 5], [0.27, 0.36, 0.46, 0.58, -2]],
    4: [[0.03, 0.05, 0.46, 0.5, -5], [0.51, 0.04, 0.45, 0.5, 4], [0.05, 0.45, 0.45, 0.5, 3], [0.5, 0.46, 0.46, 0.5, -4]],
    5: [[0.02, 0.04, 0.38, 0.48, -6], [0.6, 0.04, 0.38, 0.48, 6], [0.03, 0.48, 0.38, 0.48, 4], [0.59, 0.48, 0.38, 0.48, -5], [0.28, 0.23, 0.44, 0.54, 1]]
};

const isTall = ratio => RATIOS[ratio].value < 1;
export const isScrapbook = layout => layout === 'scrapbook';

/** The names of the layouts for this many photos. */
export const layoutNames = count => [...Object.keys(LAYOUTS[count] || {}), ...(SCRAPBOOK[count] ? ['scrapbook'] : [])];

/** Frames for a layout: [{ x, y, w, h, turn }]. One that doesn't exist for this many photos gives way to the first that does. */
export function framesFor(layout, count, ratio) {
    if (!count) return [];
    const scrapbook = isScrapbook(layout) && SCRAPBOOK[count];
    const frames = scrapbook || LAYOUTS[count][layout] || Object.values(LAYOUTS[count])[0];
    return frames.map(([x, y, w, h, turn = 0]) => (isTall(ratio) && !scrapbook ? { x: y, y: x, w: h, h: w, turn } : { x, y, w, h, turn }));
}

/** Where every photo goes, in pixels of a collage this wide: Map of piece id → { x, y, w, h, turn }, with x, y the middle. */
export function placePhotos(doc, width) {
    const height = width / RATIOS[doc.ratio].value;
    const photos = doc.pieces.filter(piece => piece.kind === 'photo');
    const gap = isScrapbook(doc.layout) && SCRAPBOOK[photos.length] ? 0 : GAPS[doc.gap] * Math.max(width, height);
    return new Map(framesFor(doc.layout, photos.length, doc.ratio).map((frame, index) => {
        const w = frame.w * (width - gap) - gap, h = frame.h * (height - gap) - gap;
        return [photos[index].id, { x: gap + frame.x * (width - gap) + w / 2, y: gap + frame.y * (height - gap) + h / 2, w, h, turn: frame.turn }];
    }));
}

/** The part of an image that fills a frame: { sx, sy, sw, sh }. */
export function cropFor({ zoom = 1, fx = 0.5, fy = 0.5 }, image, frame) {
    const scale = Math.max(frame.w / image.width, frame.h / image.height) * zoom;
    const sw = frame.w / scale, sh = frame.h / scale;
    return { sx: (image.width - sw) * fx, sy: (image.height - sh) * fy, sw, sh };
}

/** Whether a point is in a box whose middle is x, y and which is turned. */
export function isInside(box, px, py) {
    const angle = -(box.turn || 0) * Math.PI / 180, dx = px - box.x, dy = py - box.y;
    return Math.abs(dx * Math.cos(angle) - dy * Math.sin(angle)) <= box.w / 2 && Math.abs(dx * Math.sin(angle) + dy * Math.cos(angle)) <= box.h / 2;
}

/** A first choice of photos: the thing's own first, then one from each item in turn, so every item is seen. */
export function pickPhotos(groups, most = 5) {
    const [own, ...items] = groups;
    const picked = (own?.photos || []).slice(0, items.some(group => group.photos.length) ? 1 : most).map(url => ({ url, itemId: own.itemId }));
    for (let turn = 0; picked.length < most; turn += 1) {
        const round = [...items, ...(own ? [{ ...own, photos: own.photos.slice(1) }] : [])].filter(group => group.photos[turn]);
        if (!round.length) break;
        for (const group of round) if (picked.length < most && !picked.some(photo => photo.url === group.photos[turn])) picked.push({ url: group.photos[turn], itemId: group.itemId });
    }
    return picked;
}

const clamp = (value, low, high, usual) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Math.min(high, Math.max(low, Number(value))) : usual);
const text = (value, most) => (typeof value === 'string' ? value.slice(0, most) : '');

/** What someone asked to cut out, in the letters the image service takes. */
export const cleanWant = value => text(value, 200).replace(/[^\p{L}\p{N} '-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

export const newPhoto = (id, { url, itemId = '' }) => ({ id, kind: 'photo', url, itemId, zoom: 1, fx: 0.5, fy: 0.5, flip: false });
export const newCutout = (id, { url, itemId = '', want = '' }) => ({ id, kind: 'cutout', url, itemId, want: cleanWant(want), x: 0.5, y: 0.5, w: 0.36, turn: 0, flip: false });
export const newCollage = pieces => ({ v: 1, ratio: '4:3', layout: layoutNames(pieces.length)[0] || 'full', gap: 'thin', colour: '#ffffff', pieces });

/** A collage with only what one can have, or null. `usable` says which photo addresses may be kept. */
export function cleanCollage(value, usable = () => true) {
    if (!value || typeof value !== 'object' || !Array.isArray(value.pieces) || value.pieces.length > MOST_PHOTOS + MOST_CUTOUTS) return null;
    const ids = new Set();
    const pieces = [];
    for (const piece of value.pieces) {
        const id = text(piece?.id, 40);
        if (!id || ids.has(id) || !['photo', 'cutout'].includes(piece.kind) || typeof piece.url !== 'string' || !usable(piece.url)) return null;
        ids.add(id);
        const shared = { id, kind: piece.kind, url: piece.url, itemId: text(piece.itemId, 160), flip: piece.flip === true };
        pieces.push(piece.kind === 'photo'
            ? { ...shared, zoom: clamp(piece.zoom, 1, 4, 1), fx: clamp(piece.fx, 0, 1, 0.5), fy: clamp(piece.fy, 0, 1, 0.5) }
            : { ...shared, want: cleanWant(piece.want), x: clamp(piece.x, -0.2, 1.2, 0.5), y: clamp(piece.y, -0.2, 1.2, 0.5), w: clamp(piece.w, 0.04, 2, 0.36), turn: clamp(piece.turn, -360, 360, 0) });
    }
    const photos = pieces.filter(piece => piece.kind === 'photo').length;
    if (!pieces.length || photos > MOST_PHOTOS || pieces.length - photos > MOST_CUTOUTS) return null;
    const names = layoutNames(photos);
    return {
        v: 1, ratio: Object.hasOwn(RATIOS, value.ratio) ? value.ratio : '4:3', layout: names.includes(value.layout) ? value.layout : names[0] || 'full',
        gap: Object.hasOwn(GAPS, value.gap) ? value.gap : 'thin', colour: /^#[0-9a-f]{6}$/i.test(value.colour) ? value.colour : '#ffffff', pieces
    };
}

/**
 * A scene from the Visual Scene Builder, which this replaced: cutouts placed in pixels on a canvas as
 * big as the window was, over a venue's photo that was never saved. Close to how it looked.
 */
export function collageFromScene(positions, background) {
    const cutouts = [...positions].filter(([, place]) => place?.imageUrl).sort(([, a], [, b]) => (a.z || 0) - (b.z || 0)).slice(0, MOST_CUTOUTS);
    if (!cutouts.length) return null;
    const edge = (place, side) => (Number(place[side]) || 0) + 125 * (1 + (Number(place.scale) || 1));
    const width = Math.max(1000, ...cutouts.map(([, place]) => edge(place, 'x')), ...cutouts.map(([, place]) => edge(place, 'y') * 16 / 9));
    const pieces = cutouts.map(([, place], index) => ({
        ...newCutout(`scene-${index}`, { url: place.imageUrl, itemId: place.recordId, want: place.prompt }),
        x: ((Number(place.x) || 0) + 125) / width, y: ((Number(place.y) || 0) + 125) / (width * 9 / 16),
        w: 250 * (Number(place.scale) || 1) / width, turn: Number(place.rotation) || 0, flip: place.flipped === true
    }));
    return cleanCollage({ ...newCollage([]), ratio: '16:9', gap: 'none', colour: '#e9ecef', pieces: [...(background ? [newPhoto('background', background)] : []), ...pieces] });
}

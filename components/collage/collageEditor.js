// The collage editor: a ready-made layout of an item's, package's, event's or plan's photos, to adjust.
// Opened by openCollage.js. What a collage is, and its layouts, are in utils/collage.mjs.
import * as api from '../../api.js';
import { getRecordById } from '../../state.js';
import { canEditCatalogFromPage } from '../../utils/catalogOrigin.mjs';
import { GAPS, MOST_CUTOUTS, MOST_PHOTOS, RATIOS, cropFor, fitWidth, framesFor, isInside, layoutNames, newCollage, newCutout, newPhoto, nextPlace, paperCollage, pickPhotos } from '../../utils/collage.mjs';
import { resizeImageForUpload } from '../../utils/imageResizer.js';
import { photoKey } from '../../utils/itemPhotos.mjs';
import { uploadItemPhoto } from '../modal.js';
import { element } from '../packages/packageView.js';
import { boxes, canCut, draw, imageFor, inLibrary, photoAddress, photoData, renderPicture, retryImage } from './collageDraw.js';
import { pickCut } from './cutPicker.js';
import { collagePeople, collagePhotos, findItems, groupOf } from './collagePhotos.js';

const LARGEST_FILE = 20 * 1024 * 1024; // made smaller before it is sent
const MOST_UNDO = 60;
const CUTTING = 'Cutting out… This can take up to a minute. You can carry on meanwhile.';
const LAYOUT_LABELS = { full: 'One photo', even: 'Even', lead: 'One large', top: 'Large on top', rows: 'Rows', middle: 'Large in the middle', scrapbook: 'Scrapbook' };
const GAP_LABELS = { none: 'None', thin: 'Thin', wide: 'Wide' };
const limit = (value, low, high) => Math.min(high, Math.max(low, value));
const isPhoto = piece => piece?.kind === 'photo';

const button = (text, action, { label = '', className = '', pressed } = {}) => {
    const node = element('button', text, className);
    node.type = 'button';
    if (label) { node.setAttribute('aria-label', label); node.title = label; }
    if (pressed !== undefined) node.setAttribute('aria-pressed', String(pressed));
    node.addEventListener('click', action);
    return node;
};

const layoutPicture = (layout, count, ratio) => {
    const height = 40, width = Math.round(height * RATIOS[ratio].value);
    const frames = framesFor(layout, count, ratio).map(({ x, y, w, h, turn }) => {
        const [left, top, wide, high] = [x * width + 1, y * height + 1, w * width - 2, h * height - 2].map(value => value.toFixed(1));
        return `<rect x="${left}" y="${top}" width="${wide}" height="${high}" transform="rotate(${turn} ${((x + w / 2) * width).toFixed(1)} ${((y + h / 2) * height).toFixed(1)})"/>`;
    });
    return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">${frames.join('')}</svg>`;
};

const TEMPLATE = `
    <header class="collage-head">
        <div><p class="plan-packages-kicker">Collage</p><h2 id="collage-title"></h2></div>
        <button type="button" data-undo>Undo</button>
        <button type="button" data-close>Close</button>
    </header>
    <div class="collage-body">
        <section class="collage-work" aria-label="The collage">
            <div class="collage-stage" data-stage>
                <div class="collage-paper" data-paper>
                    <canvas data-canvas tabindex="0" role="application" aria-describedby="collage-help"></canvas>
                    <div data-marks></div>
                    <div class="collage-outline" data-outline hidden><span class="collage-handle" data-handle title="Drag to resize and turn"></span></div>
                </div>
                <p class="collage-empty" data-empty hidden></p>
            </div>
            <p id="collage-help" class="collage-help">Tap a photo to adjust it. Drag to choose which part shows, or to move a cut piece. Arrow keys work too.</p>
            <div class="collage-tools" data-tools role="group" aria-label="Selected piece"></div>
        </section>
        <section class="collage-panel" aria-label="Collage choices">
            <div data-saved-section hidden><h3>Saved collages</h3><div class="collage-row" data-saved></div></div>
            <h3>Style</h3>
            <div class="collage-row" data-styles role="group" aria-label="Style"></div>
            <div class="collage-row" data-layouts role="group" aria-label="Layout"></div>
            <div class="collage-row" data-ratios data-label="Shape" role="group" aria-label="Shape"></div>
            <div class="collage-row" data-gaps data-label="Spacing" role="group" aria-label="Spacing"></div>
            <label class="collage-colour">Background color <input type="color" data-colour></label>
            <h3 data-add-title>Add to the collage</h3>
            <div class="collage-row" data-modes role="group" aria-label="Add as"></div>
            <p class="collage-note" data-note></p>
            <div data-groups></div>
            <div class="collage-more">
                <input type="file" accept="image/*" multiple id="collage-files" class="page-photo-input">
                <label for="collage-files" class="page-photo-add">Add photos from this device</label>
                <label>Photos from another item <input type="search" data-search placeholder="Search by name" autocomplete="off"></label>
                <div class="collage-row" data-found></div>
            </div>
            <h3>In this collage</h3>
            <ol class="collage-pieces" data-pieces></ol>
        </section>
    </div>
    <footer class="collage-foot">
        <p role="status" data-status></p>
        <div data-where></div>
        <button type="button" data-download>Download</button>
        <button type="button" data-save>Save</button>
    </footer>`;

/**
 * subject: { item } or { plan }; record: the item or event, if it is of one; place: 'item', 'event' or
 * 'plan'; scene: a collage made from an old scene; event: the plan's published event, if any (a promise).
 * Resolves to true when photos of an item or event changed.
 */
export async function showCollageEditor({ subject, record = null, name = '', place, scene = null, event = null }) {
    if (document.getElementById('collage-editor')) return false;
    const trigger = document.activeElement;
    const dialog = element('dialog', '', 'collage-editor');
    dialog.id = 'collage-editor';
    dialog.setAttribute('aria-labelledby', 'collage-title');
    dialog.innerHTML = TEMPLATE;
    const find = key => dialog.querySelector(`[data-${key}]`);
    const stage = find('stage'), paper = find('paper'), canvas = find('canvas'), outline = find('outline');
    dialog.querySelector('#collage-title').textContent = name || 'Collage';

    const signedIn = Boolean(localStorage.getItem('jwt'));
    const maySave = signedIn && (place !== 'item' || canEditCatalogFromPage());
    let doc = newCollage([]);
    let history = [];
    let chosen = ''; // the selected piece's id
    let swapping = false; // the next photo tapped replaces the selected one
    let cutting = false; // photos are added as cutouts
    let groups = [];
    let saved = [];
    let current = null; // the saved collage that is open
    let onPage = ''; // its picture among the item's or event's photos
    let keptDoc = doc; // as last saved or opened
    let published = null;
    let changed = false;
    let busy = false;
    let width = 0;
    const unfitted = new Set(); // cutouts that get their size once they are there
    const other = {}; // the collage as it was in the other style

    const say = (text, isError = false) => { find('status').textContent = text; find('status').classList.toggle('is-error', isError); };
    const piece = () => doc.pieces.find(entry => entry.id === chosen);
    const count = kind => doc.pieces.filter(entry => entry.kind === kind).length;
    const nameOf = itemId => groups.find(group => group.itemId === itemId)?.name || getRecordById(itemId)?.fields.Name || '';
    const describe = entry => `${isPhoto(entry) ? 'Photo' : `Cut piece${entry.want ? ` of ${entry.want}` : ''}`}${nameOf(entry.itemId) ? `: ${nameOf(entry.itemId)}` : ''}`;
    const isUnsaved = () => doc !== keptDoc && doc.pieces.length > 0;
    const mayDrop = () => !isUnsaved() || window.confirm('This collage has changes that aren’t saved. Leave them?');

    /* ---------- The collage ---------- */
    function paint() {
        if (!width) return;
        const height = width / RATIOS[doc.ratio].value, sharp = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(width * sharp);
        canvas.height = Math.round(height * sharp);
        const ctx = canvas.getContext('2d');
        ctx.scale(sharp, sharp);
        draw(ctx, doc, width);
        const all = boxes(doc, width);
        find('marks').replaceChildren(...all.filter(box => !imageFor(box.piece).image).map(box => {
            const { error } = imageFor(box.piece);
            const mark = element('span', error ? 'Couldn’t load' : isPhoto(box.piece) ? 'Loading…' : 'Cutting out…', 'collage-mark');
            mark.style.left = `${box.x}px`;
            mark.style.top = `${box.y}px`;
            return mark;
        }));
        const box = all.find(entry => entry.piece.id === chosen);
        outline.hidden = !box;
        if (!box) return;
        Object.assign(outline.style, { left: `${box.x - box.w / 2}px`, top: `${box.y - box.h / 2}px`, width: `${box.w}px`, height: `${box.h}px`, transform: `rotate(${box.turn || 0}deg)` });
        find('handle').hidden = isPhoto(box.piece);
    }
    function fit() {
        const ratio = RATIOS[doc.ratio].value;
        width = Math.floor(Math.max(120, Math.min(stage.clientWidth - 16, (stage.clientHeight - 16) * ratio)));
        paper.style.width = `${width}px`;
        paper.style.height = `${width / ratio}px`;
        paint();
    }
    /** Gives new cutouts a size that suits their shape, without that being a step for Undo. */
    function fitNew() {
        const fits = entry => unfitted.has(entry.id) && imageFor(entry).image;
        if (!doc.pieces.some(fits)) return;
        const wasKept = doc === keptDoc;
        doc = { ...doc, pieces: doc.pieces.map(entry => (fits(entry) ? { ...entry, w: fitWidth(imageFor(entry).image, RATIOS[doc.ratio].value) } : entry)) };
        doc.pieces.forEach(entry => { if (imageFor(entry).image) unfitted.delete(entry.id); });
        if (wasKept) keptDoc = doc;
    }
    const followed = new Set();
    function loadPieces() {
        for (const entry of doc.pieces) {
            const loading = imageFor(entry);
            if (loading.image || followed.has(loading)) continue;
            followed.add(loading);
            loading.then(() => {
                fitNew();
                paint();
                if (find('status').textContent === CUTTING && doc.pieces.every(other => imageFor(other).image)) say('');
            }, error => {
                if (!dialog.isConnected) return;
                say(`${describe(entry)}: ${error.message}`, true);
                showPieces();
            });
        }
    }
    /** Every change goes through here. Without `step` it joins the previous one (a drag, a slider) for Undo. */
    function change(next, { step = true, all = true } = {}) {
        if (step) history = [...history.slice(1 - MOST_UNDO), doc];
        const names = layoutNames(next.pieces.filter(isPhoto).length);
        doc = { ...next, layout: !names.length || names.includes(next.layout) ? next.layout : names[0] };
        if (!piece()) { chosen = ''; swapping = false; }
        if (all) show(); else paint();
    }
    const changePiece = (id, values, options) => { if ('w' in values) unfitted.delete(id); change({ ...doc, pieces: doc.pieces.map(entry => (entry.id === id ? { ...entry, ...values } : entry)) }, options); };
    const select = (id, { focus = false } = {}) => {
        if (chosen !== id) swapping = false;
        chosen = id;
        showTools(); showPieces(); showGroups(); paint();
        if (focus) canvas.focus();
    };
    const remove = id => { change({ ...doc, pieces: doc.pieces.filter(entry => entry.id !== id) }); canvas.focus(); };
    /** Earlier or later in the layout for a photo; further back or in front for a cutout. */
    function shift(id, by) {
        const moved = doc.pieces.find(entry => entry.id === id);
        const kind = doc.pieces.filter(entry => entry.kind === moved.kind);
        const other = kind[kind.indexOf(moved) + by];
        if (other) change({ ...doc, pieces: doc.pieces.map(entry => (entry === moved ? other : entry === other ? moved : entry)) });
    }
    /** Shows another part of a photo, as if its frame's picture was dragged this far. */
    function pan(entry, dx, dy, from = entry) {
        const { image } = imageFor(entry);
        const frame = boxes(doc, width).find(box => box.piece.id === entry.id);
        if (!image || !frame) return {};
        const { sw, sh } = cropFor(from, image, frame), scale = frame.w / sw;
        const spareX = (image.width - sw) * scale, spareY = (image.height - sh) * scale;
        return { fx: spareX > 1 ? limit(from.fx - (from.flip ? -dx : dx) / spareX, 0, 1) : from.fx, fy: spareY > 1 ? limit(from.fy - dy / spareY, 0, 1) : from.fy };
    }

    /* ---------- Dragging ---------- */
    const pointers = new Map();
    let drag = null;
    const spot = pointer => { const box = canvas.getBoundingClientRect(); return { x: pointer.clientX - box.left, y: pointer.clientY - box.top }; };
    const between = ([a, b]) => ({ distance: Math.hypot(b.x - a.x, b.y - a.y) || 1, angle: Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI });
    const startDrag = kind => {
        const spots = [...pointers.values()];
        drag = piece() ? { kind, from: piece(), start: spots[0], stretch: spots[1] && between(spots), moved: drag?.moved } : null;
    };
    const resized = (from, by, turned) => (isPhoto(from) ? { zoom: limit(from.zoom * by, 1, 4) } : { w: limit(from.w * by, 0.04, 2), turn: Math.round((from.turn + turned + 540) % 360 - 180) });
    paper.addEventListener('pointerdown', pointer => {
        if (busy || (pointer.pointerType === 'mouse' && pointer.button)) return;
        const at = spot(pointer);
        const onHandle = pointer.target === find('handle');
        if (!pointers.size) {
            drag = null;
            if (!onHandle) select(boxes(doc, width).reverse().find(box => isInside(box, at.x, at.y))?.piece.id || '');
        }
        pointers.set(pointer.pointerId, at);
        paper.setPointerCapture(pointer.pointerId);
        startDrag(onHandle ? 'handle' : 'move');
        canvas.focus({ preventScroll: true });
        pointer.preventDefault();
    });
    paper.addEventListener('pointermove', pointer => {
        if (!pointers.has(pointer.pointerId)) return;
        const at = spot(pointer);
        pointers.set(pointer.pointerId, at);
        if (!drag || busy) return;
        const { from, start, stretch } = drag;
        if (!drag.moved && Math.hypot(at.x - start.x, at.y - start.y) < 4) return;
        const height = width / RATIOS[doc.ratio].value;
        let values;
        if (stretch && pointers.size > 1) {
            const now = between([...pointers.values()]);
            values = resized(from, now.distance / stretch.distance, now.angle - stretch.angle);
        } else if (drag.kind === 'handle') {
            const middle = { x: from.x * width, y: from.y * height };
            const before = between([middle, start]), now = between([middle, at]);
            values = resized(from, now.distance / before.distance, now.angle - before.angle);
        } else if (isPhoto(from)) values = pan(piece(), at.x - start.x, at.y - start.y, from);
        else values = { x: limit(from.x + (at.x - start.x) / width, 0, 1), y: limit(from.y + (at.y - start.y) / height, 0, 1) };
        changePiece(from.id, values, { step: !drag.moved, all: false });
        drag.moved = true;
    });
    const endDrag = pointer => {
        if (!pointers.delete(pointer.pointerId)) return;
        if (pointers.size) startDrag('move');
        else { if (drag?.moved) show(); drag = null; }
    };
    for (const type of ['pointerup', 'pointercancel']) paper.addEventListener(type, endDrag);
    canvas.addEventListener('keydown', key => {
        const entry = piece();
        const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key.key];
        if (!entry || busy || key.ctrlKey || key.metaKey || key.altKey) return;
        if (way) {
            key.preventDefault();
            const [dx, dy] = way.map(value => value * (key.shiftKey ? 5 : 1));
            changePiece(entry.id, isPhoto(entry) ? pan(entry, dx * 8, dy * 8) : { x: limit(entry.x + dx / 100, 0, 1), y: limit(entry.y + dy / 100, 0, 1) }, { step: !key.repeat, all: false });
            find('undo').disabled = false;
        } else if (['Delete', 'Backspace'].includes(key.key)) { key.preventDefault(); remove(entry.id); }
    });

    /* ---------- Adding ---------- */
    function add(photo, asCutout = cutting) {
        if (busy) return;
        if (swapping && piece() && !asCutout) {
            swapping = false;
            changePiece(chosen, { url: photo.url, itemId: photo.itemId, zoom: 1, fx: 0.5, fy: 0.5 });
            return say('');
        }
        if (asCutout) return void cut(photo);
        const behind = isPaper() && doc.pieces.find(isPhoto);
        if (behind) {
            changePiece(behind.id, { url: photo.url, itemId: photo.itemId, zoom: 1, fx: 0.5, fy: 0.5, flip: false });
            return say('');
        }
        if (count('photo') >= MOST_PHOTOS) return say(`A collage can have up to ${MOST_PHOTOS} photos. Remove one first.`, true);
        chosen = crypto.randomUUID();
        change({ ...doc, pieces: [...doc.pieces, newPhoto(chosen, photo)] });
        say('');
    }
    /** Asks what to cut out of a photo and adds it, or cuts a piece that is there again. */
    async function cut(photo, entry = null) {
        if (!entry && count('cutout') >= MOST_CUTOUTS) return say(`A collage can have up to ${MOST_CUTOUTS} cut pieces. Remove one first.`, true);
        const choice = await pickCut(dialog, { url: photo.url, name: nameOf(photo.itemId) || 'The photo', box: entry?.box, want: entry?.want });
        if (!choice || !dialog.isConnected) return undefined;
        if (entry) {
            unfitted.add(entry.id);
            changePiece(entry.id, choice);
        } else {
            chosen = crypto.randomUUID();
            unfitted.add(chosen);
            change({ ...doc, pieces: [...doc.pieces, { ...newCutout(chosen, { ...photo, ...choice }), ...nextPlace(count('cutout')) }] });
        }
        startCuts();
        canvas.focus({ preventScroll: true });
        return undefined;
    }
    /** Says so while pieces are being cut, and first uploads photos the service can't reach. */
    function startCuts() {
        const waiting = doc.pieces.filter(entry => entry.kind === 'cutout' && !imageFor(entry).image);
        if (waiting.length) say(CUTTING);
        for (const entry of waiting.filter(({ url }) => !canCut(url))) void store(entry.url, entry.itemId).catch(error => say(error.message, true));
    }
    const isPaper = () => doc.style === 'paper';
    const itemGroups = () => { const items = groups.filter(group => group.itemId && !group.person); return place === 'plan' ? [null, ...items] : items; };
    /** To the other style and back; each remembers how it was. */
    function restyle(style) {
        if (style === doc.style) return;
        other[doc.style] = doc;
        let next = other[style] || fresh();
        if (!other[style] && style === 'paper') {
            next = paperCollage(itemGroups(), doc, () => crypto.randomUUID());
            next.pieces.forEach(entry => { if (entry.kind === 'cutout' && !doc.pieces.includes(entry)) unfitted.add(entry.id); });
        }
        chosen = '';
        change(next);
        say('');
        if (style !== 'paper') return;
        startCuts();
        if (!count('cutout')) say('There is only one photo so far. Tap it below to cut something out of it, or add others.');
    }
    const uploads = new Map();
    /** Puts a photo that isn't in our library (or is a video there, as its still) there, and uses that one from then on. */
    async function store(url, itemId) {
        if (!uploads.has(url)) uploads.set(url, photoData(url).then(data => uploadItemPhoto(data, itemId || 'collage-photo')).catch(error => { uploads.delete(url); throw error; }));
        const kept = await uploads.get(url);
        const use = value => ({ ...value, pieces: value.pieces.map(entry => (entry.url === url ? { ...entry, url: kept } : entry)) });
        const wasKept = doc === keptDoc;
        doc = use(doc);
        if (wasKept) keptDoc = doc;
        history = history.map(use);
        Object.keys(other).forEach(style => { other[style] = use(other[style]); });
        groups = groups.map(group => ({ ...group, photos: group.photos.map(photo => (photo === url ? kept : photo)) }));
        show();
    }
    async function takeFiles(files) {
        const notes = [];
        const device = groups.find(group => group.itemId === '') || { itemId: '', name: 'From this device', photos: [] };
        for (const file of files) {
            if (!file.type.startsWith('image/')) notes.push(`${file.name} isn’t a photo.`);
            else if (file.size > LARGEST_FILE) notes.push(`${file.name} is over 20 MB.`);
            else {
                try {
                    const url = await resizeImageForUpload(file);
                    if (device.photos.includes(url)) continue;
                    device.photos.push(url);
                    if (!cutting && !isPaper() && count('photo') < MOST_PHOTOS) add({ url, itemId: '' });
                } catch { notes.push(`${file.name} can’t be opened here. Try a JPEG or PNG.`); }
            }
        }
        if (device.photos.length && !groups.includes(device)) groups = [device, ...groups];
        show();
        if (notes.length) say(notes.join(' '), true);
    }

    /* ---------- The panel ---------- */
    const choices = (place, entries, now, pick) => find(place).replaceChildren(...entries.map(([value, label, picture]) => {
        const node = button(picture ? '' : label, () => pick(value), { label: picture ? label : '', className: 'collage-choice', pressed: value === now });
        if (picture) node.innerHTML = picture;
        return node;
    }));
    function showTools() {
        const entry = piece();
        const tools = find('tools');
        if (!entry) return tools.replaceChildren();
        const slider = (label, values) => {
            const row = element('label', label, 'collage-slider');
            const input = Object.assign(document.createElement('input'), { type: 'range', ...values.range });
            input.value = values.value;
            let first = true;
            input.addEventListener('input', () => { changePiece(entry.id, values.set(Number(input.value)), { step: first, all: false }); first = false; });
            input.addEventListener('change', () => { first = true; showHead(); });
            row.append(input);
            return row;
        };
        const kind = doc.pieces.filter(other => other.kind === entry.kind), at = kind.indexOf(entry);
        const step = (text, label, by) => {
            const node = button(text, () => shift(entry.id, by), { label });
            node.disabled = !kind[at + by];
            return node;
        };
        const flip = button('Flip', () => changePiece(entry.id, { flip: !entry.flip }), { pressed: entry.flip });
        const gone = button('Remove', () => remove(entry.id));
        if (isPhoto(entry)) {
            const swap = button(swapping ? 'Now tap a photo' : 'Swap', () => {
                swapping = !swapping;
                if (swapping) cutting = false;
                show();
                if (swapping) find('groups').scrollIntoView({ block: 'start', behavior: 'smooth' });
            }, { pressed: swapping });
            const moves = isPaper() ? [] : [step('←', 'Move it one place earlier', -1), step('→', 'Move it one place later', 1)];
            tools.replaceChildren(slider('Zoom', { range: { min: 1, max: 4, step: 0.05 }, value: entry.zoom, set: zoom => ({ zoom }) }), ...moves, flip, swap, gone);
        } else {
            const again = button('Cut again', () => void cut(entry, entry), { label: 'Cut something else out of this photo' });
            const paperEdge = button('Paper edge', () => changePiece(entry.id, { paper: !entry.paper }), { pressed: entry.paper });
            tools.replaceChildren(slider('Size', { range: { min: 0.04, max: 1.5, step: 0.01 }, value: entry.w, set: w => ({ w }) }), slider('Turn', { range: { min: -180, max: 180, step: 1 }, value: entry.turn, set: turn => ({ turn }) }),
                step('Back', 'Move it behind the next piece', -1), step('Front', 'Move it in front of the next piece', 1), flip, paperEdge, again, gone);
        }
        return undefined;
    }
    function showPieces() {
        find('pieces').replaceChildren(...doc.pieces.map(entry => {
            const row = document.createElement('li');
            row.append(button(describe(entry), () => select(entry.id, { focus: true }), { className: 'collage-piece', pressed: entry.id === chosen }));
            const { error } = imageFor(entry);
            if (error) row.append(element('small', error.message), button('Try again', () => { retryImage(entry); show(); }));
            return row;
        }));
    }
    let drawnGroups = '';
    function showGroups() {
        const filled = groups.filter(group => group.photos.length);
        const signature = JSON.stringify(filled.map(({ itemId, photos }) => [itemId, photos.map(photoKey)]));
        if (signature !== drawnGroups) { // drawn again only when there are other photos: there can be hundreds
            drawnGroups = signature;
            const thumbs = group => group.photos.map((url, index) => {
                const node = button('', () => {
                    const here = !cutting && !swapping && !isPaper() && doc.pieces.find(entry => isPhoto(entry) && photoKey(entry.url) === photoKey(url));
                    if (here) select(here.id); else add({ url, itemId: group.itemId });
                }, { label: 'Photo', className: 'collage-thumb' });
                Object.assign(node.dataset, { key: photoKey(url), name: group.person ? `the profile picture of ${group.name}` : `photo ${index + 1} of ${group.name}` });
                node.append(Object.assign(document.createElement('img'), { src: photoAddress(url, 240), alt: '', loading: 'lazy' }));
                if (group.person) node.append(element('span', group.name, 'collage-thumb-name'));
                return node;
            });
            const section = (title, nodes) => {
                const part = element('div', '', 'collage-group');
                const row = element('div', '', 'collage-row');
                row.append(...nodes);
                part.append(element('h4', title), row);
                return part;
            };
            const people = filled.filter(group => group.person);
            find('groups').replaceChildren(...filled.filter(group => !group.person).map(group => section(group.name, thumbs(group))),
                ...(people.length ? [section(place === 'plan' ? 'Collaborators’ profile pictures' : 'Your profile picture', people.flatMap(thumbs))] : []));
        }
        const used = new Set(doc.pieces.filter(entry => isPhoto(entry) !== cutting).map(entry => photoKey(entry.url)));
        for (const node of find('groups').querySelectorAll('.collage-thumb')) {
            const isUsed = used.has(node.dataset.key);
            node.classList.toggle('is-used', isUsed);
            node.title = `${cutting ? 'Cut out from' : swapping || isPaper() ? 'Use' : isUsed ? 'Select' : 'Add'} ${node.dataset.name}`;
            node.setAttribute('aria-label', node.title);
        }
    }
    function showSaved() {
        find('saved-section').hidden = !saved.length && !scene;
        const entries = saved.map((entry, index) => {
            const node = button('', () => { if (entry !== current && mayDrop()) open(entry.doc, entry); }, { label: `Open collage ${index + 1}, saved ${new Date(entry.updatedAt).toLocaleDateString()}`, className: 'collage-thumb', pressed: entry === current });
            node.append(Object.assign(document.createElement('img'), { src: photoAddress(entry.image, 240), alt: '' }));
            return node;
        });
        if (scene) entries.push(button('Earlier scene', () => { if (mayDrop()) open(scene); }, { className: 'collage-choice' }));
        entries.push(button('New', () => { if (mayDrop()) { open(fresh()); find('layouts').querySelector('button')?.focus(); } }, { className: 'collage-choice' }));
        if (current) {
            entries.push(button('Make a copy', () => { current = null; onPage = ''; keptDoc = null; show(); say('This is a copy now. Saving it keeps the first one as it is.'); }, { className: 'collage-choice' }));
            entries.push(button('Delete', async () => {
                if (!window.confirm('Delete this collage? Its picture stays wherever it is used.')) return;
                setBusy(true);
                try {
                    await api.deleteCollage(subject, current.id);
                    saved = saved.filter(entry => entry !== current);
                    open(fresh());
                    say('Deleted.');
                } catch (error) { say(error.message, true); }
                setBusy(false);
            }, { className: 'collage-choice' }));
        }
        find('saved').replaceChildren(...entries);
    }
    function showHead() {
        find('undo').disabled = busy || !history.length;
        find('save').disabled = busy || !maySave || !doc.pieces.length;
        find('download').disabled = busy || !doc.pieces.length;
    }
    /** Draws everything again, with the focus on the control it was on. */
    function show() {
        const focused = document.activeElement?.closest('.collage-row, [data-tools], [data-pieces]');
        const controls = () => [...focused.querySelectorAll('button, input')];
        const at = focused ? controls().indexOf(document.activeElement) : -1;
        render();
        if (at >= 0 && !focused.contains(document.activeElement)) (controls()[at] || controls().at(-1) || canvas).focus({ preventScroll: true });
    }
    let drawnStyle = '';
    function render() {
        const photos = count('photo');
        loadPieces();
        const paper = isPaper();
        if (drawnStyle !== doc.style) { drawnStyle = doc.style; cutting = paper; } // also after Undo
        choices('styles', [['photos', 'Photo layout'], ['paper', 'Paper cut']], doc.style, restyle);
        find('layouts').hidden = paper;
        choices('layouts', photos ? layoutNames(photos).map(layout => [layout, LAYOUT_LABELS[layout], layoutPicture(layout, photos, doc.ratio)]) : [], doc.layout, layout => change({ ...doc, layout }));
        choices('ratios', Object.entries(RATIOS).map(([value, { label }]) => [value, label]), doc.ratio, ratio => change({ ...doc, ratio }));
        choices('gaps', Object.keys(GAPS).map(gap => [gap, GAP_LABELS[gap]]), doc.gap, gap => change({ ...doc, gap }));
        find('gaps').hidden = paper || doc.layout === 'scrapbook' || !photos;
        find('colour').value = doc.colour;
        find('colour').parentElement.hidden = paper && photos > 0; // the background covers it
        choices('modes', paper ? [[true, 'Cut a piece'], [false, 'Change background']] : [[false, 'Photos'], [true, 'Cut pieces']], cutting, value => { cutting = value; swapping = false; show(); });
        find('note').textContent = cutting ? 'Tap a photo, then the thing in it to cut out.' : paper ? 'Tap the photo to put behind the pieces.' : '';
        find('empty').hidden = doc.pieces.length > 0;
        find('empty').textContent = busy ? 'Getting the photos…' : groups.some(group => group.photos.length) ? 'Tap a photo to add it.' : 'There are no photos here yet. Add some from this device, or from another item.';
        canvas.setAttribute('aria-label', doc.pieces.length ? `Collage: ${doc.pieces.map(describe).join(', ')}` : 'Empty collage');
        showSaved(); showTools(); showPieces(); showGroups(); showHead();
        fit();
    }
    function setBusy(value) {
        busy = value;
        dialog.querySelector('.collage-body').inert = value;
        find('close').disabled = value && Boolean(dialog.dataset.saving);
        showHead();
    }
    const fresh = () => newCollage(pickPhotos(itemGroups()).map(photo => newPhoto(crypto.randomUUID(), photo)));
    function open(next, from = null) {
        doc = keptDoc = { style: 'photos', ...next };
        history = [];
        unfitted.clear();
        Object.keys(other).forEach(style => delete other[style]);
        drawnStyle = '';
        chosen = '';
        swapping = false;
        current = from;
        onPage = from?.image || '';
        show();
    }

    /* ---------- Keeping it ---------- */
    const wantsMain = () => Boolean(dialog.querySelector('[name="main"]')?.checked);
    const wantsEvent = () => Boolean(dialog.querySelector('[name="event"]')?.checked);
    function showWhere() {
        const check = (key, text, checked = false) => {
            const row = element('label', '', 'collage-check');
            row.append(Object.assign(document.createElement('input'), { type: 'checkbox', name: key, checked }), text);
            return row;
        };
        const rows = [];
        if (!signedIn) rows.push(element('small', 'Sign in to save collages. You can download this one.'));
        else if (!maySave) rows.push(element('small', 'This is a preview: an item’s collage can only be saved on the live site. You can download it.'));
        else if (place !== 'plan') rows.push(check('main', 'Make main photo', !groups[0]?.photos.length));
        else if (published && api.userHasPublishPermission()) {
            const main = check('main', 'Make main photo');
            const addTo = check('event', 'Add to the published event’s photos');
            main.hidden = true;
            addTo.firstChild.addEventListener('change', () => { main.hidden = !addTo.firstChild.checked; });
            rows.push(addTo, main);
        }
        find('where').replaceChildren(...rows);
    }
    /** Uploads the photos the picture needs: for a cutout, always; for others, to save the collage. */
    async function storeAll(needed = () => false) {
        for (const entry of doc.pieces.filter(one => needed(one) || (one.kind === 'cutout' && !canCut(one.url)))) {
            say('Uploading photos…');
            await store(entry.url, entry.itemId);
        }
    }
    async function makePicture() {
        say(doc.pieces.some(entry => !imageFor(entry).image) ? 'Waiting for the last pieces…' : 'Making the picture…');
        await Promise.all(doc.pieces.map(imageFor));
        fitNew();
        return renderPicture(doc);
    }
    async function save() {
        const target = place === 'plan' ? (wantsEvent() ? published.id : '') : record.id;
        const id = current?.id || crypto.randomUUID();
        await storeAll(({ url }) => !inLibrary(url));
        const picture = await makePicture();
        say('Saving…');
        const image = await uploadItemPhoto(picture, `collage-${id}`);
        const before = onPage;
        const kept = await api.saveCollage(subject, { id, doc, image });
        saved = [kept, ...saved.filter(entry => entry.id !== kept.id)];
        current = kept;
        keptDoc = doc;
        if (!target) return 'Saved to this plan.';
        try {
            const options = { main: wantsMain(), replaces: before };
            if (place === 'item') await api.addItemPhoto(record, image, options);
            else await api.addEventPhoto(target, image, options);
        } catch (error) {
            keptDoc = null; // so closing asks, and saving again adds it
            throw new Error(`The collage is saved, but not yet among the photos: ${error.message}`);
        }
        onPage = image;
        changed = true;
        return wantsMain() ? 'Saved. It is the main photo now.' : 'Saved. It is with the other photos now.';
    }
    async function run(task) {
        if (busy) return;
        const focused = document.activeElement;
        dialog.dataset.saving = 'true';
        setBusy(true);
        try { say(await task()); } catch (error) {
            console.error('[collage]', error);
            say(error.message, true);
        }
        delete dialog.dataset.saving;
        setBusy(false);
        show();
        focused?.focus();
    }
    async function download() {
        await storeAll();
        const picture = await makePicture();
        Object.assign(document.createElement('a'), { href: picture, download: `${(name || 'collage').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'collage'}-collage.jpg` }).click();
        return 'Downloaded.';
    }

    /* ---------- The dialog ---------- */
    const close = () => { if (!dialog.dataset.saving && mayDrop()) dialog.close(); };
    find('close').addEventListener('click', close);
    find('undo').addEventListener('click', () => { if (!history.length || busy) return; doc = history.at(-1); history = history.slice(0, -1); if (!piece()) chosen = ''; show(); if (find('undo').disabled) canvas.focus(); });
    find('save').addEventListener('click', () => run(save));
    find('download').addEventListener('click', () => run(download));
    let colouring = false;
    find('colour').addEventListener('input', () => { change({ ...doc, colour: find('colour').value }, { step: !colouring, all: false }); colouring = true; showHead(); });
    find('colour').addEventListener('change', () => { colouring = false; });
    dialog.querySelector('#collage-files').addEventListener('change', ({ target }) => { const files = [...target.files]; target.value = ''; void takeFiles(files); });
    find('search').addEventListener('input', () => find('found').replaceChildren(...findItems(find('search').value, groups.map(group => group.itemId)).map(found => button(found.fields.Name, async () => {
        find('search').value = '';
        find('found').replaceChildren();
        say(`Getting the photos of ${found.fields.Name}…`);
        const group = await groupOf(found);
        if (!groups.some(other => other.itemId === group.itemId)) groups = [...groups, group];
        showGroups();
        say(group.photos.length ? `${group.name} is in the list.` : `${group.name} has no photos of its own.`);
        find('groups').lastElementChild?.scrollIntoView({ block: 'nearest' });
    }, { className: 'collage-choice' }))));
    dialog.addEventListener('keydown', key => {
        key.stopPropagation(); // the page's own shortcuts
        if ((key.ctrlKey || key.metaKey) && !key.shiftKey && key.key.toLowerCase() === 'z' && !key.target.matches('input[type="text"], input[type="search"]')) { key.preventDefault(); find('undo').click(); }
    });
    dialog.addEventListener('cancel', cancel => { if (cancel.target === dialog) { cancel.preventDefault(); close(); } });
    const warn = leaving => { if (isUnsaved() || dialog.dataset.saving) leaving.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    const sizes = new ResizeObserver(fit);
    const closed = new Promise(resolve => dialog.addEventListener('close', () => {
        sizes.disconnect();
        window.removeEventListener('beforeunload', warn);
        dialog.remove();
        trigger?.focus?.();
        resolve(changed);
    }, { once: true }));

    document.body.append(dialog);
    dialog.showModal();
    sizes.observe(stage);
    setBusy(true);
    show();
    say('Getting the photos…');
    const problem = [];
    let people;
    [groups, people, saved, published] = await Promise.all([
        collagePhotos(record),
        collagePeople(record).catch(() => []),
        signedIn ? api.fetchCollages(subject).catch(error => { problem.push(error.message); return []; }) : [],
        Promise.resolve(event).catch(() => null)
    ]);
    if (!dialog.isConnected) return closed;
    setBusy(false);
    showWhere();
    groups = [...groups, ...people];
    if (saved.length) open(saved[0].doc, saved[0]);
    else open(scene || fresh());
    say(problem.join(' '), problem.length > 0);
    return closed;
}

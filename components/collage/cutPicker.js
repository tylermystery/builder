// "What to cut out": one photo, large, to tap or draw a box around the thing in it that is wanted.
// The image service removes the background within that box (cutoutAddress in collageDraw.js).
import { boxAround, cleanBox, cleanWant } from '../../utils/collage.mjs';
import { element } from '../packages/packageView.js';
import { photoAddress } from './collageDraw.js';

const limit = (value, low, high) => Math.min(high, Math.max(low, value));
const SMALLEST = 0.04;

/** Resolves to { box, want }, or null when nothing was chosen. `box` is [x, y, w, h] in parts of the photo, or null for all of it. */
export function pickCut(host, { url, name, box = null, want = '' }) {
    const dialog = element('dialog', '', 'collage-cutter');
    dialog.setAttribute('aria-labelledby', 'collage-cutter-title');
    dialog.innerHTML = `
        <h2 id="collage-cutter-title">What should be cut out?</h2>
        <p id="collage-cutter-help">Tap the thing in the photo, or drag a box around it. Its background is removed.</p>
        <div class="collage-cutter-stage">
            <div class="collage-cutter-photo" data-photo>
                <img alt="" draggable="false">
                <div class="collage-cutter-box" data-box tabindex="0" role="application" aria-label="Box around what to cut out. Arrow keys move it; with Shift, they resize it." aria-describedby="collage-cutter-help" hidden>
                    <span data-corner="0,0"></span><span data-corner="1,0"></span><span data-corner="0,1"></span><span data-corner="1,1"></span>
                </div>
            </div>
        </div>
        <details><summary>Or describe it</summary><label>What it is <input type="text" maxlength="60" placeholder="For example taco bar"></label></details>
        <div class="collage-cutter-actions">
            <button type="button" data-cancel>Cancel</button>
            <button type="button" data-whole title="Cut out whatever stands out in the whole photo">Main subject</button>
            <button type="button" data-cut>Cut it out</button>
        </div>`;
    const find = key => dialog.querySelector(`[data-${key}]`);
    const photo = find('photo'), frame = find('box'), words = dialog.querySelector('input');
    const image = photo.querySelector('img');
    image.src = photoAddress(url);
    image.alt = name;
    words.value = want;
    dialog.querySelector('details').open = Boolean(want);
    let area = box;

    function draw() {
        frame.hidden = !area;
        find('whole').hidden = Boolean(words.value.trim());
        find('cut').disabled = !area && !words.value.trim();
        if (area) ['left', 'top', 'width', 'height'].forEach((side, index) => { frame.style[side] = `${area[index] * 100}%`; });
    }
    const spot = pointer => { const edges = image.getBoundingClientRect(); return [limit((pointer.clientX - edges.left) / edges.width, 0, 1), limit((pointer.clientY - edges.top) / edges.height, 0, 1)]; };
    const between = ([ax, ay], [bx, by]) => [Math.min(ax, bx), Math.min(ay, by), Math.abs(ax - bx), Math.abs(ay - by)];

    let drag = null;
    photo.addEventListener('pointerdown', pointer => {
        if (drag || (pointer.pointerType === 'mouse' && pointer.button)) return;
        pointer.preventDefault();
        const at = spot(pointer), corner = pointer.target.dataset.corner?.split(',').map(Number);
        drag = {
            id: pointer.pointerId, at, before: area, x: pointer.clientX, y: pointer.clientY, moved: false, corner,
            // A corner keeps the opposite one in place; inside the box moves it; anywhere else draws a new one.
            from: corner ? [area[0] + area[2] * (1 - corner[0]), area[1] + area[3] * (1 - corner[1])] : at,
            moves: !corner && frame.contains(pointer.target)
        };
        photo.setPointerCapture(pointer.pointerId);
    });
    photo.addEventListener('pointermove', pointer => {
        if (drag?.id !== pointer.pointerId) return;
        if (!drag.moved && Math.hypot(pointer.clientX - drag.x, pointer.clientY - drag.y) < 6) return;
        drag.moved = true;
        const at = spot(pointer);
        if (drag.moves) {
            const [x, y, w, h] = drag.before;
            area = [limit(x + at[0] - drag.at[0], 0, 1 - w), limit(y + at[1] - drag.at[1], 0, 1 - h), w, h];
        } else area = between(drag.from, at);
        draw();
    });
    const end = pointer => {
        if (drag?.id !== pointer.pointerId) return;
        if (!drag.moved && pointer.type === 'pointerup' && !drag.corner) area = boxAround(drag.at, image.naturalWidth / image.naturalHeight || 1);
        else if (area && (area[2] < SMALLEST || area[3] < SMALLEST)) area = drag.before;
        drag = null;
        draw();
        if (area) frame.focus({ preventScroll: true });
    };
    for (const type of ['pointerup', 'pointercancel']) photo.addEventListener(type, end);
    frame.addEventListener('keydown', key => {
        const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key.key];
        if (!way) return;
        key.preventDefault();
        const [x, y, w, h] = area, [dx, dy] = way.map(value => value * 0.02);
        area = key.shiftKey ? [x, y, limit(w + dx, SMALLEST, 1 - x), limit(h + dy, SMALLEST, 1 - y)] : [limit(x + dx, 0, 1 - w), limit(y + dy, 0, 1 - h), w, h];
        draw();
    });
    // For the keyboard: a box in the middle to start from.
    photo.tabIndex = 0;
    photo.setAttribute('role', 'button');
    photo.setAttribute('aria-label', `${name}. Press Enter for a box to move.`);
    photo.addEventListener('keydown', key => {
        if (key.target !== photo || !['Enter', ' '].includes(key.key)) return;
        key.preventDefault();
        area ||= boxAround([0.5, 0.5], image.naturalWidth / image.naturalHeight || 1);
        draw();
        frame.focus();
    });
    words.addEventListener('input', draw);
    words.addEventListener('keydown', key => { if (key.key === 'Enter' && !find('cut').disabled) { key.preventDefault(); find('cut').click(); } });

    return new Promise(resolve => {
        let result = null;
        const finish = value => { result = value; dialog.close(); };
        find('cancel').addEventListener('click', () => dialog.close());
        find('whole').addEventListener('click', () => finish({ box: null, want: '' }));
        find('cut').addEventListener('click', () => finish({ box: cleanBox(area), want: cleanWant(words.value) }));
        dialog.addEventListener('close', () => { dialog.remove(); resolve(result); }, { once: true });
        host.append(dialog);
        draw();
        dialog.showModal();
    });
}

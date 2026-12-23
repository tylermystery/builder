// The bar shown when a store is opened from a style preview link. Lets a publisher flip
// through presets and move the plan from just started to complete, without saving anything
// or touching the plan itself.
import { PRESETS, PANELS, completeStyle, decodeStyle, encodeStyle } from '../utils/storeStyle.mjs';
import { showStyle } from './storeStyle.js';
import { setManualProgress, setManualCrystal, pulse } from './planAtmosphere.js';

export function mountStylePreview({ saved, start }) {
    if (document.getElementById('style-preview-bar')) return;
    const bar = document.createElement('div');
    bar.id = 'style-preview-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Style preview');

    const caption = text => Object.assign(document.createElement('span'), { textContent: text });
    const select = document.createElement('select');
    const current = PRESETS.some(p => p.id === start) ? [] : [new Option('Your mix', start)];
    select.append(...current, ...PRESETS.map(p => new Option(p.label, p.id)));
    select.value = start;
    const pick = document.createElement('label');
    pick.append(caption('Style'), select);

    const stage = Object.assign(document.createElement('input'), { type: 'range', min: '0', max: '100', value: '30' });
    const move = document.createElement('label');
    move.append(caption('Plan progress'), stage);

    const exit = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Exit' });

    const panels = document.createElement('select');
    panels.append(...PANELS.map(p => new Option(p.label, p.id)));
    panels.value = completeStyle(decodeStyle(start)).panels;
    const look = document.createElement('label');
    look.append(caption('Panels'), panels);

    // Panels stay as chosen while flipping through presets.
    const update = () => {
        const style = { ...decodeStyle(select.value), panels: panels.value };
        showStyle(style);
        const url = new URL(window.location.href);
        url.searchParams.set('stylePreview', encodeStyle(style));
        history.replaceState(history.state, '', url);
    };
    select.addEventListener('change', update);
    panels.addEventListener('change', update);
    let last = 30;
    stage.addEventListener('input', () => {
        const value = Number(stage.value);
        setManualProgress(value / 100);
        // Crystals form over the last stretch, as they do on a paid, finished plan.
        setManualCrystal(Math.max(0, (value - 45) / 55));
        pulse(value < last ? -1 : 1, 0.12);
        last = value;
    });
    exit.setAttribute('aria-label', 'Exit style preview');
    exit.addEventListener('click', () => {
        setManualProgress(null);
        setManualCrystal(null);
        showStyle(saved);
        const url = new URL(window.location.href);
        url.searchParams.delete('stylePreview');
        history.replaceState(history.state, '', url);
        bar.remove();
    });

    bar.append(pick, look, move, exit);
    document.body.append(bar);
}

// The "Store style" picker on the store dashboard, and an event's own look in "Event & tickets": presets, then each part on its own, with
// a live sample drawn by the same background renderer and colours the store uses.
import {
    PRESETS, STYLE_PARTS, COLOR_ROLES, PALETTES, completeStyle, normalizeStyle, presetFor, resolvePalette,
    styleVariables, fontStylesheet, atmosphereLook, encodeStyle, isClassicStyle,
} from '../utils/storeStyle.mjs';
import { createAtmosphereRenderer } from './effects/storeEffects.js';
import { fluidShaderSource } from './effects/fluid.js';

const RAINBOW = ['#21d07a', '#2f7bff', '#a03cf0', '#ff4fa0', '#ffb52e'];
const swatchColours = style => resolvePalette(style)?.bg || RAINBOW;
const stripes = colours => `linear-gradient(90deg, ${colours.map((c, i) => `${c} ${i * 20}% ${(i + 1) * 20}%`).join(', ')})`;
const make = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
};

/** Without a store there is no link to try it there. */
export function buildStyleControl({ id, storeId = null, label = 'Store style' }) {
    let style = completeStyle('');
    let customColours = null; // kept while other palettes are tried
    const control = make('div', { id, className: 'style-editor' });
    control.setAttribute('role', 'group');
    control.setAttribute('aria-label', label);

    // ---- Sample ----
    const canvas = make('canvas', { width: 640, height: 300 });
    canvas.setAttribute('aria-hidden', 'true');
    const sampleName = make('strong', { className: 'style-sample-title' });
    const sample = make('div', { className: 'style-sample' }, canvas,
        make('div', { className: 'style-sample-card' }, sampleName,
            make('p', { textContent: 'How headings, text and buttons look on a card.' }),
            make('div', { className: 'style-sample-row' },
                make('span', { className: 'style-sample-button', textContent: storeId ? 'Add to plan' : 'Get tickets' }),
                make('span', { className: 'style-sample-badge', textContent: storeId ? '12 items' : 'You’re going' }))));
    const stage = make('input', { type: 'range', min: '0', max: '100', value: '25', className: 'style-stage' });
    const stageLabel = make('label', { className: 'style-stage-label' }, make('span', { textContent: 'Plan just started' }), stage, make('span', { textContent: 'Plan complete' }));
    stage.setAttribute('aria-label', 'Plan progress in the sample');
    const openLink = make('a', { className: 'btn-secondary style-open', target: '_blank', rel: 'noopener', textContent: 'Try it on your store' });

    let renderer;
    let queued = false;
    const draw = () => {
        queued = false;
        if (renderer === undefined) {
            const gl = canvas.getContext('webgl');
            renderer = gl ? createAtmosphereRenderer(gl, fluidShaderSource) : null;
        }
        const at = Number(stage.value) / 100;
        const crystal = Math.max(0, (at - 0.45) / 0.55);
        renderer?.draw(canvas.width, canvas.height, 0,
            { progress: at, crystal, energy: 0, spin: at * 6, seed: 0.37, shimmer: crystal, shimmerPhase: 0.3 }, atmosphereLook(style));
        if (!renderer) sample.style.background = stripes(swatchColours(style));
    };
    // The section starts closed; drawing waits until it is on screen.
    let visible = false;
    const queueDraw = () => { if (visible && !queued) { queued = true; requestAnimationFrame(draw); } };
    new IntersectionObserver(entries => { visible = entries.some(e => e.isIntersecting); queueDraw(); }).observe(sample);
    stage.addEventListener('input', event => { event.stopPropagation(); queueDraw(); });
    stage.addEventListener('change', event => event.stopPropagation());

    // ---- Presets ----
    const presetButtons = PRESETS.map(p => {
        const chip = make('span', { className: 'style-swatch' });
        chip.style.background = stripes(swatchColours(p.style));
        const button = make('button', { type: 'button', className: 'style-preset' }, chip, make('span', { textContent: p.label }));
        button.addEventListener('click', () => choose({ ...p.style }));
        return { preset: p, button };
    });

    // ---- Parts ----
    const partInputs = new Map();
    const parts = STYLE_PARTS.filter(part => part.key !== 'palette').map(part => {
        const select = make('select', { id: `${id}-${part.key}` }, ...part.options.map(o => new Option(o.label, o.id)));
        const note = make('p', { className: 'settings-help' });
        select.addEventListener('change', event => { event.stopPropagation(); choose({ ...style, [part.key]: select.value }); });
        partInputs.set(part.key, { select, note, part });
        return make('div', { className: 'style-part' }, make('label', { className: 'settings-label', htmlFor: select.id, textContent: part.label }), select, note);
    });

    const paletteButtons = PALETTES.map(p => {
        const chip = make('span', { className: 'style-swatch' });
        const button = make('button', { type: 'button', className: 'style-palette' }, chip, make('span', { textContent: p.label }));
        button.addEventListener('click', () => {
            if (p.id !== 'custom') { choose({ ...style, palette: p.id }); return; }
            // Start from the colours on screen, so this is a change to them, not a jump.
            const now = resolvePalette(style);
            choose({ ...style, palette: 'custom', colors: customColours || (now && { main: now.main, second: now.second, accent: now.accent }) || {} });
        });
        return { palette: p, chip, button };
    });
    const colourInputs = COLOR_ROLES.map(({ key, label, note }) => {
        const input = make('input', { type: 'color', id: `${id}-colour-${key}` });
        input.addEventListener('input', event => { event.stopPropagation(); choose({ ...style, colors: { ...style.colors, [key]: input.value } }); });
        input.addEventListener('change', event => event.stopPropagation());
        return { key, input, node: make('label', { className: 'style-colour' }, input, make('span', {}, make('strong', { textContent: label }), make('small', { textContent: note }))) };
    });
    const customRow = make('div', { className: 'style-custom' }, ...colourInputs.map(c => c.node),
        make('p', { className: 'settings-help', textContent: 'Colours too pale to read as text or on a button are darkened there. The background keeps your exact colours.' }));

    function render() {
        const match = presetFor(style);
        for (const { preset, button } of presetButtons) button.setAttribute('aria-pressed', String(match?.id === preset.id));
        for (const { select, note, part } of partInputs.values()) {
            select.value = style[part.key];
            note.textContent = part.options.find(o => o.id === style[part.key])?.note || '';
        }
        for (const { palette, chip, button } of paletteButtons) {
            button.setAttribute('aria-pressed', String(style.palette === palette.id));
            chip.style.background = stripes(swatchColours(palette.id === 'custom' ? { palette: 'custom', colors: style.colors || customColours } : { palette: palette.id }));
        }
        customRow.hidden = style.palette !== 'custom';
        if (style.colors) for (const { key, input } of colourInputs) input.value = style.colors[key];

        sample.removeAttribute('style');
        for (const [name, value] of Object.entries(styleVariables(style, { dark: document.documentElement.dataset.theme === 'dark' }))) sample.style.setProperty(name, value);
        sample.dataset.buttons = style.buttons;
        sample.dataset.frames = style.frames;
        sampleName.textContent = match && !isClassicStyle(style) ? match.label : isClassicStyle(style) ? 'Original look' : 'Your mix';
        const href = fontStylesheet(style);
        if (href && ![...document.styleSheets].some(sheet => sheet.href === href)) document.head.append(make('link', { rel: 'stylesheet', href }));
        openLink.href = `/?shopId=${encodeURIComponent(storeId)}&stylePreview=${encodeURIComponent(encodeStyle(style))}`;
        queueDraw();
    }
    function choose(next) {
        style = completeStyle(next);
        if (style.colors) customColours = style.colors;
        render();
        control.dispatchEvent(new Event('change'));
    }

    control._getStyle = () => normalizeStyle(style) || '';
    control._setStyle = value => { style = completeStyle(value); customColours = style.colors || null; render(); };

    control.append(
        make('div', { className: 'style-stagebox' }, sample, make('div', { className: 'style-sample-tools' }, stageLabel, storeId && openLink)),
        make('span', { className: 'settings-label', textContent: 'Presets' }),
        make('div', { className: 'style-presets' }, ...presetButtons.map(p => p.button)),
        make('span', { className: 'settings-label', textContent: 'Palette' }),
        make('div', { className: 'style-presets' }, ...paletteButtons.map(p => p.button)),
        customRow,
        make('div', { className: 'style-parts' }, ...parts),
    );
    render();
    return control;
}

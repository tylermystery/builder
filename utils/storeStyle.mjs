// Store styling: the backgrounds, palettes, type, buttons and frames a store can
// choose, the presets that bundle them, and the colours each choice resolves to.
//
// Shared by the store dashboard (pickers), /api/store-settings (validation) and the
// app (applying a store's look). A store with no saved style keeps the original look;
// every part also has its own `classic` choice.
//
// A saved style only ever holds ids from the lists below and #rrggbb colours, so it is
// safe to accept from a link (?stylePreview=) and to write into the page.

export const STYLE_PATH = ['style'];

export const EFFECTS = [
    { id: 'classic', label: 'Vortex', note: 'Bands of colour turning around the centre.' },
    { id: 'aurora', label: 'Aurora', note: 'Tall curtains of light that set into prisms.' },
    { id: 'tide', label: 'Tide', note: 'Rolling waves that set into cut diamonds.' },
    { id: 'silk', label: 'Silk', note: 'Folded, marbled cloth that sets into gemstone.' },
    { id: 'lanterns', label: 'Lanterns', note: 'Drifting soft lights that set into honeycomb.' },
    { id: 'contours', label: 'Contours', note: 'Map lines that set into low-poly terrain.' },
    { id: 'glow', label: 'Glow', note: 'The calmest: wide soft colour that sets into triangles.' },
];

// `bg` is the background's colour loop (the plan's journey travels around it).
// main: buttons and links. second: the other end of button gradients.
// accent: badges and highlights. surface: panels and cards. ink: text.
const palette = (id, label, bg, main, second, accent, surface, ink) => ({ id, label, bg, main, second, accent, surface, ink });
export const PALETTES = [
    { id: 'classic', label: 'Rainbow (original)' },
    palette('midnight', 'Midnight', ['#0b1033', '#241a5e', '#5b2a86', '#c79a3b', '#171446'], '#3a2a86', '#7a2f7d', '#e0b04c', '#f6f4fb', '#1c1838'),
    palette('sunset', 'Sunset', ['#5c1a4a', '#c2314f', '#f2784b', '#fbc56d', '#93305f'], '#b52a4c', '#8f3a78', '#f7b148', '#fff7f0', '#3a1a2a'),
    palette('lagoon', 'Lagoon', ['#05364f', '#0b7a8c', '#4cc3b4', '#d6efd6', '#0f5b85'], '#0a6b80', '#12508a', '#ffb067', '#f1faf9', '#0f2f3c'),
    palette('boreal', 'Boreal', ['#07162e', '#0e4a55', '#2bbf8a', '#8e6bd8', '#132a5a'], '#0c6a5e', '#4c4aa8', '#7be0b2', '#f2f9f7', '#10272f'),
    palette('forest', 'Forest', ['#1d3323', '#3f6b3c', '#93a862', '#e6d9a8', '#5b4a2c'], '#35602f', '#6b5526', '#d9963a', '#f8f7ee', '#22301f'),
    palette('ember', 'Ember', ['#33121c', '#7a1f24', '#d2491f', '#f6a63a', '#571a3e'], '#a8321a', '#6d1c3f', '#f6b23f', '#fdf5ef', '#2c1518'),
    palette('blossom', 'Blossom', ['#f7c9d4', '#e78fae', '#b9a3e3', '#fbe6cf', '#9cc9b4'], '#a83a6c', '#7353b0', '#f3b6a0', '#fff8f9', '#3f2436'),
    palette('gallery', 'Gallery', ['#e9e6df', '#b9b5ab', '#6f6d68', '#d8c9b0', '#f4f2ec'], '#33322f', '#5e594f', '#b5532e', '#fbfaf7', '#22211f'),
    palette('arcade', 'Arcade', ['#12062e', '#5a10b8', '#ff2fa0', '#1fd4e8', '#2a0f73'], '#6a1fc4', '#b8167c', '#2fe0ee', '#f8f4ff', '#1f1238'),
    palette('citrus', 'Citrus', ['#ffd84a', '#ff9d2e', '#f2603c', '#b7d84b', '#2fa779'], '#b8421a', '#1d7a57', '#ffd23f', '#fffbed', '#33261a'),
    palette('copper', 'Copper & Steel', ['#1f2a33', '#4b5f6e', '#a9b8bf', '#c4713a', '#6a3a22'], '#8f4a20', '#38505f', '#e0a05f', '#f6f7f7', '#20292f'),
    palette('royal', 'Royal', ['#101c5e', '#2545b8', '#6fa3ff', '#e9edff', '#4a2a9c'], '#2343b0', '#5a2f9e', '#f5c451', '#f5f7ff', '#161d42'),
    { id: 'custom', label: 'Your own colours' },
];

const SYSTEM = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const EMOJI = '"Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol"';
const font = (id, label, heading, body, query, fallback = 'sans-serif') => ({
    id, label, query,
    heading: `"${heading}", ${fallback}, ${EMOJI}`,
    body: body ? `"${body}", ${SYSTEM}, ${EMOJI}` : `${SYSTEM}, ${EMOJI}`,
});
export const FONTS = [
    { id: 'classic', label: 'System (original)' },
    font('editorial', 'Editorial', 'Fraunces', 'Source Sans 3', 'family=Fraunces:wght@600&family=Source+Sans+3:wght@400;600;700', 'Georgia, serif'),
    font('friendly', 'Friendly', 'Fredoka', 'Nunito', 'family=Fredoka:wght@600&family=Nunito:wght@400;600;700'),
    font('poster', 'Poster', 'Anton', 'Barlow', 'family=Anton&family=Barlow:wght@400;600;700', 'Impact, sans-serif'),
    font('deco', 'Deco', 'Limelight', 'Josefin Sans', 'family=Limelight&family=Josefin+Sans:wght@400;600;700', 'Georgia, serif'),
    font('fieldbook', 'Field book', 'Zilla Slab', 'Zilla Slab', 'family=Zilla+Slab:wght@400;600;700', 'Georgia, serif'),
    font('technical', 'Technical', 'Space Grotesk', 'Space Grotesk', 'family=Space+Grotesk:wght@400;600;700'),
];

export const BUTTONS = [
    { id: 'classic', label: 'Original' },
    { id: 'pill', label: 'Pill' },
    { id: 'square', label: 'Square' },
    { id: 'outline', label: 'Outline' },
    { id: 'raised', label: 'Raised' },
];

export const FRAMES = [
    { id: 'classic', label: 'Original' },
    { id: 'soft', label: 'Soft' },
    { id: 'crisp', label: 'Crisp' },
    { id: 'framed', label: 'Framed' },
    { id: 'floating', label: 'Floating' },
];

export const STYLE_PARTS = [
    { key: 'effect', label: 'Background', options: EFFECTS },
    { key: 'palette', label: 'Palette', options: PALETTES },
    { key: 'font', label: 'Fonts', options: FONTS },
    { key: 'buttons', label: 'Buttons', options: BUTTONS },
    { key: 'frames', label: 'Frames', options: FRAMES },
];
export const COLOR_ROLES = [
    { key: 'main', label: 'Main', note: 'Buttons and links' },
    { key: 'second', label: 'Second', note: 'Gradients and background' },
    { key: 'accent', label: 'Accent', note: 'Badges and highlights' },
];

const preset = (id, label, effect, paletteId, fontId, buttons, frames) => ({ id, label, style: { effect, palette: paletteId, font: fontId, buttons, frames } });
export const PRESETS = [
    preset('classic', 'Original', 'classic', 'classic', 'classic', 'classic', 'classic'),
    preset('mystery', 'Midnight Mystery', 'silk', 'midnight', 'deco', 'square', 'framed'),
    preset('golden-hour', 'Golden Hour', 'glow', 'sunset', 'editorial', 'pill', 'soft'),
    preset('coastline', 'Coastline', 'tide', 'lagoon', 'friendly', 'pill', 'soft'),
    preset('northern-lights', 'Northern Lights', 'aurora', 'boreal', 'technical', 'classic', 'floating'),
    preset('field-guide', 'Field Guide', 'contours', 'forest', 'fieldbook', 'outline', 'framed'),
    preset('night-market', 'Night Market', 'lanterns', 'ember', 'poster', 'square', 'crisp'),
    preset('garden-party', 'Garden Party', 'silk', 'blossom', 'editorial', 'pill', 'floating'),
    preset('gallery', 'Gallery', 'glow', 'gallery', 'editorial', 'square', 'crisp'),
    preset('game-night', 'Game Night', 'classic', 'arcade', 'technical', 'raised', 'soft'),
    preset('citrus', 'Citrus Social', 'tide', 'citrus', 'friendly', 'raised', 'soft'),
    preset('workshop', 'Workshop', 'contours', 'copper', 'poster', 'square', 'crisp'),
    preset('grand-hall', 'Grand Hall', 'aurora', 'royal', 'deco', 'classic', 'framed'),
];

const PARTS_KEYS = STYLE_PARTS.map(part => part.key);
const HEX = /^#[0-9a-f]{6}$/;
const cleanHex = value => (typeof value === 'string' && HEX.test(value.trim().toLowerCase()) ? value.trim().toLowerCase() : null);
const DEFAULT_COLORS = { main: '#3a2a86', second: '#0a6b80', accent: '#e0b04c' };

/** Every part present, unknown choices replaced by the original look. */
export function completeStyle(input) {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const style = {};
    for (const { key, options } of STYLE_PARTS) style[key] = options.some(o => o.id === source[key]) ? source[key] : 'classic';
    if (style.palette === 'custom') {
        style.colors = Object.fromEntries(COLOR_ROLES.map(({ key }) => [key, cleanHex(source.colors?.[key]) || DEFAULT_COLORS[key]]));
    }
    return style;
}

export const isClassicStyle = style => PARTS_KEYS.every(key => (style?.[key] || 'classic') === 'classic');

/** The value to save: '' for the original look, otherwise a complete style. Null when invalid. */
export function normalizeStyle(input) {
    if (input === '' || input === null || input === undefined) return '';
    if (typeof input !== 'object' || Array.isArray(input)) return null;
    for (const { key, options } of STYLE_PARTS) if (input[key] !== undefined && !options.some(o => o.id === input[key])) return null;
    if (input.palette === 'custom' && COLOR_ROLES.some(({ key }) => !cleanHex(input.colors?.[key]))) return null;
    const style = completeStyle(input);
    return isClassicStyle(style) ? '' : style;
}

export const presetFor = style => {
    const full = completeStyle(style);
    return PRESETS.find(p => PARTS_KEYS.every(key => p.style[key] === full[key])) || null;
};

export function describeStyle(style) {
    if (!style) return 'Original';
    const full = completeStyle(style);
    const match = presetFor(full);
    if (match) return match.label;
    return STYLE_PARTS.map(({ key, options }) => options.find(o => o.id === full[key]).label).join(', ')
        + (full.colors ? ` (${COLOR_ROLES.map(({ key }) => full.colors[key]).join(' ')})` : '');
}

// Link form, e.g. "coastline" or "tide.custom.friendly.pill.soft.0a6b80-12508a-ffb067".
export function encodeStyle(style) {
    const full = completeStyle(style);
    const match = presetFor(full);
    if (match) return match.id;
    const parts = PARTS_KEYS.map(key => full[key]);
    if (full.colors) parts.push(COLOR_ROLES.map(({ key }) => full.colors[key].slice(1)).join('-'));
    return parts.join('.');
}
export function decodeStyle(code) {
    if (typeof code !== 'string' || !code || code.length > 200) return null;
    const match = PRESETS.find(p => p.id === code);
    if (match) return completeStyle(match.style);
    const parts = code.split('.');
    if (parts.length < PARTS_KEYS.length) return null;
    const input = Object.fromEntries(PARTS_KEYS.map((key, i) => [key, parts[i]]));
    if (input.palette === 'custom') {
        const colors = String(parts[PARTS_KEYS.length] || '').split('-');
        input.colors = Object.fromEntries(COLOR_ROLES.map(({ key }, i) => [key, `#${colors[i]}`]));
    }
    return normalizeStyle(input) === null ? null : completeStyle(input);
}

// ---- Colour -------------------------------------------------------------------------

const toRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const toHex = rgb => `#${rgb.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
export const mixHex = (a, b, t) => { const x = toRgb(a), y = toRgb(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)); };
const alpha = (hex, a) => `rgba(${toRgb(hex).join(', ')}, ${a})`;
function luminance(hex) {
    const [r, g, b] = toRgb(hex).map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}
/** Darken a colour only as far as needed to be readable on (or under) a light colour. */
function darkenUntil(hex, light, ratio) {
    let colour = hex;
    for (let i = 0; i < 40 && contrast(colour, light) < ratio; i++) colour = mixHex(colour, '#000000', 0.06);
    return colour;
}

/** The colours a style resolves to, or null for the original colours. */
export function resolvePalette(style) {
    const full = completeStyle(style);
    if (full.palette === 'classic') return null;
    let base = PALETTES.find(p => p.id === full.palette);
    if (full.palette === 'custom') {
        const { main, second, accent } = full.colors;
        base = {
            main, second, accent,
            bg: [mixHex(main, '#000000', 0.45), main, mixHex(second, '#ffffff', 0.15), mixHex(accent, '#ffffff', 0.2), mixHex(second, '#000000', 0.3)],
            surface: mixHex(main, '#ffffff', 0.95),
            ink: mixHex(main, '#111111', 0.8),
        };
    }
    // Surfaces are always light, so text colours only ever need darkening. Text sits on
    // `tint` (selected chips, hover) as well as on the surface, so check the darker one.
    const tint = mixHex(base.surface, base.main, 0.1);
    const ink = darkenUntil(base.ink, tint, 9);
    const main = darkenUntil(base.main, tint, 4.6);
    return {
        bg: base.bg,
        main,
        strong: mixHex(main, '#000000', 0.25),
        second: darkenUntil(base.second, tint, 4.6),
        accent: base.accent,
        onAccent: contrast(base.accent, '#ffffff') >= 4.5 ? '#ffffff' : '#16131f',
        surface: base.surface,
        tint,
        line: mixHex(base.surface, base.ink, 0.18),
        ink,
        muted: darkenUntil(mixHex(ink, base.surface, 0.3), tint, 4.6),
    };
}

/** How far to dim the background where white text sits straight on it (the plan view). */
export function dimForWhiteText(colours) {
    const lightest = colours.reduce((a, b) => (luminance(a) > luminance(b) ? a : b));
    let dim = 1;
    while (dim > 0.3 && contrast('#ffffff', toHex(toRgb(lightest).map(v => v * dim))) < 4.5) dim -= 0.02;
    return Number(dim.toFixed(2));
}

/** CSS custom properties for a style. Colours are left out for the original palette. */
export function styleVariables(style) {
    const full = completeStyle(style);
    const vars = {};
    const p = resolvePalette(full);
    if (p) {
        Object.assign(vars, {
            '--store-primary': p.main, '--store-primary-strong': p.strong, '--store-secondary': p.second,
            '--store-accent': p.accent, '--store-on-accent': p.onAccent, '--store-tint': p.tint,
            '--store-surface': p.surface, '--store-surface-glass': alpha(p.surface, 0.88), '--store-surface-open': alpha(p.surface, 0.74),
            '--store-line': p.line, '--store-ink': p.ink, '--store-muted': p.muted, '--store-shadow': alpha(p.ink, 0.22),
            '--store-plan-dim': String(dimForWhiteText(p.bg)), '--store-plan-panel': alpha(p.ink, 0.42),
            '--store-boot': `linear-gradient(160deg, ${p.bg[0]} 0%, ${p.bg[1]} 55%, ${p.bg[4]} 100%)`,
        });
    }
    const type = FONTS.find(f => f.id === full.font);
    if (type.heading) Object.assign(vars, { '--store-font-heading': type.heading, '--store-font-body': type.body });
    return vars;
}

export function fontStylesheet(style) {
    const type = FONTS.find(f => f.id === completeStyle(style).font);
    return type.query ? `https://fonts.googleapis.com/css2?${type.query}&display=swap` : null;
}

/** What the background renderer needs: which effect, and its colours as 0..1 rgb (or null). */
export function atmosphereLook(style) {
    const p = resolvePalette(style);
    return { effect: completeStyle(style).effect, colors: p ? p.bg.flatMap(hex => toRgb(hex).map(v => v / 255)) : null };
}

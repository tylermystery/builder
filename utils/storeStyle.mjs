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

// How much of the background shows through side panels, conversations and collections.
export const PANELS = [
    { id: 'tinted', label: 'Tinted', note: 'Coloured, frosted panels with the background glowing through.' },
    { id: 'airy', label: 'Airy', note: 'The most see-through.' },
    { id: 'solid', label: 'Solid', note: 'Coloured panels with nothing showing through.' },
];

export const STYLE_PARTS = [
    { key: 'effect', label: 'Background', options: EFFECTS },
    { key: 'palette', label: 'Palette', options: PALETTES },
    { key: 'font', label: 'Fonts', options: FONTS },
    { key: 'buttons', label: 'Buttons', options: BUTTONS },
    { key: 'frames', label: 'Frames', options: FRAMES },
    { key: 'panels', label: 'Panels', options: PANELS },
];
export const COLOR_ROLES = [
    { key: 'main', label: 'Main', note: 'Buttons and links' },
    { key: 'second', label: 'Second', note: 'Gradients and background' },
    { key: 'accent', label: 'Accent', note: 'Badges and highlights' },
];

const preset = (id, label, effect, paletteId, fontId, buttons, frames) => ({ id, label, style: { effect, palette: paletteId, font: fontId, buttons, frames, panels: 'tinted' } });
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
// A part's first option is what a store has when it has not chosen: the original look, and
// tinted panels (which also covers styles saved before panels were a choice).
const defaultOf = key => STYLE_PARTS.find(part => part.key === key).options[0].id;
const HEX = /^#[0-9a-f]{6}$/;
const cleanHex = value => (typeof value === 'string' && HEX.test(value.trim().toLowerCase()) ? value.trim().toLowerCase() : null);
const DEFAULT_COLORS = { main: '#3a2a86', second: '#0a6b80', accent: '#e0b04c' };

/** Every part present, unknown choices replaced by the original look. */
export function completeStyle(input) {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const style = {};
    for (const { key, options } of STYLE_PARTS) style[key] = options.some(o => o.id === source[key]) ? source[key] : options[0].id;
    if (style.palette === 'custom') {
        style.colors = Object.fromEntries(COLOR_ROLES.map(({ key }) => [key, cleanHex(source.colors?.[key]) || DEFAULT_COLORS[key]]));
    }
    return style;
}

export const isClassicStyle = style => PARTS_KEYS.every(key => (style?.[key] || defaultOf(key)) === defaultOf(key));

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

// Link form, e.g. "coastline" or "tide.custom.friendly.pill.soft.airy.0a6b80-12508a-ffb067".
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
    // Links made before panels were a choice have one part fewer.
    if (!PANELS.some(o => o.id === parts[5])) parts.splice(5, 0, 'tinted');
    if (parts.length < PARTS_KEYS.length || parts.length > PARTS_KEYS.length + 1) return null;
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
    // Panels take their colour from the liveliest part of the background. Surfaces are always
    // light, so text only ever needs darkening; check it against the darkest of them.
    const lively = base.bg[2];
    const panel = mixHex(base.surface, lively, 0.13);
    const dock = mixHex(base.surface, lively, 0.3);
    const tint = mixHex(panel, base.main, 0.1);
    const ground = [base.surface, panel, dock, tint].reduce((a, b) => (luminance(a) < luminance(b) ? a : b));
    const ink = darkenUntil(base.ink, ground, 9);
    const main = darkenUntil(base.main, ground, 4.6);
    return {
        bg: base.bg,
        main,
        strong: mixHex(main, '#000000', 0.25),
        second: darkenUntil(base.second, ground, 4.6),
        accent: base.accent,
        onAccent: contrast(base.accent, '#ffffff') >= 4.5 ? '#ffffff' : '#16131f',
        surface: base.surface,
        panel,
        dock,
        tint,
        line: mixHex(panel, base.ink, 0.2),
        ink,
        muted: darkenUntil(mixHex(ink, base.surface, 0.3), ground, 4.6),
        // Prices, success and warnings keep their meaning, just deep enough to read on a tint.
        good: darkenUntil('#28a745', ground, 4.6),
        bad: darkenUntil('#dc3545', ground, 4.6),
    };
}

/**
 * See-through panels for a palette: how opaque they are, and the text colours that stay
 * readable when the darkest part of the background is behind them.
 */
const GLASS = { airy: { opacity: 0.58, floor: 4.6 }, tinted: { opacity: 0.74, floor: 6 }, solid: { opacity: 1, floor: 6 } };
export function resolveGlass(style) {
    const p = resolvePalette(style);
    if (!p) return null;
    const { opacity, floor } = GLASS[completeStyle(style).panels];
    const behind = mixHex(p.bg.reduce((a, b) => (luminance(a) < luminance(b) ? a : b)), '#000000', 0.3);
    const ink = mixHex(p.ink, '#000000', 0.35);
    let a = opacity;
    while (a < 1 && contrast(ink, mixHex(behind, p.dock, a)) < floor) a = Math.min(1, a + 0.01);
    const worst = mixHex(behind, p.dock, a);
    const main = darkenUntil(p.main, worst, 4.5);
    return { opacity: Number(a.toFixed(2)), worst, ink, muted: darkenUntil(p.muted, worst, 4.5), main, strong: mixHex(main, '#000000', 0.2), good: darkenUntil(p.good, worst, 4.5), bad: darkenUntil(p.bad, worst, 4.5) };
}

/** Lighten a colour only as far as needed to be readable on a dark colour. */
function lightenUntil(hex, dark, ratio) {
    let colour = hex;
    for (let i = 0; i < 60 && contrast(colour, dark) < ratio; i++) colour = mixHex(colour, '#ffffff', 0.05);
    return colour;
}

/** How much of the moving background's brightness is kept in dark mode (css: tools/dark-theme/extra/index.css). */
export const NIGHT_DIM = 0.5;

/**
 * The dark version of a palette, or null for the original colours: the same hues on deep
 * panels. `main`, `second`, `good` and `bad` are for filled buttons with white text; the
 * `Ink` versions are the same colours, light enough to be text or lines on a panel.
 */
export function resolveDarkPalette(style) {
    const p = resolvePalette(style);
    if (!p) return null;
    const lively = p.bg[2];
    const base = mixHex('#111318', p.main, 0.14);
    const surface = mixHex(base, lively, 0.03);
    const panel = mixHex(base, lively, 0.06);
    const dock = mixHex(base, lively, 0.09);
    const tint = mixHex(panel, mixHex(lively, '#ffffff', 0.5), 0.11);
    const lightest = colours => colours.reduce((a, b) => (luminance(a) > luminance(b) ? a : b));
    const ground = lightest([surface, panel, dock, tint]);

    // See-through panels, over the brightest part of the dimmed background.
    const { opacity } = GLASS[completeStyle(style).panels];
    const behind = toHex(toRgb(lightest(p.bg)).map(v => v * NIGHT_DIM));
    const veiled = a => mixHex(mixHex(behind, dock, a), '#ffffff', 0.08);
    const ink = mixHex(p.surface, '#d9dde4', 0.35);
    let a = opacity;
    while (a < 1 && contrast(ink, veiled(a)) < 7) a = Math.min(1, a + 0.01);
    const worst = lightest([ground, veiled(a)]);

    const fill = colour => darkenUntil(lightenUntil(colour, panel, 1.7), '#ffffff', 4.6);
    const text = colour => lightenUntil(colour, worst, 4.6);
    const good = '#28a745', bad = '#dc3545';
    return {
        surface, panel, dock, tint, worst, opacity: Number(a.toFixed(2)),
        line: mixHex(panel, ink, 0.2), ink, muted: text(mixHex(ink, panel, 0.35)),
        main: fill(p.main), strong: mixHex(fill(p.main), '#000000', 0.18), second: fill(p.second), good: fill(good), bad: fill(bad),
        mainInk: text(p.main), strongInk: mixHex(text(p.main), '#ffffff', 0.25), secondInk: text(p.second), goodInk: text(good), badInk: text(bad),
    };
}

/**
 * The opening and buttons of a full-screen page in a style's colours, all readable. Null for the original colours.
 * `pattern`: the style's background is drawn behind them, dimmed by `pageDim`.
 */
export function pageColours(style, { pattern = false } = {}) {
    const p = resolvePalette(style);
    if (!p) return null;
    const deep = darkenUntil(p.main, '#ffffff', 7);
    const behind = [deep, ...(pattern && !pageTints(style) ? p.bg.map(hex => toHex(toRgb(hex).map(v => v * pageDim(style)))) : [])].reduce((a, b) => (luminance(a) > luminance(b) ? a : b));
    const accent = lightenUntil(p.accent, behind, pattern ? 5.6 : 4.6);
    return { deep, 'on-deep': '#ffffff', accent, 'on-accent': darkenUntil(p.ink, accent, 4.6) };
}

/** How far to dim the background where white text sits straight on it (the plan view). */
export function dimForWhiteText(colours, ratio = 4.5) {
    const lightest = colours.reduce((a, b) => (luminance(a) > luminance(b) ? a : b));
    let dim = 1;
    while (dim > 0.3 && contrast('#ffffff', toHex(toRgb(lightest).map(v => v * dim))) < ratio) dim -= 0.02;
    return Number(dim.toFixed(2));
}
/** The plan view's panels: the palette's ink, darkened until white text is easy to read on it. */
export function planPanelColour(ink) {
    let colour = ink;
    while (contrast('#ffffff', colour) < 10) colour = mixHex(colour, '#000000', 0.15);
    return colour;
}
// Lights in these patterns are brighter than any colour of the palette.
const LIT = { lanterns: 0.76, contours: 0.86, tide: 0.92, silk: 0.92 };
/** Pale palettes turn grey when dimmed, so behind a full-screen page's opening they shade its deep colour instead. */
export function pageTints(style) {
    const p = resolvePalette(style);
    return Boolean(p) && p.bg.reduce((sum, hex) => sum + luminance(hex), 0) / p.bg.length > 0.3;
}
/** How far to dim the background behind a full-screen page's opening, which also has text in the accent colour. */
export function pageDim(style) {
    if (pageTints(style)) return 1;
    const p = resolvePalette(style);
    return Number(((p ? dimForWhiteText(p.bg, 7) : 0.34) * (LIT[completeStyle(style).effect] || 1)).toFixed(2));
}

/** CSS custom properties for a style. Colours are left out for the original palette. */
export function styleVariables(style, { dark = false } = {}) {
    const full = completeStyle(style);
    const vars = {};
    const p = resolvePalette(full);
    if (p) {
        const glass = resolveGlass(full);
        Object.assign(vars, {
            '--store-primary': p.main, '--store-main': p.main, '--store-main-strong': p.strong, '--store-primary-strong': p.strong, '--store-secondary': p.second,
            '--store-accent': p.accent, '--store-on-accent': p.onAccent, '--store-tint': p.tint,
            '--store-surface': p.surface, '--store-panel': p.panel, '--store-card': p.panel, '--store-panel-2': p.tint, '--store-menu': alpha(p.panel, 0.97),
            '--store-dock': alpha(p.dock, glass.opacity), '--store-dock-ink': glass.ink, '--store-dock-muted': glass.muted,
            '--store-good': p.good, '--store-bad': p.bad, '--store-dock-good': glass.good, '--store-dock-bad': glass.bad,
            '--store-dock-primary': glass.main, '--store-dock-strong': glass.strong,
            '--store-dock-panel': alpha(p.surface, 0.6), '--store-dock-panel-2': alpha(p.surface, 0.36),
            '--store-line': p.line, '--store-ink': p.ink, '--store-muted': p.muted, '--store-shadow': alpha(p.ink, 0.22),
            '--store-plan-dim': String(dimForWhiteText(p.bg)), '--store-plan-panel': alpha(planPanelColour(p.ink), 0.78),
            '--store-boot': `linear-gradient(160deg, ${p.bg[0]} 0%, ${p.bg[1]} 55%, ${p.bg[4]} 100%)`,
        });
    }
    const night = dark && resolveDarkPalette(full);
    if (night) {
        const accents = { main: ['main', 'primary', 'dock-primary'], strong: ['main-strong', 'primary-strong', 'dock-strong'], second: ['secondary'], good: ['good', 'dock-good'], bad: ['bad', 'dock-bad'] };
        for (const [role, names] of Object.entries(accents)) for (const name of names) {
            vars[`--store-${name}`] = night[role];
            vars[`--store-${name}-ink`] = night[`${role}Ink`];
        }
        Object.assign(vars, {
            '--store-tint': night.tint, '--store-surface': night.surface, '--store-panel': night.panel, '--store-card': night.panel, '--store-panel-2': night.tint,
            '--store-menu': alpha(night.panel, 0.97), '--store-dock': alpha(night.dock, night.opacity),
            '--store-dock-ink': night.ink, '--store-dock-muted': night.muted, '--store-dock-panel': 'rgba(255, 255, 255, 0.08)', '--store-dock-panel-2': 'rgba(255, 255, 255, 0.05)',
            '--store-line': night.line, '--store-ink': night.ink, '--store-muted': night.muted, '--store-shadow': 'rgba(0, 0, 0, 0.45)',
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

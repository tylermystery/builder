// How a light colour becomes a dark one. Roles: b (a surface), p (the page behind the
// surfaces), t (text or an icon), l (a line) and s (a shadow). Lightness is remapped in OKLCH, so a colour keeps its hue and meaning:
// a pale green "done" chip becomes a deep green one with pale green text.

const NAMED = { white: 'ffffff', black: '000000', red: 'ff0000', green: '008000', blue: '0000ff', orange: 'ffa500', yellow: 'ffff00', purple: '800080', gold: 'ffd700', gray: '808080', grey: '808080', lightgray: 'd3d3d3', lightgrey: 'd3d3d3', darkgray: 'a9a9a9', whitesmoke: 'f5f5f5', crimson: 'dc143c', tomato: 'ff6347' };
export const COLOUR = new RegExp(`#[0-9a-f]{3,8}\\b|(?:rgb|hsl)a?\\((?:[^()]|\\([^()]*\\))*\\)|(?<![\\w-])(?:${Object.keys(NAMED).join('|')})(?![\\w-])`, 'gi');

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const linear = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gamma = c => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** [r, g, b, a] in 0..1, or null for anything that depends on a variable. */
export function parseColour(text) {
    const value = text.trim().toLowerCase();
    let hex = NAMED[value] || (value[0] === '#' ? value.slice(1) : null);
    if (hex) {
        if (hex.length < 5) hex = [...hex].map(c => c + c).join('');
        if (hex.length !== 6 && hex.length !== 8) return null;
        return [0, 2, 4, 6].map(i => (i < hex.length ? parseInt(hex.slice(i, i + 2), 16) / 255 : 1));
    }
    const call = /^(rgb|hsl)a?\(([^()]*)\)$/.exec(value);
    if (!call) return null;
    const parts = call[2].split(/[\s,/]+/).filter(Boolean);
    const number = (p, whole = 1) => (p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p) / whole);
    if (parts.length < 3 || parts.some(p => Number.isNaN(parseFloat(p)))) return null;
    const a = parts[3] === undefined ? 1 : clamp(number(parts[3]));
    if (call[1] === 'rgb') return [...parts.slice(0, 3).map(p => clamp(number(p, 255))), a];
    const h = ((parseFloat(parts[0]) % 360) + 360) % 360, s = number(parts[1]), l = number(parts[2]);
    const f = n => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    return [f(0), f(8), f(4), a];
}

export const luminance = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
export function contrast(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

function toLch([r, g, b]) {
    const [R, G, B] = [r, g, b].map(linear);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(x, y), Math.atan2(y, x)];
}
function fromLch(L, C, h) {
    // Less colour until it fits what a screen can show.
    for (let c = C; ; c *= 0.92) {
        const x = c * Math.cos(h), y = c * Math.sin(h);
        const l = (L + 0.3963377774 * x + 0.2158037573 * y) ** 3, m = (L - 0.1055613458 * x - 0.0638541728 * y) ** 3, s = (L - 0.0894841775 * x - 1.291485548 * y) ** 3;
        const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
        if (c < 0.001 || rgb.every(v => v > -0.002 && v < 1.002)) return rgb.map(v => clamp(gamma(clamp(v))));
    }
}

const hex2 = v => Math.round(v * 255).toString(16).padStart(2, '0');
export const toHex = ([r, g, b, a = 1]) => `#${hex2(r)}${hex2(g)}${hex2(b)}${a < 1 ? hex2(a) : ''}`;
/** Greys lean very slightly blue, so they read as part of the site rather than as plain black. */
const shade = (L, C, h) => (C < 0.012 ? fromLch(L, 0.009, 4.6) : fromLch(L, C, h));

const MAP = {
    b(rgba) {
        const [L, C, h] = toLch(rgba), a = rgba[3];
        if (a < 0.35) return L < 0.35 && a <= 0.12 ? [1, 1, 1, Math.min(1, a * 1.3)] : rgba;   // tints and veils
        if (luminance(rgba) < 0.4) return rgba;                                               // already carries white text
        return [...shade(Math.min(0.4, 0.232 + (1 - L) * 1.0), Math.min(C * 0.85, 0.085), h), a];
    },
    p(rgba) {
        const [L, C, h] = toLch(rgba);
        if (rgba[3] < 0.35 || L < 0.3) return rgba;
        return [...(luminance(rgba) < 0.4 ? shade(0.3, C * 0.55, h) : shade(0.2, Math.min(C, 0.02), h)), rgba[3]];   // a coloured backdrop stays coloured
    },
    t(rgba) {
        const [L, C, h] = toLch(rgba);
        if (L > 0.76) return rgba;
        return [...shade(Math.max(0.73, 0.95 - Math.max(0, L - 0.1) * 0.4), Math.min(C, 0.13), h), rgba[3]];
    },
    l(rgba) {
        const [L, C, h] = toLch(rgba), a = rgba[3];
        if (a < 0.35) return L < 0.35 ? [1, 1, 1, Math.min(1, a * 1.3)] : rgba;
        if (L > 0.995) return MAP.b(rgba);                                                    // white rings match the panel
        if (L > 0.78) return [...shade(Math.min(0.5, 0.33 + (1 - L) * 0.7), Math.min(C, 0.08), h), a];
        return L < 0.5 ? [...shade(0.62, C, h), a] : rgba;
    },
    // Glows and dark shadows stay; only a pale solid ring would glare.
    s(rgba) { return rgba[3] > 0.35 && toLch(rgba)[0] > 0.85 ? MAP.l(rgba) : rgba; },
};

export function darken(text, role) {
    const rgba = parseColour(text);
    if (!rgba) return text;
    const out = MAP[role](rgba);
    return out === rgba ? text : toHex(out);
}
/** The name an inline style uses for a colour: background: var(--dk-b-ffffff, #fff). */
export function tokenFor(text, role) {
    const rgba = parseColour(text);
    return rgba && `--dk-${role}-${toHex(rgba).slice(1)}`;
}

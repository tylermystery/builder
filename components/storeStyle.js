// Applies the open store's saved look: page colours, fonts, button and frame shapes, and
// which background effect the plan's atmosphere is drawn with. Choices and colours come
// from utils/storeStyle.mjs; the rules they drive are in css/store-style.css.
import { STYLE_PATH, completeStyle, isClassicStyle, normalizeStyle, styleVariables, fontStylesheet, atmosphereLook, encodeStyle, decodeStyle } from '../utils/storeStyle.mjs';
import { parseJsonColumn } from '../utils/storeSettingsFields.mjs';
import { storeSlug } from '../utils.js';
import { setAtmosphereLook } from './effects/storeEffects.js';
import { redrawAtmosphere } from './planAtmosphere.js';

const BOOT_KEY = 'storeStyleBoot';
let appliedVars = ['--store-boot']; // may already be set by the startup script
let shown = null;
let storeStyle = '';
let eventStyle = null; // an event's own look, while its page is open

export function savedStoreStyle(store) {
    const details = parseJsonColumn(store?.fields?.['Store Details json']);
    return normalizeStyle(details?.[STYLE_PATH[0]]) || '';
}

function applyVariables(full) {
    const root = document.documentElement;
    for (const name of appliedVars) root.style.removeProperty(name);
    const vars = isClassicStyle(full) ? {} : styleVariables(full, { dark: root.dataset.theme === 'dark' });
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    appliedVars = Object.keys(vars);
}
// Switching between light and dark (theme.js) changes a style's colours and nothing else.
if (typeof document !== 'undefined') document.addEventListener('themechange', () => { if (shown) applyVariables(shown); });

/** Show a style ('' or null for the original look). Safe to call repeatedly. */
export function showStyle(style) {
    const root = document.documentElement;
    const full = completeStyle(style);
    const styled = !isClassicStyle(full);
    shown = full;
    applyVariables(full);

    root.classList.toggle('store-styled', styled);
    for (const part of ['palette', 'font', 'buttons', 'frames']) {
        const key = `store${part[0].toUpperCase()}${part.slice(1)}`;
        if (full[part] === 'classic') delete root.dataset[key];
        else root.dataset[key] = full[part];
    }

    const href = fontStylesheet(full);
    if (href && ![...document.querySelectorAll('link[data-store-font-css]')].some(link => link.href === href)) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.dataset.storeFontCss = '';
        document.head.append(link);
    }

    setAtmosphereLook(atmosphereLook(full));
    redrawAtmosphere();
}

/** The style named in this page's ?stylePreview= link, or null. */
export const previewedStyle = () => decodeStyle(new URLSearchParams(window.location.search).get('stylePreview'));

export const isStylePreview = () => !!previewedStyle();
let previewing = false;

/** The store's own look, as a code. */
export const storeStyleCode = () => encodeStyle(storeStyle);

/** The event look that is on, as a code ('' without one), and the style everything is drawn in now. */
export const eventStyleCode = () => (eventStyle ? encodeStyle(eventStyle) : '');
export const shownStyle = () => shown;

/** Show an event's own look (a code from storeStyle.mjs) in place of the store's, or the store's again without one. */
export function showEventStyle(code) {
    const next = decodeStyle(code);
    if (encodeStyle(next) === encodeStyle(eventStyle) && Boolean(next) === Boolean(eventStyle)) return;
    eventStyle = next;
    if (!previewedStyle()) showStyle(next || storeStyle);
}

export function applyStoreStyle(store) {
    const saved = savedStoreStyle(store);
    storeStyle = saved;
    const preview = previewedStyle();
    showStyle(preview || eventStyle || saved);
    // Lets the next visit paint this store's colours before its record has loaded
    // (read by the startup script in index.html). Previews are never remembered.
    try {
        const boot = styleVariables(saved)['--store-boot'];
        if (boot) localStorage.setItem(BOOT_KEY, JSON.stringify({ id: store.id, slug: storeSlug(store.fields?.Name), boot }));
        else localStorage.removeItem(BOOT_KEY);
    } catch { /* storage is optional */ }
    if (preview && !previewing) {
        previewing = true;
        import('./stylePreview.js').then(m => m.mountStylePreview({ store, saved, start: encodeStyle(preview) }))
            .catch(error => console.warn('[Store style] Preview controls unavailable', error));
    }
}

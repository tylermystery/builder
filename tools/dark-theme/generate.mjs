// Writes css/dark/<page>.css: the dark version of every colour a page's styles use.
//
// The light styles are the source and are never changed. Each rule that sets a colour is
// repeated under :root[data-theme="dark"], in the original order, including colours that
// stay the same, so the same rule wins in both. theme.js loads the file only when dark.
//
// Runs from build.js. After changing styles, run `node tools/dark-theme/generate.mjs`
// to see the result locally. Corrections go in tools/dark-theme/extra/<page>.css.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COLOUR, darken, parseColour, contrast } from './colours.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DARK = ':root[data-theme="dark"]';

/** Pages with a generated dark stylesheet. partner.html and viewer.html are always dark;
    business-pages.css and the brand site carry their own dark colours. */
export const PAGES = {
    index: { html: 'index.html', css: ['css/debug-panel.css', 'css/plan-board.css', 'css/garden.css', 'css/sign-in-code.css'] },
    crm: { html: 'crm.html' },
    'crm-login': { html: 'crm-login.html' },
    dashboard: { html: 'dashboard.html' },
    'diagnostic-likes': { html: 'diagnostic-likes.html' },
    group: { html: 'group.html' },
    groups: { html: 'groups.html' },
    invitee: { html: 'invitee.html' },
    'privacy-policy': { html: 'privacy-policy.html' },
    'promotions-admin': { html: 'promotions-admin.html' },
    'start-a-plan': { html: 'start-a-plan.html' },
    'store-dashboard': { html: 'store-dashboard.html' },
    teammate: { html: 'teammate.html' },
    'terms-of-service': { html: 'terms-of-service.html' },
    'text-updates': { html: 'text-updates.html' },
    delivery: { html: 'delivery.html' },
    providers: { html: 'providers.html' },
    'work-with-us': { html: 'work-with-us.html' },
    'deliver-with-us': { html: 'deliver-with-us.html' },
};

// ---- Reading CSS --------------------------------------------------------------------

/** Rules as { head, decls } or { head, rules }, in order. */
export function parseCss(source) {
    const css = source.replace(/\/\*[\s\S]*?\*\//g, '');
    let i = 0;
    const until = stops => {
        const start = i;
        let depth = 0;
        for (; i < css.length; i++) {
            const c = css[i];
            if (c === '\\') { i++; continue; }
            if (c === '"' || c === "'") { for (i++; i < css.length && css[i] !== c; i++) if (css[i] === '\\') i++; continue; }
            if (c === '(') depth++;
            else if (c === ')') depth--;
            else if (depth <= 0 && stops.includes(c)) break;
        }
        return css.slice(start, i).trim();
    };
    const block = () => {
        const decls = [], rules = [];
        while (i < css.length) {
            const text = until('{};');
            const stop = css[i++];
            if (stop === '{') rules.push({ head: text.replace(/\s+/g, ' '), ...block() });
            else {
                const colon = text.indexOf(':');
                if (colon > 0) decls.push([text.slice(0, colon).trim(), text.slice(colon + 1).trim().replace(/\s+/g, ' ')]);
                if (stop === '}') break;
            }
        }
        return { decls, rules };
    };
    return block().rules;
}

export function pageStyles({ html, css = [] }, root = ROOT) {
    const read = file => fs.readFileSync(path.join(root, file), 'utf8');
    const text = read(html).replace(/<!--[\s\S]*?-->/g, '').replace(/<noscript>[\s\S]*?<\/noscript>/g, '');
    const parts = [];
    for (const [tag, inline] of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>|<link[^>]*>/g)) {
        if (inline !== undefined) { parts.push(inline); continue; }
        const href = /href="\/?([^"]+\.css)"/.exec(tag)?.[1];
        if (href && !href.includes('//') && /rel="(stylesheet|preload)"/.test(tag)) parts.push(read(href));
    }
    return [...parts, ...css.map(read)].join('\n');
}

// ---- Colours by role ----------------------------------------------------------------

const roleOf = prop => {
    if (/radius|collapse|spacing|^background-(size|position|repeat|attachment|origin)/.test(prop)) return 'keep';
    if (/^(-webkit-)?(background|mask)/.test(prop)) return 'b';
    if (/^(color|fill|stroke|caret-color|-webkit-text-fill-color|text-decoration)/.test(prop) && !/^(stroke|fill)-/.test(prop)) return 't';
    if (/^(border|outline|column-rule)/.test(prop)) return 'l';
    if (/shadow$/.test(prop)) return 's';
    return null;
};
// Longhands only matter next to the shorthand they follow.
const RESETS = [[/^background/, 'background'], [/^border(?!-.*radius|-collapse|-spacing)/, 'border'], [/^outline/, 'outline'], [/^-webkit-background-clip/, 'background']];

// A store's main colours are used both under white text and as text. In dark those need
// different shades, so text and lines read the "-ink" version of the same variable.
export const ACCENT = /^--(?:store-(?:main|main-strong|primary|primary-strong|secondary|good|bad|dock-primary|dock-strong|dock-good|dock-bad)|s-(?:main|strong))$/;
const storeRole = name => (/ink|muted|on-accent/.test(name) ? 't' : /line/.test(name) ? 'l' : /shadow/.test(name) ? 's' : 'b');

function convert(value, role, own) {
    let out = '', i = 0;
    const plain = text => text.replace(COLOUR, match => darken(match, role));
    for (const match of value.matchAll(/url\([^)]*\)|var\(\s*(--[\w-]+)/g)) {
        if (match.index < i) continue;
        out += plain(value.slice(i, match.index));
        i = match.index + match[0].length;
        if (!match[1]) { out += match[0]; continue; }
        let depth = 1, end = i;
        for (; depth; end++) depth += value[end] === '(' ? 1 : value[end] === ')' ? -1 : 0;
        const fallback = value.slice(i, end - 1).replace(/^\s*,\s*/, '');
        let name = match[1];
        if (ACCENT.test(name) && role !== 'b') name += '-ink';
        else if (own.has(name) && role !== 'b') name += `-${role}`;
        out += `var(${name}${fallback ? `, ${convert(fallback, role, own)}` : ''})`;
        i = end;
    }
    return out + plain(value.slice(i));
}

const solid = value => { const found = value.match(COLOUR); return found?.length === 1 && !value.includes('gradient') ? parseColour(found[0]) : null; };

function darkDecls(decls, own, isPage) {
    const out = [];
    const shorthands = new Set(decls.map(([prop]) => prop).filter(prop => ['background', 'border', 'outline'].includes(prop) || /^border-(top|right|bottom|left)$/.test(prop)));
    // A bright button keeps the dark text that was chosen for it.
    const ground = [...decls].reverse().find(([prop, value]) => /^background(-color)?$/.test(prop) && solid(value));
    const bright = ground && convert(ground[1], 'b', own) === ground[1] && solid(ground[1])[3] > 0.9 ? solid(ground[1]) : null;
    for (const [prop, value] of decls) {
        if (prop.startsWith('--')) {
            if (own.has(prop)) out.push([prop, convert(value, 'b', own)], ...['p', 't', 'l', 's'].map(role => [`${prop}-${role}`, convert(value, role, own)]));
            else if (ACCENT.test(prop)) out.push([prop, value], [`${prop}-ink`, convert(value, 't', own)]);
            else if (/^--(s|store)-/.test(prop)) out.push([prop, convert(value, storeRole(prop), own)]);
            else if (value.match(COLOUR)) out.push([prop, convert(value, /ink|text/.test(prop) ? 't' : 'b', own)]);
            continue;
        }
        let role = roleOf(prop);
        if (role === 'b' && isPage) role = 'p';
        if (role === 'keep' || !role) {
            if (RESETS.some(([test, short]) => test.test(prop) && shorthands.has(short))) out.push([prop, value]);
            continue;
        }
        // Longhands such as border-width only need repeating after a shorthand.
        let next = convert(value, role, own);
        if (prop === 'color' && bright && solid(value) && contrast(solid(value), bright) > contrast(solid(next) || [1, 1, 1], bright)) next = value;
        out.push([prop, next]);
    }
    return out;
}

const splitSelectors = head => {
    const parts = [''];
    let depth = 0;
    for (const c of head) {
        if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--;
        if (c === ',' && !depth) parts.push(''); else parts[parts.length - 1] += c;
    }
    return parts.map(s => s.trim());
};
/** Every selector gains exactly one attribute's worth of weight, so their order holds. */
export const darkSelector = selector => {
    const root = /^(html|:root)(?![\w-])/.exec(selector);
    return root ? `${root[0]}[data-theme="dark"]${selector.slice(root[0].length)}` : `[data-theme="dark"] ${selector}`;
};

function darkRules(rules, own) {
    let out = '';
    const body = decls => decls.map(([prop, value]) => `${prop}:${value}`).join(';');
    for (const rule of rules) {
        if (/^@(-webkit-)?keyframes/.test(rule.head)) {
            if (!rule.rules.some(step => step.decls.some(([prop, value]) => roleOf(prop) && value.match(COLOUR)))) continue;
            out += `${rule.head}{${rule.rules.map(step => `${step.head}{${body(step.decls.map(([prop, value]) => {
                const role = roleOf(prop);
                return [prop, role && role !== 'keep' ? convert(value, role, own) : value];
            }))}}`).join('')}}\n`;
        } else if (/^@(media|supports|container|layer)/.test(rule.head)) {
            if (/print/.test(rule.head) && !/screen/.test(rule.head) || /forced-colors|prefers-color-scheme/.test(rule.head)) continue;
            const inner = darkRules(rule.rules, own);
            if (inner) out += `${rule.head}{\n${inner}}\n`;
        } else if (rule.head[0] !== '@') {
            const decls = darkDecls(rule.decls, own, /^(html|body|html, ?body)$/.test(rule.head));
            if (decls.length) out += `${splitSelectors(rule.head).map(darkSelector).join(',')}{${body(decls)}}\n`;
        }
    }
    return out;
}

/** Colour variables a page defines for itself, such as --ink or --line. */
function ownVariables(rules, names = new Set()) {
    for (const rule of rules) {
        if (rule.rules?.length) ownVariables(rule.rules, names);
        for (const [prop, value] of rule.decls || []) {
            if (/^--(?!s-|store-)/.test(prop) && value.replace(COLOUR, '').trim() === '') names.add(prop);
        }
    }
    return names;
}

// ---- Inline styles ------------------------------------------------------------------

const SKIP = new Set(['node_modules', 'netlify', 'tests', 'tools', 'brands', 'css', 'db', '.netlify', '.git', 'dist']);
export function clientFiles(root = ROOT, dir = '') {
    return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(entry => {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) return SKIP.has(entry.name) || entry.name[0] === '.' ? [] : clientFiles(root, file);
        return /\.(m?js|html)$/.test(entry.name) ? [file] : [];
    });
}
/** Values for the --dk-* names that inline styles use. */
function inlineTokens(root) {
    const names = new Set(clientFiles(root).flatMap(file => fs.readFileSync(path.join(root, file), 'utf8').match(/--dk-[btl]-[0-9a-f]{6,8}\b/g) || []));
    // Category chips build the name from the colours in config.js.
    for (const [, key, hex] of fs.readFileSync(path.join(root, 'config.js'), 'utf8').matchAll(/\b(color|bg): '#([0-9a-f]{6})'/g)) names.add(`--dk-${key === 'bg' ? 'b' : 't'}-${hex}`);
    return [...names].sort().map(name => `${name}:${darken(`#${name.slice(7)}`, name[5])}`).join(';');
}

// ---- Output -------------------------------------------------------------------------

export function darkStylesheet(page, root = ROOT) {
    const extra = name => { const file = path.join(root, 'tools/dark-theme/extra', `${name}.css`); return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : ''; };
    const rules = parseCss(pageStyles(PAGES[page], root));
    return [
        `/* Generated by tools/dark-theme/generate.mjs. Do not edit: change the page's own styles, or tools/dark-theme/extra/${page}.css. */`,
        '@media screen {',
        darkRules(rules, ownVariables(rules)).trim(),
        `${DARK}{${inlineTokens(root)}}`,
        extra('all'),
        extra(page),
        '}', '',
    ].filter(part => part !== '' ).join('\n') + '\n';
}

export function buildDarkStyles(root = ROOT) {
    fs.mkdirSync(path.join(root, 'css/dark'), { recursive: true });
    for (const page of Object.keys(PAGES)) fs.writeFileSync(path.join(root, 'css/dark', `${page}.css`), darkStylesheet(page, root));
    return Object.keys(PAGES).length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(`✅ Wrote dark styles for ${buildDarkStyles()} pages`);

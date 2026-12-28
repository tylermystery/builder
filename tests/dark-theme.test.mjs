import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PAGES, clientFiles, darkStylesheet, darkSelector, parseCss } from '../tools/dark-theme/generate.mjs';
import { contrast, darken, parseColour, luminance, tokenFor } from '../tools/dark-theme/colours.mjs';

const read = path => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the committed dark styles match the current styles', () => {
    for (const page of Object.keys(PAGES)) assert.ok(read(`css/dark/${page}.css`) === darkStylesheet(page), `${page}: run node tools/dark-theme/generate.mjs`);
});

test('every page loads the theme before its own styles, and offers the control', () => {
    for (const [page, { html }] of Object.entries(PAGES)) {
        const text = read(html);
        const at = text.indexOf(`<script src="/theme.js" data-dark-css="/css/dark/${page}.css"></script>`);
        assert.ok(at > 0 && at < text.search(/<style|<link[^>]+stylesheet/) || !/<style|<link[^>]+stylesheet/.test(text), page);
        assert.match(text, /data-theme-picker><\/div>|data-theme-picker [^>]*><\/div>/, page);
    }
});

test('text stays readable on the surfaces it is used with', () => {
    const surfaces = ['#ffffff', '#f8f9fa', '#e9ecef', '#fff3cd', '#d4edda', '#f8d7da', '#e7f1ff'].map(c => parseColour(darken(c, 'b')));
    for (const surface of surfaces) {
        assert.ok(luminance(surface) < 0.06);
        for (const text of ['#000', '#333', '#666', '#007bff', '#dc3545', '#28a745', '#856404', '#155724', '#721c24']) assert.ok(contrast(parseColour(darken(text, 't')), surface) >= 4.5, text);
    }
    assert.equal(darken('#007bff', 'b'), '#007bff', 'buttons with white text keep their colour');
    assert.equal(darken('rgba(0, 0, 0, 0.5)', 'b'), 'rgba(0, 0, 0, 0.5)', 'overlays stay');
    assert.equal(darken('hsl(var(--h), 50%, 50%)', 'b'), 'hsl(var(--h), 50%, 50%)');
});

test('dark rules cannot apply in light mode or in print', () => {
    for (const page of Object.keys(PAGES)) {
        const top = parseCss(read(`css/dark/${page}.css`));
        assert.deepEqual(top.map(rule => rule.head), ['@media screen']);
        const check = rules => rules.forEach(rule => {
            if (/^@.*keyframes/.test(rule.head)) return;
            if (rule.head[0] === '@') return check(rule.rules);
            assert.equal(rule.head.match(/data-theme="dark"/g)?.length >= 1, true, rule.head);
        });
        check(top[0].rules);
    }
    assert.equal(darkSelector('html.store-styled .x'), 'html[data-theme="dark"].store-styled .x');
    assert.equal(darkSelector('.x'), '[data-theme="dark"] .x');
});

test('inline colours fall back to exactly the colour they name', () => {
    let found = 0;
    for (const file of clientFiles()) for (const [, role, hex, original] of read(file).matchAll(/var\(--dk-([btl])-([0-9a-f]{6,8}), ((?:[^()]|\([^()]*\))+)\)/g)) {
        found++;
        assert.equal(tokenFor(original, role), `--dk-${role}-${hex}`, `${file}: ${original}`);
    }
    assert.ok(found > 200);
});

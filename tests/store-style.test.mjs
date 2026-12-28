import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../utils/storeStyle.mjs';
import { FIELD_BY_KEY, buildPatch, readValue, validateValue, sameValue } from '../utils/storeSettingsFields.mjs';
import { EFFECT_SHADERS } from '../components/effects/storeEffects.js';

const entry = FIELD_BY_KEY.get('style');

test('a store without a style, or with the original one, gets no styling at all', () => {
    assert.equal(S.normalizeStyle(undefined), '');
    assert.equal(S.normalizeStyle(S.PRESETS[0].style), '');
    assert.deepEqual(S.styleVariables(''), {});
    assert.equal(S.fontStylesheet(''), null);
    assert.deepEqual(S.atmosphereLook(''), { effect: 'classic', colors: null });
});

test('every preset uses real choices, is distinct, and survives a preview link', () => {
    const seen = new Set();
    for (const preset of S.PRESETS) {
        assert.notEqual(S.normalizeStyle(preset.style), null, preset.id);
        assert.equal(S.presetFor(preset.style).id, preset.id);
        assert.deepEqual(S.decodeStyle(S.encodeStyle(preset.style)), S.completeStyle(preset.style));
        seen.add(JSON.stringify(preset.style));
    }
    assert.equal(seen.size, S.PRESETS.length);
    for (const { id } of S.EFFECTS) assert.ok(EFFECT_SHADERS[id === 'classic' ? 'vortex' : id], id);
});

test('text stays readable in every palette, and with any custom colours', () => {
    const styles = S.PALETTES.filter(p => p.bg).map(p => ({ palette: p.id }));
    for (const hex of ['#ffffff', '#000000', '#ffff00', '#00ffcc', '#ff9ecb', '#808080', '#fefefe']) {
        styles.push({ palette: 'custom', colors: { main: hex, second: hex, accent: hex } });
    }
    for (const style of styles) {
        const p = S.resolvePalette(style), name = JSON.stringify(style);
        for (const ground of [p.surface, p.panel, p.dock, p.tint]) {
            assert.ok(S.contrast(p.ink, ground) >= 7, `${name} text`);
            for (const role of ['main', 'strong', 'second', 'muted', 'good', 'bad']) assert.ok(S.contrast(p[role], ground) >= 4.5, `${name} ${role} ${p[role]}`);
        }
        assert.ok(S.contrast('#ffffff', p.main) >= 4.5 && S.contrast('#ffffff', p.second) >= 4.5, `${name} button`);
        assert.ok(S.contrast(p.onAccent, p.accent) >= 4.5, `${name} badge`);
        const dim = S.dimForWhiteText(p.bg);
        for (const hex of p.bg) {
            const dimmed = '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * dim).toString(16).padStart(2, '0')).join('');
            assert.ok(S.contrast('#ffffff', dimmed) >= 4.4, `${name} plan view on ${hex}`);
        }
        for (const { id } of S.PANELS) {
            const g = S.resolveGlass({ ...style, panels: id });
            for (const role of ['ink', 'muted', 'main', 'strong', 'good', 'bad']) assert.ok(S.contrast(g[role], g.worst) >= 4.5, `${name} ${id} glass ${role}`);
            assert.ok(id !== 'solid' || g.opacity === 1);
        }
        assert.equal(S.atmosphereLook(style).colors.length, 15);
    }
});

test('the dark version of every palette is dark, readable, and leaves the light one alone', () => {
    const styles = S.PALETTES.filter(p => p.bg).map(p => ({ palette: p.id }));
    for (const hex of ['#ffffff', '#000000', '#ffff00', '#00ffcc', '#808080']) styles.push({ palette: 'custom', colors: { main: hex, second: hex, accent: hex } });
    for (const base of styles) for (const { id } of S.PANELS) {
        const style = { ...base, panels: id }, p = S.resolveDarkPalette(style), name = JSON.stringify(style);
        for (const ground of [p.surface, p.panel, p.dock, p.tint, p.worst]) {
            assert.ok(S.contrast(ground, '#ffffff') >= 6, `${name} ${ground} is dark`);
            for (const role of ['ink', 'muted', 'mainInk', 'strongInk', 'secondInk', 'goodInk', 'badInk']) assert.ok(S.contrast(p[role], ground) >= 4.5, `${name} ${role} on ${ground}`);
        }
        for (const role of ['main', 'strong', 'second', 'good', 'bad']) assert.ok(S.contrast('#ffffff', p[role]) >= 4.5, `${name} ${role} button`);
        const light = S.styleVariables(style), dark = S.styleVariables(style, { dark: true });
        assert.ok(!Object.keys(light).some(key => key.endsWith('primary-ink')), 'light sets nothing new');
        for (const key of Object.keys(light)) assert.ok(key in dark, key);
    }
    assert.deepEqual(S.styleVariables('', { dark: true }), {});
});

test('links and saved values cannot carry anything but known choices and colours', () => {
    for (const bad of ['nope', 'tide.lagoon', 'tide.lagoon.friendly.pill.<b>', 'tide.custom.friendly.pill.soft.red-blue-url(x)', 'x'.repeat(300)]) assert.equal(S.decodeStyle(bad), null, bad);
    assert.equal(validateValue(entry, { effect: 'tide', palette: 'custom', colors: { main: 'red;}', second: '#000000', accent: '#000000' } }).error !== undefined, true);
    assert.equal(validateValue(entry, 'tide').error !== undefined, true);
    const { value } = validateValue(entry, { effect: 'tide', palette: 'lagoon', extra: '<script>' });
    assert.deepEqual(value, { effect: 'tide', palette: 'lagoon', font: 'classic', buttons: 'classic', frames: 'classic', panels: 'tinted' });
});

test('saving a style keeps the store’s other details, and the original look removes it', () => {
    const fields = { 'Store Details json': JSON.stringify({ businessInfo: { companyName: 'Keep' } }) };
    const style = S.completeStyle({ effect: 'silk', palette: 'custom', colors: { main: '#123456', second: '#654321', accent: '#ABCDEF' } });
    const patch = buildPatch({ style: validateValue(entry, style).value }, fields);
    assert.equal(JSON.parse(patch['Store Details json']).businessInfo.companyName, 'Keep');
    assert.ok(sameValue(readValue(entry, patch), style));
    assert.equal(style.colors.accent, '#abcdef');
    const cleared = JSON.parse(buildPatch({ style: '' }, patch)['Store Details json']);
    assert.deepEqual(cleared, { businessInfo: { companyName: 'Keep' } });
});

test('styles saved or linked before panels were a choice read as tinted', () => {
    assert.deepEqual(S.normalizeStyle({ effect: 'tide', palette: 'lagoon', font: 'friendly', buttons: 'pill', frames: 'soft' }), S.completeStyle(S.PRESETS.find(p => p.id === 'coastline').style));
    assert.equal(S.decodeStyle('tide.custom.friendly.pill.soft.0a6b80-12508a-ffb067').panels, 'tinted');
    const airy = S.completeStyle({ effect: 'tide', palette: 'custom', panels: 'airy', colors: { main: '#0a6b80', second: '#12508a', accent: '#ffb067' } });
    assert.deepEqual(S.decodeStyle(S.encodeStyle(airy)), airy);
    assert.equal(S.normalizeStyle({ panels: 'tinted' }), '');
});

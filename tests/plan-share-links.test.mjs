import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPlanShareUrl } from '../utils/planShareLinks.js';

test('catalog share links open only the selected plan, not the current item or overlays', () => {
    const currentUrl = 'https://example.test/item/event-recItem?session=old&view=present&action=checkout#details';
    assert.equal(buildPlanShareUrl(currentUrl, 'recPlan', 'plan'), 'https://example.test/?session=recPlan&view=plan');
});

test('presentation share links open the same session in presentation view', () => {
    const url = new URL(buildPlanShareUrl('https://example.test', 'plan & one', 'present'));
    assert.equal(url.pathname, '/');
    assert.equal(url.searchParams.get('session'), 'plan & one');
    assert.equal(url.searchParams.get('view'), 'present');
});

test('on a brand domain plan links open the shop page', t => {
    globalThis.document = { documentElement: { dataset: { appRoot: '/shop' } } };
    t.after(() => { delete globalThis.document; });
    assert.equal(buildPlanShareUrl('https://brand.test', 'recPlan', 'plan'), 'https://brand.test/shop?session=recPlan&view=plan');
});

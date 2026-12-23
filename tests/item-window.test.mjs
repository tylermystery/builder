import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getRecordPrice, parseOptions } from '../utils.js';
import { describeDuration, describeQuantity, formatPriceChange, keyFacts, priceBreakdown, pricingUnit } from '../utils/priceBreakdown.mjs';

const OPTIONS = `[Size] (required)
Regular
Large [price: +50]
Private hire [price: 400]
[Extras]
Off-peak [price: -10%]
Second discount [price: -5%]
No gear [price: -12]
Setup [price: +20]`;

test('the breakdown always adds up to the price the plan charges', () => {
    const groups = parseOptions(OPTIONS);
    for (const base of [0, 79, 240.5]) {
        const record = { fields: { Price: base, Options: OPTIONS } };
        const extras = [undefined, 0, 3, [0, 1], [0, 2, 3], [0, 1, 2, 3]];
        for (const size of [undefined, 0, 1, 2]) for (const extra of extras) {
            const selections = {};
            if (size !== undefined) selections.group0 = size;
            if (extra !== undefined) selections.group1 = extra;
            const { lines, unit } = priceBreakdown(base, groups, selections);
            const expected = getRecordPrice(record, selections);
            assert.ok(Math.abs(unit - expected) < 1e-9, JSON.stringify(selections));
            assert.ok(Math.abs(lines.reduce((sum, line) => sum + line.amount, 0) - expected) < 1e-9, 'lines sum to the price');
        }
    }
});

test('a set price replaces the base price line', () => {
    const { lines } = priceBreakdown(79, parseOptions(OPTIONS), { group0: 2, group1: 3 });
    assert.deepEqual(lines.map(line => [line.label, line.amount]), [['Private hire', 400], ['Setup', 20]]);
});

test('the quantity line uses the item\'s own unit and names the minimum', () => {
    assert.equal(describeQuantity({ quantity: 8, unit: 79, pricingType: 'Per Guest', minimum: 8 }), '8 guests (minimum) × $79.00');
    assert.equal(describeQuantity({ quantity: 1, unit: 40, pricingType: 'per hour' }), '1 hour × $40.00');
    assert.equal(describeQuantity({ quantity: 3, unit: 20, pricingType: 'Flat Rate' }), '3 × $20.00');
    assert.equal(describeQuantity({ quantity: 1, unit: 20, pricingType: '' }), '');
    assert.equal(pricingUnit('Hourly'), 'hour');
    assert.equal(formatPriceChange(-12), '−$12.00');
    assert.equal(formatPriceChange(5), '+$5.00');
});

test('key facts add missing units and leave long notes to the details', () => {
    assert.deepEqual(keyFacts({ Duration: 1.5, Capacity: '20-60' }, 8), ['1.5 hours', '20-60 guests', '8 minimum']);
    assert.deepEqual(keyFacts({ Duration: '2 to 3 hours', Capacity: 'Up to 40 people' }), ['2 to 3 hours', 'Up to 40 people']);
    assert.deepEqual(keyFacts({ Capacity: 'Sixty seated downstairs, ninety standing across both floors' }), []);
    assert.deepEqual(keyFacts({}), []);
    assert.equal(describeDuration('0.5'), '30 minutes');
    assert.equal(describeDuration(1), '1 hour');
});

test('price, quantity and the main action are in the footer, at the end of the details column', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const start = html.indexOf('id="modal-footer"');
    const footer = html.slice(start, html.indexOf('id="checkout-modal-overlay"'));
    const order = ['modal-item-description', 'modal-options-container', 'modal-item-time-container', 'modal-notes-container', 'modal-details-section', 'modal-collab-container', 'modal-similar-offerings', 'modal-footer']
        .map(id => html.indexOf(`id="${id}"`));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    for (const id of ['modal-footer-price', 'modal-quantity-selector', 'modal-add-to-plan-btn', 'modal-rapid-pay-btn', 'modal-chip-in-btn']) {
        assert.equal(html.split(`id="${id}"`).length, 2, `one ${id}`);
        assert.ok(footer.includes(`id="${id}"`), id);
    }
});

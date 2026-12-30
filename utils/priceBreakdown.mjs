// How an item's price adds up, for the item window's footer. Follows the same rules
// as getRecordPrice in utils.js (the tests check that the two always agree): an
// option with a set price replaces what came before it, +/- options add to it, and
// percentages are summed and applied to the result.

export function formatMoney(amount) {
    const value = Math.abs(Number(amount) || 0).toFixed(2);
    return `${amount < 0 && value !== '0.00' ? '−' : ''}$${value}`;
}

/** "+$5.00" / "−$12.00" */
export const formatPriceChange = amount => (amount < 0 ? formatMoney(amount) : `+${formatMoney(amount)}`);

const isNumber = value => value !== null && value !== undefined && !Number.isNaN(value);

/**
 * @param {number} basePrice - the item's own price
 * @param {Array} groups - option groups from parseOptions
 * @param {Object} selections - { group0: 1, group1: [0, 2] }
 * @returns {{ lines: Array<{label: string, amount: number, percent?: number, base?: boolean}>, unit: number }}
 */
export function priceBreakdown(basePrice, groups = [], selections = {}) {
    let lines = [{ label: 'Base price', amount: Number(basePrice) || 0, base: true }];
    let price = lines[0].amount;
    const percents = [];
    const keys = Object.keys(selections || {})
        .filter(key => /^group\d+$/.test(key))
        .sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)));

    for (const key of keys) {
        const options = groups[Number(key.slice(5))]?.options;
        if (!options) continue;
        for (const index of [].concat(selections[key])) {
            const option = options[index];
            if (!option) continue;
            if (isNumber(option.priceOverride)) {
                price = option.priceOverride;
                lines = [{ label: option.name, amount: price, base: true }];
                continue;
            }
            if (isNumber(option.priceModifier)) {
                price += option.priceModifier;
                if (option.priceModifier !== 0) lines.push({ label: option.name, amount: option.priceModifier });
            }
            if (isNumber(option.pricePercent) && option.pricePercent !== 0) percents.push(option);
        }
    }

    const subtotal = price;
    for (const option of percents) {
        const amount = subtotal * (option.pricePercent / 100);
        price += amount;
        lines.push({ label: option.name, amount, percent: option.pricePercent });
    }
    return { lines, unit: price };
}

/** What one of this item is: "guest" for "Per Guest", "hour" for "per hour", or '' for a flat price. */
export function pricingUnit(pricingType) {
    const text = String(pricingType || '').toLowerCase();
    const match = text.match(/\bper\s+([a-z]+)/);
    if (match) return match[1];
    return { hourly: 'hour', daily: 'day', weekly: 'week', monthly: 'month' }[text.trim()] || '';
}

const plural = (word, count) => {
    if (count === 1) return word;
    return { person: 'people', class: 'classes' }[word] || (word.endsWith('s') ? word : `${word}s`);
};

/** "8 guests × $79.00", "× 3 at $20.00 each", or a plain unit when there is only one. */
export function describeQuantity({ quantity, unit, pricingType, minimum = 1 }) {
    const word = pricingUnit(pricingType);
    const minimumNote = minimum > 1 && quantity === minimum ? ' (minimum)' : '';
    if (word) return `${quantity} ${plural(word, quantity)}${minimumNote} × ${formatMoney(unit)}`;
    if (quantity === 1) return '';
    return `${quantity}${minimumNote} × ${formatMoney(unit)}`;
}

/** Durations are stored as hours; a bare number needs its unit, anything else is the owner's own words. */
export function describeDuration(value) {
    const text = String(value ?? '').trim();
    if (!/^\d+(\.\d+)?$/.test(text)) return text;
    const hours = Number(text);
    if (hours > 0 && hours < 1) return `${Math.round(hours * 60)} minutes`;
    return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/** The short line of facts under an item's name. */
export function keyFacts(fields = {}, minimum = 1) {
    const capacity = String(fields.Capacity ?? '').trim();
    // "8-200 guests" already says the minimum is 8.
    const alreadySaid = Number(capacity.match(/^(\d+)\s*[-–—]/)?.[1]) === minimum;
    return [
        describeDuration(fields.Duration),
        // A long capacity note belongs in the details, not in a one-line summary.
        capacity && capacity.length <= 24 ? (/[a-z]/i.test(capacity) ? capacity : `${capacity} guests`) : '',
        minimum > 1 && !alreadySaid ? `${minimum} minimum` : ''
    ].filter(text => text && text.length <= 32);
}

/** The number in an item's price as typed in the catalog ("$1,200.00", "40", "$38"), or 0 without one. */
export const priceNumber = value => Number.parseFloat(String(value ?? '').replace(/[^0-9.-]+/g, '')) || 0;

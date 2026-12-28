/** A store's "Shop type label" may list several, separated by "|"; the first is shown. */
export const firstLabel = value => String(value || '').split('|').map(part => part.trim()).find(Boolean) || '';

// Which listings are about serving alcohol, and whether someone is 21. Shared by the browser and the
// server, so every list, page and index agrees. The browser side is ageCheck.js.
//
// Twilio approves our texts only if every such listing is behind a full date of birth (TEXTING_SETUP.md).
// Plans are not: what is in someone's plan stays visible to the people on it.
export const MINIMUM_AGE = 21;

const DRINKS = String.raw`beers?|wines?|cocktails?|liquors?|whiske?ys?|vodkas?|tequilas?|champagnes?|mimosas?|sangrias?|margaritas?|bartend(?:er|ers|ing)|mixology|happy hours?|(?:hosted|open|cash|full|beer|wine|cocktail|whiske?y|tiki) bars?`;
const PLACES = String.raw`brew ?pubs?|brewer(?:y|ies)|winer(?:y|ies)|distiller(?:y|ies)|pubs?|tap ?rooms?|speakeasy|speakeasies`;
// No lookbehind here: older iPhones can't read it, and the whole app would fail to load.
const HARMLESS = String.raw`(?:root|ginger) beers?|non-alcoholic \w+`;
const has = (pattern, text) => pattern.test(String(text || '').replace(new RegExp(HARMLESS, 'gi'), ''));
const word = source => new RegExp(String.raw`\b(?:${source})\b`, 'i');
const IN_NAME = word(`${DRINKS}|${PLACES}`);
const IN_DESCRIPTION = word(String.raw`${DRINKS.replace('|happy hours?', '')}|irish pub`);
const PHRASES = new RegExp(String.raw`\b(?:(${HARMLESS})|${DRINKS}|${PLACES})\b`, 'gi');

/** A listing for alcohol. A category isn't one: its page lists other things too, so only its wording is trimmed (hideAlcohol). */
export function isAlcoholItem(record) {
    const fields = record?.fields || {};
    if (fields['Item Type'] === 'Grouping') return false;
    return has(IN_NAME, fields.Name) || has(IN_DESCRIPTION, fields.Description);
}

/** Other listings' text, for someone whose age we don't know: "venues, 21+ options, parks". */
export function hideAlcohol(text) {
    if (typeof text !== 'string') return text;
    const hidden = text.replace(PHRASES, (found, harmless) => harmless || '21+ options');
    return hidden === text ? text : hidden.replace(/21\+ options(?:(?:,? and |,? or |, | & |\/)21\+ options)+/g, '21+ options');
}

/** Options that only name such listings, as categories have. */
export const namesAlcohol = text => has(IN_NAME, text);

/** Reads a date of birth. Returns null unless it is a real day in the past 120 years. */
export function readBirthDate({ year, month, day } = {}, now = new Date()) {
    const [y, m, d] = [year, month, day].map(value => /^\d{1,4}$/.test(String(value ?? '').trim()) ? Number(value) : NaN);
    const date = new Date(Date.UTC(y, m - 1, d));
    if (!(y >= now.getUTCFullYear() - 120) || date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d || date > now) return null;
    return { year: y, month: m, day: d };
}

/** Whether they have had their 21st birthday, by the date in Hawaii, the last place in the US it starts. */
export function isOldEnough({ year, month, day }, now = new Date()) {
    const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Honolulu', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).split('-').map(Number);
    return y - year - (m < month || (m === month && d < day) ? 1 : 0) >= MINIMUM_AGE;
}

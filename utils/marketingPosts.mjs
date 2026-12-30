// Rules for the weekly post maker, shared by the store dashboard and /api/marketing-posts:
// what each network allows, the links that say where a visitor came from, and what a person
// has to look at before a post is used.
import { originalPhoto } from './itemPhotos.mjs';

export const PLATFORMS = [
    { id: 'linkedin', name: 'LinkedIn', width: 1200, height: 627, limit: 3000, photos: 9 },
    { id: 'instagram', name: 'Instagram', width: 1080, height: 1350, limit: 2200, photos: 10, hashtags: 30, bioLink: true },
    { id: 'facebook', name: 'Facebook', width: 1200, height: 630, limit: 5000, photos: 10 },
];
export const platform = id => PLATFORMS.find(entry => entry.id === id);
export const MAX_POST_PHOTOS = 5;
const DAY = 86400000;

/** The activity's address, marked so an inquiry says which post it came from (tools/brand-sites/visit-source.mjs). */
export function trackedLink(link, campaign, platformId) {
    const url = new URL(link);
    url.searchParams.set('utm_source', platformId);
    url.searchParams.set('utm_medium', 'social');
    url.searchParams.set('utm_campaign', campaign);
    return url.toString();
}

/** A library photo cropped to the shape a network shows; with `name`, as a file to save. */
export function photoFor(url, platformId, { width, name } = {}) {
    const { width: full, height } = platform(platformId);
    const size = width || full;
    const steps = [`c_fill,g_auto,w_${size},h_${Math.round(height * size / full)},f_jpg,q_auto:good`, name && `fl_attachment:${name.replace(/[^a-z0-9-]+/gi, '-')}`].filter(Boolean);
    return originalPhoto(url).replace('/upload/', `/upload/${steps.join('/')}/`);
}

const straight = value => String(value || '').replace(/[“”„«»]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
const words = value => straight(value).split(' ').filter(Boolean).length;
const numbers = value => straight(value).match(/\d[\d,]*(?:\.\d+)?/g)?.map(number => number.replace(/,/g, '')) || [];
const withoutLinks = value => String(value || '').replace(/https?:\/\/\S+/g, ' ');

const CLAIMS = [
    [/\b(?:best|top-rated|number one|award[- ]winning|most popular|unmatched|guaranteed?|world[- ]class|favou?rite)\b|#1\b/i, found => `“${found}” is a claim people may ask you to back up.`],
    [/\b(?:yesterday|last (?:night|week|weekend|month|year)|this (?:past )?(?:week|weekend)|recently|just (?:hosted|wrapped|finished|ran))\b/i, found => `“${found}” says when something happened. Is it true?`],
    [/\b(?:dozens|hundreds|thousands|countless|every (?:client|team|company)|(?:clients|teams|companies|people|guests|everyone|everybody) (?:love|loves|loved|rave|raved|agree|say|says))\b/i, found => `“${found}” speaks for your clients. Is it true?`],
];

/**
 * What to look at in a post before using it. `stop` means it can't be approved as it is.
 * `facts` is everything the activity's page says; a number that isn't in it may be made up.
 */
export function checkPost(text, { platformId, quote, facts = '' }) {
    const found = [];
    const add = (message, stop = false) => found.push({ message, stop });
    const body = withoutLinks(text);
    const plain = straight(body);
    const { name, limit, hashtags } = platform(platformId);
    if (!String(text || '').trim()) return [{ message: 'This post is empty.', stop: true }];
    if (String(text).length > limit) add(`${name} allows ${limit.toLocaleString('en-US')} characters. This has ${String(text).length.toLocaleString('en-US')}.`, true);
    const tags = body.match(/(?<!\S)#[\p{L}\p{N}_]+/gu) || [];
    if (hashtags && tags.length > hashtags) add(`${name} allows ${hashtags} hashtags. This has ${tags.length}.`, true);

    const said = straight(quote?.text);
    const kept = Boolean(said) && plain.includes(said);
    if (said && !kept) add('The client’s exact words aren’t in this post.');
    const rest = kept ? plain.replace(said, ' ') : plain;
    for (const [, inside] of rest.matchAll(/"([^"]+)"/g)) {
        if (words(inside) > 3) add(`“${inside.trim()}” reads like someone said it, but it isn’t the approved quote. Take it out or remove the quotation marks.`, true);
    }
    if (/\{\{|\}\}|\[(?:name|our company)\]/i.test(rest)) add('Part of this is a placeholder. Replace it with real words.', true);

    const known = new Set(numbers(`${facts} ${said}`));
    const unknown = [...new Set(numbers(rest))].filter(number => !known.has(number));
    if (unknown.length) add(`${unknown.join(', ')} ${unknown.length === 1 ? 'isn’t' : 'aren’t'} on the activity’s page. Check ${unknown.length === 1 ? 'it is' : 'they are'} right.`);
    const source = straight(facts).toLowerCase();
    for (const [pattern, message] of CLAIMS) {
        const claim = pattern.exec(rest)?.[0];
        if (claim && !source.includes(claim.toLowerCase())) add(message(claim));
    }
    return found;
}

/** The whole post: the words, the client's quote where the writer left room for it, the link, then hashtags. */
export function composePost({ text, hashtags = [] }, { platformId, quote, link }) {
    const said = quote ? `“${quote.text}”\n— ${quote.credit}` : '';
    let body = String(text || '').trim();
    if (said) {
        body = body.replace(/["“”]*\{\{\s*QUOTE\s*\}\}["“”]*(?:[ \t]*[-–—][^\n]*)?/i, `\n\n${said.replace(/\$/g, '$$$$')}\n\n`);
        if (!body.includes(said)) body = `${body}\n\n${said}`;
    }
    body = body.replace(/\{\{\s*QUOTE\s*\}\}/gi, '').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    const more = platform(platformId).bioLink ? 'See how it works at the link in our bio.' : `See how it works: ${link}`;
    const tags = [...new Set(hashtags.map(tag => String(tag).replace(/[^\p{L}\p{N}_]/gu, '')).filter(Boolean))].slice(0, 8).map(tag => `#${tag}`).join(' ');
    return [body, more, tags].filter(Boolean).join('\n\n');
}

/** Whether a network's copy went out, is on its way, or may have gone out. A failed one can be tried again. */
export const isOut = (post, platformId) => Boolean(post.posted?.[platformId]) || Boolean(post.sends?.[platformId] && post.sends[platformId].state !== 'failed');

export const lastPosted = post => Object.values(post.posted || {}).sort().at(-1) || null;

/** Activities in the order to post about them: never posted before ones posted a while ago. */
export function rankItems(items, posts) {
    const latest = new Map();
    for (const post of posts) {
        const at = lastPosted(post);
        if (at && at > (latest.get(post.itemId) || '')) latest.set(post.itemId, at);
    }
    return items.map(item => ({ ...item, lastPosted: latest.get(item.id) || null })).sort((a, b) =>
        (a.lastPosted || '').localeCompare(b.lastPosted || '')
        || Number(b.isActivity) - Number(a.isActivity)
        || Number(b.quotes > 0) - Number(a.quotes > 0)
        || Number(b.featured) - Number(a.featured)
        || a.name.localeCompare(b.name));
}

/** One line about whether this week's post is done. */
export function weekStatus(posts, now = Date.now()) {
    const last = posts.map(lastPosted).filter(Boolean).sort().at(-1);
    const next = posts.flatMap(post => Object.values(post.sends || {}).filter(send => send.state === 'scheduled' && send.dueAt).map(send => send.dueAt)).sort()[0];
    if (next) return `Your next post goes out ${new Date(next).toLocaleString('en-US', { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`;
    const waiting = posts.filter(post => post.status === 'approved' && !PLATFORMS.some(({ id }) => isOut(post, id))).length;
    if (waiting) return `${waiting === 1 ? 'One approved post is' : `${waiting} approved posts are`} waiting to be shared.`;
    if (posts.some(post => post.status === 'draft')) return 'You have a draft to check.';
    if (!last) return 'No posts shared yet. Start with the activity below.';
    const days = Math.floor((now - new Date(last)) / DAY);
    const ago = days < 1 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
    return days < 7 ? `You last shared a post ${ago}. The next one is due in ${7 - days} ${7 - days === 1 ? 'day' : 'days'}.` : `You last shared a post ${ago}. Time for a new one.`;
}

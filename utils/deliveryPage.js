// Small things both delivery pages and the store dashboard share.
import { authHeader } from './signedIn.js';

export const money = cents => `$${(cents / 100).toFixed(2)}`;
export const clockTime = value => new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const hoursText = ({ openFrom, openUntil }) => (openFrom && openUntil ? [openFrom, openUntil].map(value => clockTime(`2000-01-01T${value}`)).join(' – ') : '');
export const mapLink = address => `https://www.google.com/maps/dir/?${new URLSearchParams({ api: 1, destination: address })}`;

/** An element with its properties and children. Text is always set as text, never as HTML. */
export function el(tag, props = {}, ...children) {
    const { data, ...rest } = props;
    const node = Object.assign(document.createElement(tag), rest);
    Object.assign(node.dataset, data);
    node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
    return node;
}
export const facts = rows => el('dl', { className: 'dl-facts' }, rows.filter(([, value]) => value).flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)]));

export async function callDelivery(path, { body, query } = {}) {
    const response = await fetch(`/api/${path}${query ? `?${new URLSearchParams(query)}` : ''}`, {
        method: body ? 'POST' : 'GET', headers: { ...authHeader(), ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }),
    }).catch(() => { throw new Error('Could not connect. Check your connection and try again.'); });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw Object.assign(new Error(data?.error || (response.status === 429 ? 'Too many requests at once. Wait a minute, then try again.' : 'That didn’t work. Try again shortly.')), data, { status: response.status });
    return data;
}

/** Run `work` every so often while the page is being looked at. */
export function keepFresh(work, seconds) {
    const run = () => { if (!document.hidden) void work(); };
    setInterval(run, seconds * 1000);
    document.addEventListener('visibilitychange', run);
}

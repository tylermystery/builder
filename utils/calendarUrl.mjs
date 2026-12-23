// Turns the calendar links people copy into iCal feed links the app can read.
//
// Google's "shareable link" (calendar.google.com/calendar/u/0?cid=…) and embed
// link (…/calendar/embed?src=…) open a web page, not a feed. Both carry the
// calendar's id, which is enough to build its public iCal address.

const GOOGLE_GROUP_DOMAIN = 'group.calendar.google.com';

function decodeCid(cid) {
    let text = cid.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
    if (text.length % 4 === 1) text = text.slice(0, -1); // a cut-off link can end mid-character
    try { return atob(text); } catch { return ''; }
}

/** The Google calendar id (an email-like address) in a cid/src value, or ''. */
function googleCalendarId(value) {
    const id = (value.includes('@') ? value : decodeCid(value)).trim();
    const match = id.match(/^([^\s@/]+)@([a-z0-9.-]+)$/i);
    if (!match) return '';
    const [, name, domain] = match;
    // Copied links often lose their last characters. Every Google group calendar
    // shares one domain, so a partial one can be completed safely.
    const cutOff = domain.length >= 'group.'.length && GOOGLE_GROUP_DOMAIN.startsWith(domain.toLowerCase());
    return `${name}@${cutOff ? GOOGLE_GROUP_DOMAIN : domain}`;
}

/** The iCal feed for a Google share or embed link; any other link is returned unchanged. */
export function toCalendarFeedUrl(value) {
    if (typeof value !== 'string') return value;
    let url;
    try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value.trim()) ? value.trim() : `https://${value.trim()}`); } catch { return value; }
    if (!/^(calendar|www)\.google\.com$/i.test(url.hostname) || !url.pathname.startsWith('/calendar')) return value;
    if (url.pathname.startsWith('/calendar/ical/')) return value;
    const id = googleCalendarId(url.searchParams.get('cid') || url.searchParams.get('src') || '');
    return id ? `https://calendar.google.com/calendar/ical/${encodeURIComponent(id)}/public/basic.ics` : value;
}

/**
 * Ask the server to read a calendar link. Returns why it can't be read, or ''
 * when it can (or when the check itself could not be completed).
 */
export async function calendarLinkProblem(value) {
    try {
        const feedUrl = toCalendarFeedUrl(value).replace(/^webcals?:\/\//i, 'https://');
        const response = await fetch(`/api/calendar?url=${encodeURIComponent(feedUrl)}`);
        if (response.status !== 422) return '';
        return (await response.json()).error || 'That calendar link could not be read.';
    } catch {
        return '';
    }
}

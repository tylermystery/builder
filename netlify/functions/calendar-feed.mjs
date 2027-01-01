// /calendar-feed/<token>.ics: what Google, Apple or Outlook read when someone subscribes to their calendar.
// The address is the key (utils/calendar-link.mjs), since calendar apps can't sign in. It only reads.
import { calendarKey, readToken } from './utils/calendar-link.mjs';
import { gatherCalendar } from './utils/my-calendar.mjs';
import { liveOrigin } from './my-calendar.mjs';
import { sharedRecords } from './utils/shared-record.mjs';
import { calendarFile, cleanPrefs, subscribedEntries } from '../../utils/calendarEntries.mjs';

const NOTE_EVERY = 30 * 60 * 1000;
const say = (status, text, headers = {}) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex', ...headers } });
const readerName = agent => (/google/i.test(agent) ? 'Google' : /outlook|microsoft|exchange/i.test(agent) ? 'Outlook' : /dataaccess|ical|calendarstore|apple|ios|macos/i.test(agent) ? 'Apple' : 'A calendar app');

export function createCalendarFeedHandler({ records = sharedRecords('calendars'), gather = gatherCalendar, origin = liveOrigin, now = () => new Date() } = {}) {
    return async function calendarFeed(request) {
        if (!['GET', 'HEAD'].includes(request.method)) return say(405, 'Method not allowed');
        const token = readToken(new URL(request.url).pathname.replace(/^\/calendar-feed\//, '').replace(/\.ics$/, ''));
        const gone = () => say(404, 'This calendar link no longer works. Get a new one from your calendar on WhatTheFun.');
        if (!token) return gone();
        try {
            const key = calendarKey(token.userId);
            const saved = await records.read(key);
            if (!token.matches(saved?.code)) return gone();
            const prefs = cleanPrefs(saved.prefs);
            const { entries } = await gather(token.userId, prefs, { now: now() });
            const file = calendarFile(subscribedEntries(entries, prefs, now()), { origin: origin(), now: now() });
            if (!saved.readAt || now() - Date.parse(saved.readAt) > NOTE_EVERY) {
                const by = readerName(request.headers.get('user-agent') || '');
                await records.change(key, record => (record?.code === saved.code ? { ...record, readAt: now().toISOString(), readBy: by } : undefined)).catch(() => { /* only for showing */ });
            }
            return new Response(request.method === 'HEAD' ? null : file, { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="whatthefun.ics"', 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' } });
        } catch (error) {
            // Never an empty calendar: that would clear everything from the person's own.
            console.error('[calendar-feed] failed', { name: error?.name, status: error?.status });
            return say(503, 'This calendar can’t be read right now.', { 'Retry-After': '600' });
        }
    };
}

export default createCalendarFeedHandler();
export const config = { path: '/calendar-feed/*' };

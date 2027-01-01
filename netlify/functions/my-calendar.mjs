// /api/my-calendar: the signed-in person's own calendar, its switches, and its private address.
//
//   GET                       { entries, plans, stores, prefs, link }
//   PUT { prefs }             saves the switches; what they subscribe to follows
//   PUT { link: 'on' | 'new' | 'off' }   makes the address, replaces it (the old one stops), or stops it
//
// `link` is null, or { url, preview, readAt, readBy }: when a calendar app last read it. Settings are one
// shared record per person in Blobs (`calendars`). The address is always the live site's, which a
// calendar app can go on reading; `preview` says that this page isn't the live site.
import roster from './utils/plan-email-invites.mjs';
import { calendarKey, linkToken, newCode } from './utils/calendar-link.mjs';
import { gatherCalendar } from './utils/my-calendar.mjs';
import { sharedRecords } from './utils/shared-record.mjs';
import { cleanPrefs } from '../../utils/calendarEntries.mjs';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
export const liveOrigin = () => new URL(process.env.SITE_URL || process.env.URL || 'https://whatthefun.wtf').origin;

export function createMyCalendarHandler({ records = sharedRecords('calendars'), authenticate = roster.getActor, gather = gatherCalendar, origin = liveOrigin } = {}) {
    const linkOf = (userId, saved, request) => (!saved?.code ? null : {
        url: `${origin()}/calendar-feed/${linkToken(userId, saved.code)}.ics`, preview: new URL(request.url).origin !== origin(), readAt: saved.readAt || null, readBy: saved.readBy || null
    });
    return async function myCalendar(request) {
        if (!['GET', 'PUT'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        const actor = authenticate(request);
        if (!actor) return json(401, { error: 'Sign in to see your calendar.' });
        const key = calendarKey(actor.id);
        try {
            if (request.method === 'GET') {
                const saved = await records.read(key);
                const prefs = cleanPrefs(saved?.prefs);
                return json(200, { ...await gather(actor.id, prefs), prefs, link: linkOf(actor.id, saved, request) });
            }
            const body = await request.json().catch(() => null);
            if (body?.prefs && typeof body.prefs === 'object') {
                const saved = await records.change(key, record => ({ ...record, prefs: cleanPrefs(body.prefs) }));
                return json(200, { prefs: saved.prefs });
            }
            if (!['on', 'new', 'off'].includes(body?.link)) return json(400, { error: 'Unsupported change.' });
            const saved = await records.change(key, record => {
                if (body.link === 'on' && record?.code) return undefined;
                const { code, readAt, readBy, ...rest } = record || {};
                return body.link === 'off' ? rest : { ...rest, code: newCode() };
            });
            return json(200, { link: linkOf(actor.id, saved, request) });
        } catch (error) {
            console.error('[my-calendar] failed', { name: error?.name, status: error?.status });
            return json(503, { error: request.method === 'GET' ? 'Your calendar couldn’t be loaded. Please try again.' : 'That couldn’t be saved. Please try again.' });
        }
    };
}

export default createMyCalendarHandler();
export const config = { path: '/api/my-calendar' };

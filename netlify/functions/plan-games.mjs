// /api/plan-games: how many games, challenges and questions people finished on a plan. Each one
// counts as something done in the plan's status (utils/planGames.js).
//
//   GET  ?sessionId              { done }
//   POST { sessionId, id, count } adds to it. Sent again with the same id, it counts once.
//
// Only the number is kept, not who played or how it went. Anyone with the plan's link can play, so
// signing in isn't needed. One record per plan in Netlify Blobs, shared by every release; previews
// keep a practice count of their own.
import { readPlan } from './utils/plan-guests.mjs';
import { catalogAccess } from './utils/published-catalog.mjs';
import { sharedRecords } from './utils/shared-record.mjs';
import { isRecordId } from './utils/wtf-directory.mjs';

const MOST_AT_ONCE = 100;
const MOST = 100000;
const REMEMBERED = 200; // ids of the latest additions, to recognize one that is sent again
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

export function createPlanGamesHandler({
    recordsFor = practice => sharedRecords(practice ? 'plan-games-practice' : 'plan-games'),
    load = readPlan,
    access = url => catalogAccess(url, process.env.NETLIFY_DEV)
} = {}) {
    return async function planGames(request) {
        if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        const url = new URL(request.url);
        const adding = request.method === 'POST';
        const input = adding ? await request.json().catch(() => null) : Object.fromEntries(url.searchParams);
        const { sessionId, id, count } = input || {};
        if (!isRecordId(sessionId)) return json(400, { error: 'Invalid plan.' });
        if (adding && (!/^[\w-]{8,64}$/.test(typeof id === 'string' ? id : '') || !Number.isInteger(count) || count < 1 || count > MOST_AT_ONCE)) return json(400, { error: 'Invalid count.' });
        try {
            const records = recordsFor(access(url) === 'read-only');
            let record = await records.read(sessionId);
            if (adding) {
                if (!record && !await load(sessionId)) return json(404, { error: 'This plan is no longer available.' });
                record = await records.change(sessionId, found => {
                    const { done = 0, ids = [] } = found || {};
                    if (ids.includes(id)) return undefined;
                    return { done: Math.min(done + count, MOST), ids: [...ids, id].slice(-REMEMBERED) };
                });
            }
            return json(200, { done: record?.done || 0 });
        } catch (error) {
            console.error('[plan-games]', { name: error?.name, message: error?.message });
            return json(503, { error: 'Games could not be counted. Try again shortly.' });
        }
    };
}

export default createPlanGamesHandler();
export const config = { path: '/api/plan-games', rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain'] } };

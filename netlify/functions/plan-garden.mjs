// /api/plan-garden: the group garden of a plan. The rules are in utils/gardenRules.mjs.
//
//   GET  ?sessionId                            the garden, and whether you can tend it
//   POST { sessionId, id, act: 'bonus' }       a game was won: one more turn for everyone
//   POST { sessionId, id, act, plot, seed }    use a turn: 'plant', 'water', 'feed' or 'weed' (signed in)
//
// Turns for finished tasks are added where tasks are saved (plan-write.mjs), not here. Anyone with the plan's
// link can look and play, as with the games; tending needs an account, so a turn always has a name to it.
// Sent again with the same id, a request counts once.
import roster from './utils/plan-email-invites.mjs';
import { addBonus, gardenView, isRepeat, remember, tend } from '../../utils/gardenRules.mjs';
import { gardenRecords, newGarden } from './utils/garden-store.mjs';
import { readPlan } from './utils/plan-guests.mjs';
import { isRecordId } from './utils/wtf-directory.mjs';

const ACTS = ['plant', 'water', 'feed', 'weed', 'bonus'];
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const isOff = plan => {
    try { return JSON.parse(plan.fields?.['Items with Variations'] || '{}')?.eventDetails?._celebration?.garden === false; } catch { return false; }
};

export function createPlanGardenHandler({ recordsFor = gardenRecords, load = readPlan, start = newGarden, authenticate = roster.getActor, now = Date.now } = {}) {
    return async function planGarden(request) {
        if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        const url = new URL(request.url);
        const acting = request.method === 'POST';
        const input = (acting ? await request.json().catch(() => null) : Object.fromEntries(url.searchParams)) || {};
        const { sessionId, id, act } = input;
        if (!isRecordId(sessionId)) return json(400, { error: 'Invalid plan.' });
        if (acting && (!ACTS.includes(act) || !/^[\w-]{8,64}$/.test(typeof id === 'string' ? id : ''))) return json(400, { error: 'Choose what to do.' });
        const actor = authenticate(request);
        if (acting && act !== 'bonus' && !actor) return json(401, { error: 'Sign in to tend the garden.' });
        const who = actor ? actor.name.trim().split(/\s+/)[0].slice(0, 30) || 'Someone' : 'A guest';
        const answer = (status, garden, extra) => json(status, { garden: gardenView(garden, { names: !!actor }), mayTend: !!actor, ...extra });
        try {
            const records = recordsFor(url);
            let garden = await records.read(sessionId);
            if (acting || !garden) {
                const plan = await load(sessionId);
                if (!plan) return json(404, { error: 'This plan is no longer available.' });
                if (acting && isOff(plan)) return json(403, { error: 'The garden is turned off for this plan.' });
                if (acting && plan.fields?.Archived) return json(403, { error: 'This plan is archived, so its garden is resting.' });
            }
            if (!garden) {
                const first = await start(sessionId);
                garden = await records.change(sessionId, found => (found ? undefined : first));
            }
            if (!acting) return answer(200, garden);
            let error = '';
            garden = await records.change(sessionId, found => {
                error = '';
                if (isRepeat(found, id)) return undefined;
                if (act === 'bonus') {
                    const more = addBonus(found, who, now());
                    if (!more) error = 'That’s plenty of game bonuses for today. The garden will be here tomorrow.';
                    return more ? remember(more, id) : undefined;
                }
                const result = tend(found, input, who, now());
                error = result.error || '';
                return result.garden ? remember(result.garden, id) : undefined;
            });
            return error ? answer(409, garden, { error }) : answer(200, garden);
        } catch (error) {
            console.error('[plan-garden]', { name: error?.name, message: error?.message, status: error?.status });
            if (error?.status === 404) return json(404, { error: 'This plan is no longer available.' });
            return json(503, { error: 'The garden can’t be reached. Please try again shortly.' });
        }
    };
}

export default createPlanGardenHandler();
export const config = { path: '/api/plan-garden' };

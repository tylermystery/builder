// /api/plan-garden: the group garden of a plan. The rules are in utils/gardenRules.mjs.
//
//   GET  ?sessionId                            the garden, and whether you can tend it
//   POST { sessionId, id, act: 'bonus' }       a game was won: one more turn for everyone
//   POST { sessionId, id, act: 'complete' }    everything on the plan is done (its collaborators)
//   POST { sessionId, id, act, plot, seed }    use a turn: 'plant', 'water', 'feed' or 'weed' (signed in)
//
// Turns for finished tasks are added where tasks are saved (plan-write.mjs), not here. Anyone with the plan's
// link can look and play, as with the games; tending needs an account, so a turn always has a name to it.
// Sent again with the same id, a request counts once.
import roster from './utils/plan-email-invites.mjs';
import { LIMITS } from '../../utils/gardenLimits.mjs';
import { addBonus, finishPlan, gardenView, isRepeat, remember, tend, withGoals } from '../../utils/gardenRules.mjs';
import { gardener, gardenRecords, newGarden } from './utils/garden-store.mjs';
import { readPlan, readPlanRole } from './utils/plan-guests.mjs';
import { isRecordId } from './utils/wtf-directory.mjs';

const ACTS = ['plant', 'water', 'feed', 'weed', 'bonus', 'complete'];
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
/** What the plan's host chose (utils/celebrationSettings.js). */
function choicesOf(plan) {
    let saved = {};
    try { saved = JSON.parse(plan.fields?.['Items with Variations'] || '{}')?.eventDetails?._celebration || {}; } catch { /* then there are none */ }
    const limit = key => (LIMITS.includes(saved[key]) ? saved[key] : 0);
    return { off: saved.garden === false, bonuses: limit('bonusLimit'), turns: limit('turnLimit') };
}

export function createPlanGardenHandler({ recordsFor = gardenRecords, load = readPlan, readRole = readPlanRole, start = newGarden, authenticate = roster.getActor, now = Date.now } = {}) {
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
        const who = gardener(actor);
        const answer = (status, garden, extra) => json(status, { garden: gardenView(garden, { names: !!actor, me: actor?.id, now: now() }), mayTend: !!actor, ...extra });
        try {
            const records = recordsFor(url);
            let garden = await records.read(sessionId);
            let choices = {};
            if (acting || !garden) {
                const plan = await load(sessionId);
                if (!plan) return json(404, { error: 'This plan is no longer available.' });
                choices = choicesOf(plan);
                if (act === 'complete' && !['owner', 'editor', 'open'].includes(await readRole(actor, plan))) return json(403, { error: 'Only the people working on this plan can finish it.' });
                if (acting && choices.off) return json(403, { error: 'The garden is turned off for this plan.' });
                if (acting && plan.fields?.Archived) return json(403, { error: 'This plan is archived, so its garden is resting.' });
            }
            if (!garden) {
                const first = await start(sessionId);
                garden = await records.change(sessionId, found => (found ? undefined : first));
            }
            if (!acting) { // a garden from before there were goals may have reached some
                if (withGoals(garden, now()) !== garden) garden = await records.change(sessionId, found => withGoals(found, now()));
                return answer(200, garden);
            }
            let error = '';
            garden = await records.change(sessionId, found => {
                error = '';
                if (isRepeat(found, id)) return undefined;
                if (act === 'complete') { const bloomed = finishPlan(found, now()); return bloomed ? remember(bloomed, id) : undefined; }
                const result = act === 'bonus' ? addBonus(found, who, { now: now(), limit: choices.bonuses }) : tend(found, input, who, { now: now(), limit: choices.turns });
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

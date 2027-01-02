// The saved group garden of each plan (utils/gardenRules.mjs): one record in Netlify Blobs, shared by every
// release like the plan's games. Previews keep a practice garden of their own.
import { countTasks, emptyGarden } from '../../../utils/gardenRules.mjs';
import { catalogAccess } from './published-catalog.mjs';
import { sharedRecords } from './shared-record.mjs';
import { listRecords } from './task-plan-access.mjs';

export const gardenRecords = url => sharedRecords(catalogAccess(url, process.env.NETLIFY_DEV) === 'read-only' ? 'plan-garden-practice' : 'plan-garden');

/** Whoever does something in a garden, by first name. */
export const gardener = actor => (actor ? { id: actor.id, name: String(actor.name || '').trim().split(/\s+/)[0].slice(0, 30) || 'Someone' } : { id: 'guest', name: 'A guest' });

const OPEN = ['pending', 'in_progress', 'blocked'];
const statusOf = record => record?.fields?.Status || 'pending';

/** A plan's first garden has the turns of every task that is done already. */
export async function newGarden(planId, list = listRecords) {
    // Airtable can't pick them by plan (its formulas see a linked plan's name, not its id), so that is done here.
    const tasks = await list('Tasks', "{Status}='completed'", ['Status', 'ProjectId']);
    const garden = emptyGarden();
    return countTasks(garden, { done: tasks.filter(task => task.fields?.ProjectId?.includes(planId)).map(task => task.id) }) || garden;
}

/** After tasks were saved: `pairs` of { previous, current }. The task is saved already, so this never fails it. */
export async function countSavedTasks(url, pairs, actor, { recordsFor = gardenRecords } = {}) {
    const plans = new Map();
    for (const { previous, current } of pairs) {
        const planId = current?.fields?.ProjectId?.[0];
        const [was, is] = [previous && statusOf(previous), statusOf(current)];
        const change = !planId || was === is ? null : is === 'completed' ? 'done' : was === 'completed' && OPEN.includes(is) ? 'open' : null;
        if (!change) continue;
        if (!plans.has(planId)) plans.set(planId, { done: [], open: [] });
        plans.get(planId)[change].push(current.id);
    }
    await Promise.all([...plans].map(async ([planId, change]) => {
        try {
            // A plan without a garden yet counts all its finished tasks when it gets one.
            await recordsFor(url).change(planId, garden => (garden && countTasks(garden, change, { who: actor && gardener(actor) })) || undefined);
        } catch (error) { console.error('[plan-garden] Tasks not counted:', error?.name, error?.message); }
    }));
}

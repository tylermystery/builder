// The rules of a plan's group garden, for the page and the server (/api/plan-garden).
//
// Finished tasks (two turns) and won game bonuses (one) fill one pot for everyone on the plan. A turn plants
// a seed, waters or feeds a plant, or pulls a weed. Plants only grow: one that is left alone looks thirsty
// and weeds come up, but nothing is lost, and one turn puts a plant right again. What the group reaches
// together (GOALS) opens new seeds and things for the garden. Who helped is thanked by name, never ranked.
//
// A garden: { turns, tasks: { <taskId>: turns it gave }, finishers: { <taskId>: <person> }, plants: [plant], weededAt, log, ids,
//             people: { <person>: { name, bonus, plant, water, feed, weed } }, goals: { <goal>: when },
//             today: { day, used: { <person>: n }, won: { <person>: n } } }
// A plant:  { plot, seed, growth, wateredAt, fed, by, plantedAt }
// `who` is { id, name }; people who aren't signed in are all `guest`.
import { pacificDay } from './eventEnd.mjs';

const DAY = 24 * 60 * 60 * 1000;
export const SEEDS = { sunflower: 'Sunflower', tulip: 'Tulip', daisy: 'Daisy', lavender: 'Lavender', poppy: 'Poppy', strawberry: 'Strawberry', bluebell: 'Bluebell', rose: 'Rose' };
export const TASK_TURNS = 2;
export const STAGES = [[0, 'seed', 'Just planted'], [1, 'sprout', 'Sprouting'], [2, 'leaves', 'Growing leaves'], [4, 'bud', 'In bud'], [6, 'bloom', 'In bloom'], [9, 'full', 'In full bloom']];
export const FULL = 9;
export const THIRSTY_AFTER = 3 * DAY;
export const WEED_EVERY = 4 * DAY;
export const MOST_WEEDS = 3;
export const ROW = 4;
const FIRST_PLOTS = 12, MOST_PLOTS = 48;
const LOGGED = 30, REMEMBERED = 200;
/** A plan's own limits are its host's choice (celebrationSettings.js) and there are none by default. This one only stops a flood. */
export const MOST_BONUSES = 1000;

export const emptyGarden = () => ({ turns: 0, tasks: {}, finishers: {}, plants: [], weededAt: null, log: [], ids: [], people: {}, goals: {} });
export const stageOf = growth => STAGES.findLast(([from]) => growth >= from);
/** There is always an empty place, until the garden is as large as it gets. */
export const plotCount = plants => Math.min(MOST_PLOTS, Math.max(FIRST_PLOTS, Math.ceil((plants.length + 1) / ROW) * ROW));
export const isThirsty = (plant, now = Date.now()) => now - plant.wateredAt >= THIRSTY_AFTER;
export const weedCount = ({ plants, weededAt }, now = Date.now()) => (plants.length && weededAt ? Math.min(MOST_WEEDS, Math.max(0, Math.floor((now - weededAt) / WEED_EVERY))) : 0);

const BLOOM = 6;
const TENDING = ['plant', 'water', 'feed', 'weed'];
const helpers = garden => Object.values(garden.people || {}).filter(person => TENDING.some(act => person[act])).length;
/** What a group can reach, and what it opens: a seed or something in the garden (DECOR in components/garden/plants.js). */
export const GOALS = [
    { id: 'bloom', name: 'First bloom', need: 1, have: ({ plants }) => plants.filter(({ growth }) => growth >= BLOOM).length, seed: 'bluebell', gives: 'Bluebell seeds' },
    { id: 'together', name: 'Three people tending', need: 3, have: helpers, decor: 'lights', gives: 'String lights' },
    { id: 'plants', name: 'Ten plants', need: 10, have: ({ plants }) => plants.length, decor: 'bench', gives: 'A garden bench' },
    { id: 'tasks', name: 'Ten finished tasks', need: 10, have: ({ tasks }) => Object.keys(tasks).length, seed: 'rose', gives: 'Rose seeds' },
    { id: 'full', name: 'Five in full bloom', need: 5, have: ({ plants }) => plants.filter(({ growth }) => growth >= FULL).length, decor: 'pond', gives: 'A pond' },
    { id: 'done', name: 'Everything on the plan done', need: 1, have: () => 0, decor: 'fountain', gives: 'A fountain, and everything blooms' } // finishPlan
];
export const goalOfSeed = seed => GOALS.find(goal => goal.seed === seed);

/** With what was reached now. The same garden when nothing was. */
export function withGoals(garden, now = Date.now()) {
    const reached = GOALS.filter(goal => !garden.goals?.[goal.id] && goal.have(garden) >= goal.need);
    return reached.reduce((next, goal) => ({ ...next, goals: { ...next.goals, [goal.id]: now }, log: logged(next, { act: 'goal', goal: goal.id, at: now }) }), garden);
}

/** Everything on the plan is done: the whole garden blooms, once. It waits until something is planted. */
export function finishPlan(garden, now = Date.now()) {
    if (garden.goals?.done || !garden.plants.length) return null;
    return withGoals({
        ...garden, plants: garden.plants.map(plant => ({ ...plant, growth: FULL, wateredAt: now, fed: false })), weededAt: now,
        goals: { ...garden.goals, done: now }, log: logged(garden, { act: 'goal', goal: 'done', at: now })
    }, now);
}

const todayOf = (garden, now) => { const day = pacificDay(new Date(now)); return garden.today?.day === day ? garden.today : { day, used: {}, won: {} }; };
const counted = (today, which, { id }) => ({ ...today, [which]: { ...today[which], [id]: (today[which][id] || 0) + 1 } });
const thanked = (garden, act, { id, name }) => { const person = garden.people?.[id]; return { ...garden.people, [id]: { ...person, name, [act]: (person?.[act] || 0) + 1 } }; };

/** What can be done for a plant now, and why not. */
export function careFor(plant, now = Date.now()) {
    const full = plant.growth >= FULL, thirsty = isThirsty(plant, now);
    return {
        water: full && !thirsty ? 'It has all the water it needs.' : '',
        feed: full ? 'It’s fully grown.' : thirsty ? 'It’s thirsty. Water it first.' : plant.fed ? 'It was fed already. Water it before feeding it again.' : ''
    };
}

const logged = (garden, entry) => [...garden.log, entry].slice(-LOGGED);
const refuse = message => ({ error: message });

/** One turn used: { garden } as it is then, or { error }. `what`: { act, plot, seed }. `limit`: turns a person has in a day, 0 for any number. */
export function tend(garden, { act, plot, seed }, who, { now = Date.now(), limit = 0 } = {}) {
    const today = todayOf(garden, now);
    if (limit && (today.used[who.id] || 0) >= limit) return refuse(`You’ve used your ${limit === 1 ? 'turn' : `${limit} turns`} for today. There’s more to do tomorrow.`);
    if (garden.turns < 1) return refuse('There are no turns left. Finish a task or win a game bonus to earn one.');
    const plants = garden.plants.map(plant => ({ ...plant }));
    const plant = plants.find(each => each.plot === plot);
    const next = { ...garden, turns: garden.turns - 1, plants };
    let about = plant?.seed;
    if (act === 'plant') {
        if (!Object.hasOwn(SEEDS, seed)) return refuse('Choose a seed.');
        const goal = goalOfSeed(seed);
        if (goal && !garden.goals?.[goal.id]) return refuse(`${SEEDS[seed]} seeds come with a group goal: ${goal.name.toLowerCase()}.`);
        if (!Number.isInteger(plot) || plot < 0 || plot >= plotCount(plants)) return refuse('Choose a place in the garden.');
        if (plant) return refuse('Someone just planted something there. Choose another place.');
        plants.push({ plot, seed, growth: 0, wateredAt: now, fed: false, by: who.name, plantedAt: now });
        next.weededAt ??= now;
        about = seed;
    } else if (act === 'weed') {
        const weeds = weedCount(garden, now);
        if (!weeds) return refuse('There are no weeds now.');
        next.weededAt = now - (weeds - 1) * WEED_EVERY;
        // It had taken room: the smallest plant grows.
        const smallest = plants.filter(each => each.growth < FULL).sort((a, b) => a.growth - b.growth)[0];
        if (smallest) smallest.growth += 1;
    } else if (act === 'water' || act === 'feed') {
        if (!plant) return refuse('There is nothing planted there.');
        const why = careFor(plant, now)[act];
        if (why) return refuse(why);
        plant.growth = Math.min(FULL, plant.growth + (act === 'feed' ? 2 : 1));
        if (act === 'water') plant.wateredAt = now;
        plant.fed = act === 'feed';
    } else return refuse('Choose what to do.');
    return { garden: withGoals({ ...next, today: counted(today, 'used', who), people: thanked(garden, act, who), log: logged(garden, { act, who: who.name, ...(about && { seed: about }), at: now }) }, now) };
}

/** Each finished task adds its turns, once. Opened again, they are taken back as far as the pot has them: what
    was used stays used, and finishing the task again adds only what was taken. `who` finished them, if known. */
export function countTasks(garden, { done = [], open = [] }, { who = null, now = Date.now() } = {}) {
    const tasks = { ...garden.tasks }, finishers = { ...garden.finishers };
    let { turns } = garden;
    let added = 0, count = 0, changed = false;
    for (const id of done) {
        const more = TASK_TURNS - (tasks[id] || 0);
        if (who && !finishers[id]) { finishers[id] = who.id; changed = true; }
        if (more <= 0) continue;
        tasks[id] = TASK_TURNS;
        added += more;
        count += 1;
    }
    turns += added;
    for (const id of open) {
        if (finishers[id]) { delete finishers[id]; changed = true; }
        const back = Math.min(tasks[id] || 0, turns);
        if (!back) continue;
        turns -= back;
        tasks[id] -= back;
        if (!tasks[id]) delete tasks[id];
        changed = true;
    }
    if (!added && !changed) return null;
    return withGoals({
        ...garden, turns, tasks, finishers, people: who && done.length ? { ...garden.people, [who.id]: { ...garden.people?.[who.id], name: who.name } } : garden.people || {},
        log: added ? logged(garden, { act: 'task', count, turns: added, ...(who && { who: who.name }), at: now }) : garden.log
    }, now);
}

/** A game won: one more turn, as { garden } or { error }. `limit`: bonuses a person can win in a day, 0 for any number. */
export function addBonus(garden, who, { now = Date.now(), limit = 0 } = {}) {
    const today = todayOf(garden, now);
    if (limit && (today.won[who.id] || 0) >= limit) return refuse(`${limit === 1 ? 'Today’s game bonus is' : `All ${limit} of today’s game bonuses are`} won already. Playing on is just for fun.`);
    if (Object.values(today.won).reduce((sum, count) => sum + count, 0) >= MOST_BONUSES) return refuse('That’s plenty of game bonuses for today. The garden will be here tomorrow.');
    return { garden: { ...garden, turns: garden.turns + 1, today: counted(today, 'won', who), people: thanked(garden, 'bonus', who), log: logged(garden, { act: 'bonus', who: who.name, at: now }) } };
}

export const isRepeat = (garden, id) => garden.ids.includes(id);
export const remember = (garden, id) => ({ ...garden, ids: [...garden.ids, id].slice(-REMEMBERED) });

/** What the page gets. Names only for people who are signed in, and never which tasks were finished. */
export function gardenView(garden, { names = false, me = null, now = Date.now() } = {}) {
    const { turns, plants, weededAt, log, goals = {}, finishers = {} } = garden;
    const without = ({ by, who, ...rest }) => rest;
    const today = todayOf(garden, now);
    const finished = Map.groupBy(Object.values(finishers), id => id);
    const people = Object.entries(garden.people || {}).map(([id, { name, ...did }]) => ({ name, tasks: finished.get(id)?.length || 0, ...did, ...(id === me && { me: true }) }))
        .filter(({ name, me: mine, ...did }) => Object.values(did).some(Boolean)).sort((a, b) => a.name.localeCompare(b.name));
    return {
        turns, weededAt, plants: names ? plants : plants.map(without), log: names ? log : log.map(without), people: names ? people : [], goals, finished: Object.keys(garden.tasks).length,
        have: Object.fromEntries(GOALS.map(goal => [goal.id, Math.min(goal.need, goals[goal.id] ? goal.need : goal.have(garden))])), today: { used: today.used[me] || 0, won: today.won[me || 'guest'] || 0 }
    };
}

/** For the daily digest: "3 plants are thirsty, 4 turns waiting", or nothing. */
export function gardenLine({ turns, plants }, now = Date.now()) {
    const thirsty = plants.filter(plant => isThirsty(plant, now)).length;
    const parts = [thirsty && `${thirsty} ${thirsty === 1 ? 'plant is' : 'plants are'} thirsty`, turns > 0 && `${turns} ${turns === 1 ? 'turn is' : 'turns are'} waiting`].filter(Boolean);
    return parts.length ? `${parts.join(' and ')} in the group garden.` : '';
}

// The rules of a plan's group garden, for the page and the server (/api/plan-garden).
//
// Finished tasks and won game bonuses add turns to one pot for everyone on the plan. A turn plants a seed,
// waters or feeds a plant, or pulls a weed. Plants only grow: one that is left alone looks thirsty and
// weeds come up, but nothing is lost, and one turn puts a plant right again.
//
// A garden: { turns, tasks: { <taskId>: 1 }, plants: [plant], weededAt, log, ids, bonus: { day, count } }
// A plant:  { plot, seed, growth, wateredAt, fed, by, plantedAt }
const DAY = 24 * 60 * 60 * 1000;
export const SEEDS = { sunflower: 'Sunflower', tulip: 'Tulip', daisy: 'Daisy', lavender: 'Lavender', poppy: 'Poppy', strawberry: 'Strawberry' };
export const STAGES = [[0, 'seed', 'Just planted'], [1, 'sprout', 'Sprouting'], [2, 'leaves', 'Growing leaves'], [4, 'bud', 'In bud'], [6, 'bloom', 'In bloom'], [9, 'full', 'In full bloom']];
export const FULL = 9;
export const THIRSTY_AFTER = 3 * DAY;
export const WEED_EVERY = 4 * DAY;
export const MOST_WEEDS = 3;
export const ROW = 4;
const FIRST_PLOTS = 12, MOST_PLOTS = 48;
const LOGGED = 30, REMEMBERED = 200;
export const BONUSES_A_DAY = 100;

export const emptyGarden = () => ({ turns: 0, tasks: {}, plants: [], weededAt: null, log: [], ids: [] });
export const stageOf = growth => STAGES.findLast(([from]) => growth >= from);
/** There is always an empty place, until the garden is as large as it gets. */
export const plotCount = plants => Math.min(MOST_PLOTS, Math.max(FIRST_PLOTS, Math.ceil((plants.length + 1) / ROW) * ROW));
export const isThirsty = (plant, now = Date.now()) => now - plant.wateredAt >= THIRSTY_AFTER;
export const weedCount = ({ plants, weededAt }, now = Date.now()) => (plants.length && weededAt ? Math.min(MOST_WEEDS, Math.max(0, Math.floor((now - weededAt) / WEED_EVERY))) : 0);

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

/** One turn used: { garden } as it is then, or { error }. `what`: { act, plot, seed }, `who`: a name. */
export function tend(garden, { act, plot, seed }, who, now = Date.now()) {
    if (garden.turns < 1) return refuse('There are no turns left. Finish a task or win a game bonus to earn one.');
    const plants = garden.plants.map(plant => ({ ...plant }));
    const plant = plants.find(each => each.plot === plot);
    const next = { ...garden, turns: garden.turns - 1, plants };
    let about = plant?.seed;
    if (act === 'plant') {
        if (!Object.hasOwn(SEEDS, seed)) return refuse('Choose a seed.');
        if (!Number.isInteger(plot) || plot < 0 || plot >= plotCount(plants)) return refuse('Choose a place in the garden.');
        if (plant) return refuse('Someone just planted something there. Choose another place.');
        plants.push({ plot, seed, growth: 0, wateredAt: now, fed: false, by: who, plantedAt: now });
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
    return { garden: { ...next, log: logged(garden, { act, who, ...(about && { seed: about }), at: now }) } };
}

/** Each finished task adds one turn, once. Opened again, its turn is taken back unless the pot is empty:
    then it was used, and finishing the task again adds nothing. */
export function countTasks(garden, { done = [], open = [] }, now = Date.now()) {
    const tasks = { ...garden.tasks };
    let { turns } = garden;
    const added = done.filter(id => !tasks[id] && (tasks[id] = 1)).length;
    turns += added;
    let taken = 0;
    for (const id of open) if (tasks[id] && turns > 0) { delete tasks[id]; turns -= 1; taken += 1; }
    if (!added && !taken) return null;
    return { ...garden, turns, tasks, log: added ? logged(garden, { act: 'task', count: added, at: now }) : garden.log };
}

/** A game won: one more turn. Returns null once a day has had plenty. */
export function addBonus(garden, who, now = Date.now()) {
    const day = new Date(now).toISOString().slice(0, 10);
    const count = garden.bonus?.day === day ? garden.bonus.count : 0;
    if (count >= BONUSES_A_DAY) return null;
    return { ...garden, turns: garden.turns + 1, bonus: { day, count: count + 1 }, log: logged(garden, { act: 'bonus', who, at: now }) };
}

export const isRepeat = (garden, id) => garden.ids.includes(id);
export const remember = (garden, id) => ({ ...garden, ids: [...garden.ids, id].slice(-REMEMBERED) });

/** What the page gets. Names only for people who are signed in, and never which tasks were finished. */
export function gardenView({ turns, plants, weededAt, log }, { names = false } = {}) {
    const without = ({ by, who, ...rest }) => rest;
    return { turns, weededAt, plants: names ? plants : plants.map(without), log: names ? log : log.map(without) };
}

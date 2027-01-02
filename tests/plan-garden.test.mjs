import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlanGardenHandler } from '../netlify/functions/plan-garden.mjs';
import { countSavedTasks, newGarden } from '../netlify/functions/utils/garden-store.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { FULL, MOST_BONUSES, THIRSTY_AFTER, WEED_EVERY, addBonus, careFor, countTasks, emptyGarden, finishPlan, gardenLine, gardenView, isThirsty, plotCount, tend, weedCount, withGoals } from '../utils/gardenRules.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

const PLAN = 'recPlan1111111111', URL_ = new URL('https://site.test/api/plan-garden');
const NOW = Date.parse('2027-01-02T12:00:00Z');
const ANN = { id: 'recAnn', name: 'Ann' }, BO = { id: 'recBo', name: 'Bo' };
const task = (id, Status = 'completed') => ({ id, fields: { Status, ProjectId: [PLAN] } });

test('a plant grows with care, gets thirsty without losing anything, and one turn puts it right', () => {
    let garden = { ...emptyGarden(), turns: 50 };
    const act = (what, now = NOW) => { const result = tend(garden, what, ANN, { now }); if (result.garden) garden = result.garden; return result.error; };
    assert.equal(act({ act: 'plant', plot: 3, seed: 'tulip' }), undefined);
    assert.match(act({ act: 'plant', plot: 3, seed: 'daisy' }), /Someone just planted/);
    assert.match(act({ act: 'plant', plot: 99, seed: 'daisy' }), /Choose a place/);
    assert.match(act({ act: 'plant', plot: 4, seed: 'constructor' }), /Choose a seed/);
    assert.match(act({ act: 'water', plot: 4 }), /nothing planted/);
    act({ act: 'feed', plot: 3 });
    assert.match(act({ act: 'feed', plot: 3 }), /fed already/);
    act({ act: 'water', plot: 3 });
    assert.equal(garden.plants[0].growth, 3);
    assert.equal(garden.turns, 47, 'what was refused used no turn');
    const later = NOW + THIRSTY_AFTER;
    assert.ok(isThirsty(garden.plants[0], later));
    assert.match(act({ act: 'feed', plot: 3 }, later), /Water it first/);
    act({ act: 'water', plot: 3 }, later);
    assert.ok(!isThirsty(garden.plants[0], later) && garden.plants[0].growth === 4);
    while (garden.plants[0].growth < FULL) act({ act: 'water', plot: 3 }, later);
    assert.match(act({ act: 'water', plot: 3 }, later), /all the water/);
    assert.equal(careFor(garden.plants[0], later + THIRSTY_AFTER).water, '', 'grown plants still like water');
});

test('weeds come up slowly, and pulling one makes the smallest plant grow', () => {
    let garden = tend({ ...emptyGarden(), turns: 9 }, { act: 'plant', plot: 0, seed: 'poppy' }, ANN, { now: NOW }).garden;
    assert.match(tend(garden, { act: 'weed' }, ANN, { now: NOW }).error, /no weeds/);
    const later = NOW + WEED_EVERY * 20;
    assert.equal(weedCount(garden, later), 3);
    garden = tend(garden, { act: 'weed' }, ANN, { now: later }).garden;
    assert.deepEqual([weedCount(garden, later), garden.plants[0].growth], [2, 1]);
});

test('there is always an empty place until the garden is as large as it gets', () => {
    assert.deepEqual([0, 11, 12, 15, 16, 48].map(count => plotCount(Array(count))), [12, 12, 16, 16, 20, 48]);
});

test('a finished task is two turns, once; opening it again takes back only unused ones', () => {
    let garden = countTasks(emptyGarden(), { done: ['a', 'b'] }, { who: ANN, now: NOW });
    assert.equal(garden.turns, 4);
    assert.equal(countTasks(garden, { done: ['a'] }, { who: BO }), null, 'counted, and thanked for, already');
    garden = countTasks(garden, { open: ['a'] });
    assert.deepEqual([garden.turns, gardenView(garden, { names: true }).people], [2, [{ name: 'Ann', tasks: 1 }]]);
    garden = countTasks(garden, { done: ['a'] }, { who: BO, now: NOW });
    assert.deepEqual([garden.turns, garden.finishers], [4, { b: 'recAnn', a: 'recBo' }]);
    // One of its turns was used: what comes back is what was taken, however often.
    garden = { ...garden, turns: 1 };
    for (let i = 0; i < 3; i++) garden = countTasks(countTasks(garden, { open: ['a'] }), { done: ['a'] }, { who: BO });
    assert.equal(garden.turns, 1);
    const old = { turns: 0, tasks: { a: 1 }, plants: [], log: [], ids: [], weededAt: null };
    assert.equal(countTasks(old, { open: ['a'] }), null, 'a garden from before');
    assert.equal(gardenView(old, { names: true }).turns, 0);
});

test('a day has no limit until the host sets one, each person for themselves, by the day in Pacific time', () => {
    let garden = { ...emptyGarden(), turns: 99 };
    for (let i = 0; i < 40; i++) garden = addBonus(garden, ANN, { now: NOW }).garden;
    for (let plot = 0; plot < 12; plot++) garden = tend(garden, { act: 'plant', plot, seed: 'daisy' }, ANN, { now: NOW }).garden;
    assert.match(addBonus(garden, ANN, { now: NOW, limit: 3 }).error, /All 3 of today’s game bonuses/);
    assert.match(tend(garden, { act: 'feed', plot: 1 }, ANN, { now: NOW, limit: 1 }).error, /used your turn for today/);
    assert.ok(addBonus(garden, BO, { now: NOW, limit: 3 }).garden && tend(garden, { act: 'feed', plot: 1 }, BO, { now: NOW, limit: 1 }).garden, 'someone else has their own');
    assert.ok(addBonus(garden, ANN, { now: Date.parse('2027-01-03T07:59:00Z'), limit: 3 }).error, 'still the same evening');
    assert.ok(addBonus(garden, ANN, { now: Date.parse('2027-01-03T08:00:00Z'), limit: 3 }).garden);
    assert.ok(addBonus({ ...garden, today: { day: '2027-01-02', used: {}, won: { a: MOST_BONUSES } } }, ANN, { now: NOW }).error, 'a flood is stopped');
});

test('what the group reaches opens seeds, once, and nothing is ranked', () => {
    let garden = { ...emptyGarden(), turns: 20 };
    const act = (what, who = ANN) => { const result = tend(garden, what, who, { now: NOW }); if (result.garden) garden = result.garden; return result.error; };
    assert.match(act({ act: 'plant', plot: 0, seed: 'bluebell' }), /Bluebell seeds come with a group goal: first bloom/);
    act({ act: 'plant', plot: 0, seed: 'daisy' });
    for (const who of [BO, ANN, BO, ANN, BO, ANN]) { garden.plants[0].wateredAt = NOW; act({ act: 'water', plot: 0 }, who); }
    assert.deepEqual(garden.goals, { bloom: NOW });
    assert.equal(act({ act: 'plant', plot: 1, seed: 'bluebell' }, { id: 'recCy', name: 'Cy' }), undefined);
    assert.deepEqual(Object.keys(garden.goals), ['bloom', 'together']);
    assert.equal(withGoals(garden), garden);
    const view = gardenView(garden, { names: true, me: 'recBo', now: NOW });
    assert.deepEqual(view.people.map(({ name }) => name), ['Ann', 'Bo', 'Cy']);
    assert.deepEqual(view.people[1], { name: 'Bo', tasks: 0, water: 3, me: true });
    assert.deepEqual([view.have.plants, view.today.used], [2, 3]);
    assert.ok(!JSON.stringify(view).includes('recCy'), 'no ids');
});

test('everything done: the whole garden blooms, once', () => {
    assert.equal(finishPlan(emptyGarden()), null, 'nothing to bloom yet');
    const garden = tend({ ...emptyGarden(), turns: 3 }, { act: 'plant', plot: 0, seed: 'poppy' }, ANN, { now: NOW }).garden;
    const bloomed = finishPlan(garden, NOW + WEED_EVERY * 3);
    assert.deepEqual([bloomed.plants[0].growth, weedCount(bloomed, NOW + WEED_EVERY * 3), Object.keys(bloomed.goals).sort()], [FULL, 0, ['bloom', 'done']]);
    assert.equal(finishPlan(bloomed), null);
});

test('the digest’s line says what the garden needs, or nothing', () => {
    const plants = [0, 1, 2].map(plot => ({ plot, seed: 'daisy', growth: 2, wateredAt: NOW }));
    const line = (turns, now = NOW) => gardenLine({ turns, plants }, now);
    assert.equal(line(4, NOW + THIRSTY_AFTER), '3 plants are thirsty and 4 turns are waiting in the group garden.');
    assert.deepEqual([line(1), line(0)], ['1 turn is waiting in the group garden.', '']);
});

function setup({ plan = { id: PLAN, fields: {} }, tasks = [task('one'), { id: 'other', fields: { Status: 'completed', ProjectId: ['recOther111111111'] } }] } = {}) {
    const blobs = memoryBlobs(), records = sharedRecords('garden', blobs);
    const handler = createPlanGardenHandler({
        recordsFor: () => records, load: async id => (id === PLAN ? plan : null), start: id => newGarden(id, async () => tasks), readRole: async actor => (actor?.name === 'Gus' ? 'guest' : 'editor'), now: () => NOW,
        authenticate: request => { const name = request.headers.get('x-user'); return name ? { id: `rec${name}`, name } : null; }
    });
    const ask = async (user, body) => {
        const response = await handler(new Request(body ? URL_ : `${URL_}?sessionId=${PLAN}`, { headers: user ? { 'x-user': user } : {}, ...(body && { method: 'POST', body: JSON.stringify({ sessionId: PLAN, ...body }) }) }));
        return { status: response.status, ...await response.json() };
    };
    return { ask, records, blobs };
}

test('the first garden has the turns of what is done already; people share one pot', async () => {
    const { ask } = setup();
    assert.equal((await ask('Ann')).garden.turns, 2);
    const both = await Promise.all(['Ann Lee', 'Bo', 'Cy'].map((name, plot) => ask(name, { id: `request-${plot}`, act: 'plant', plot, seed: 'daisy' })));
    assert.deepEqual(both.map(({ status }) => status).sort(), [200, 200, 409], 'two turns, three people');
    const { garden } = await ask('Ann');
    assert.deepEqual([garden.turns, garden.plants.length], [0, 2]);
    assert.ok(!JSON.stringify(garden).includes('Lee'), 'first names only');
    assert.equal(garden.tasks, undefined);
});

test('limits are the plan’s own; only its people can finish it', async () => {
    const limits = value => setup({ plan: { id: PLAN, fields: { 'Items with Variations': JSON.stringify({ eventDetails: { _celebration: value } }) } } });
    const { ask, records } = limits({ bonusLimit: 1, turnLimit: 1 });
    assert.equal((await ask(null, { id: 'request-1', act: 'bonus' })).status, 200);
    const over = await ask(null, { id: 'request-2', act: 'bonus' });
    assert.deepEqual([over.status, over.garden.turns, over.garden.today.won], [409, 3, 1]);
    assert.equal((await ask('Ann', { id: 'request-3', act: 'plant', plot: 0, seed: 'daisy' })).garden.today.used, 1);
    assert.match((await ask('Ann', { id: 'request-4', act: 'water', plot: 0 })).error, /used your turn/);
    assert.equal((await ask('Gus', { id: 'request-5', act: 'complete' })).status, 403);
    assert.equal((await ask(null, { id: 'request-5', act: 'complete' })).status, 401);
    assert.equal((await ask('Ann', { id: 'request-5', act: 'complete' })).garden.plants[0].growth, FULL);
    const finished = await records.read(PLAN);
    await ask('Ann', { id: 'request-6', act: 'complete' });
    assert.deepEqual(await records.read(PLAN), finished, 'once');
    const odd = limits({ bonusLimit: 'x', turnLimit: -2 });
    for (const id of ['request-1', 'request-2']) assert.equal((await odd.ask('Ann', { id, act: 'bonus' })).status, 200);
});

test('sent again it counts once; signed-out people can look and win, without names', async () => {
    const { ask } = setup();
    const plant = { id: 'request-1', act: 'plant', plot: 0, seed: 'daisy' };
    await ask('Ann', plant);
    assert.deepEqual([(await ask('Ann', plant)).status, (await ask('Ann')).garden.turns], [200, 1]);
    assert.equal((await ask(null, { id: 'request-2', act: 'water', plot: 0 })).status, 401);
    await ask(null, { id: 'request-3', act: 'bonus' });
    const seen = await ask(null, { id: 'request-3', act: 'bonus' });
    assert.deepEqual([seen.garden.turns, seen.mayTend], [2, false]);
    assert.ok(!JSON.stringify(seen).includes('Ann'));
});

test('a garden that is turned off or archived, and other plans, are refused', async () => {
    const act = { id: 'request-1', act: 'bonus' };
    const off = setup({ plan: { id: PLAN, fields: { 'Items with Variations': JSON.stringify({ eventDetails: { _celebration: { garden: false } } }) } } });
    assert.equal((await off.ask('Ann', act)).status, 403);
    assert.equal((await setup({ plan: { id: PLAN, fields: { Archived: true } } }).ask('Ann', act)).status, 403);
    assert.equal((await setup({ plan: null }).ask('Ann', act)).status, 404);
    assert.equal((await setup().ask('Ann', { id: 'request-1', act: 'steal' })).status, 400);
});

test('saving tasks adds and takes back turns, and can never fail the save', async () => {
    const { ask, records } = setup({ tasks: [] });
    const save = (was, is) => countSavedTasks(URL_, [{ previous: was && task('one', was), current: task('one', is) }], { id: 'recAnn', name: 'Ann Lee' }, { recordsFor: () => records });
    await save('pending', 'completed');
    assert.equal(await records.read(PLAN), null, 'counted when the garden is first opened');
    await ask('Ann');
    const turns = async () => (await records.read(PLAN)).turns;
    await save('pending', 'completed'); assert.equal(await turns(), 2);
    await save('completed', 'completed'); assert.equal(await turns(), 2);
    await save('completed', 'archived'); assert.equal(await turns(), 2, 'put away, not undone');
    await save('completed', 'in_progress'); assert.equal(await turns(), 0);
    await save(null, 'completed'); assert.equal(await turns(), 2);
    const { garden } = await ask('Bo');
    assert.deepEqual([garden.people, garden.log.at(-1).who], [[{ name: 'Ann', tasks: 1 }], 'Ann']);
    assert.deepEqual((await ask(null)).garden.people, []);
    await countSavedTasks(URL_, [{ previous: task('two', 'pending'), current: task('two') }], null, { recordsFor: () => ({ change: async () => { throw new Error('down'); } }) });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlanGardenHandler } from '../netlify/functions/plan-garden.mjs';
import { countSavedTasks, newGarden } from '../netlify/functions/utils/garden-store.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { BONUSES_A_DAY, FULL, THIRSTY_AFTER, WEED_EVERY, addBonus, careFor, countTasks, emptyGarden, isThirsty, plotCount, tend, weedCount } from '../utils/gardenRules.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

const PLAN = 'recPlan1111111111', URL_ = new URL('https://site.test/api/plan-garden');
const NOW = Date.parse('2027-01-02T12:00:00Z');
const task = (id, Status = 'completed') => ({ id, fields: { Status, ProjectId: [PLAN] } });

test('a plant grows with care, gets thirsty without losing anything, and one turn puts it right', () => {
    let garden = { ...emptyGarden(), turns: 50 };
    const act = (what, now = NOW) => { const result = tend(garden, what, 'Ann', now); if (result.garden) garden = result.garden; return result.error; };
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
    let garden = tend({ ...emptyGarden(), turns: 9 }, { act: 'plant', plot: 0, seed: 'poppy' }, 'Ann', NOW).garden;
    assert.match(tend(garden, { act: 'weed' }, 'Ann', NOW).error, /no weeds/);
    const later = NOW + WEED_EVERY * 20;
    assert.equal(weedCount(garden, later), 3);
    garden = tend(garden, { act: 'weed' }, 'Ann', later).garden;
    assert.deepEqual([weedCount(garden, later), garden.plants[0].growth], [2, 1]);
});

test('there is always an empty place until the garden is as large as it gets', () => {
    assert.deepEqual([0, 11, 12, 15, 16, 48].map(count => plotCount(Array(count))), [12, 12, 16, 16, 20, 48]);
});

test('a finished task is one turn, once; opening it again takes back only an unused one', () => {
    let garden = countTasks(emptyGarden(), { done: ['a', 'b'] }, NOW);
    assert.equal(garden.turns, 2);
    assert.equal(countTasks(garden, { done: ['a'] }), null);
    garden = countTasks(garden, { open: ['a'] });
    assert.equal(garden.turns, 1);
    garden = countTasks({ ...garden, turns: 0 }, { done: ['a'] });
    assert.equal(garden.turns, 1);
    const used = { ...garden, turns: 0 };
    assert.equal(countTasks(used, { open: ['a'] }), null);
    assert.equal(countTasks(used, { done: ['a'] }), null, 'its turn was used already');
});

test('a day has room for plenty of game bonuses, not endless ones', () => {
    let garden = emptyGarden();
    for (let i = 0; i < BONUSES_A_DAY; i++) garden = addBonus(garden, 'Ann', NOW);
    assert.equal(addBonus(garden, 'Ann', NOW), null);
    assert.equal(addBonus(garden, 'Ann', NOW + 86400000).turns, BONUSES_A_DAY + 1);
});

function setup({ plan = { id: PLAN, fields: {} }, tasks = [task('one'), task('two'), { id: 'other', fields: { Status: 'completed', ProjectId: ['recOther111111111'] } }] } = {}) {
    const blobs = memoryBlobs(), records = sharedRecords('garden', blobs);
    const handler = createPlanGardenHandler({
        recordsFor: () => records, load: async id => (id === PLAN ? plan : null), start: id => newGarden(id, async () => tasks),
        authenticate: request => { const name = request.headers.get('x-user'); return name ? { id: `rec${name}`, name } : null; }
    });
    const ask = async (user, body) => {
        const response = await handler(new Request(body ? URL_ : `${URL_}?sessionId=${PLAN}`, { headers: user ? { 'x-user': user } : {}, ...(body && { method: 'POST', body: JSON.stringify({ sessionId: PLAN, ...body }) }) }));
        return { status: response.status, ...await response.json() };
    };
    return { ask, records, blobs };
}

test('the first garden has a turn for what is done already; people share one pot', async () => {
    const { ask } = setup();
    assert.equal((await ask('Ann')).garden.turns, 2);
    const both = await Promise.all(['Ann Lee', 'Bo', 'Cy'].map((name, plot) => ask(name, { id: `request-${plot}`, act: 'plant', plot, seed: 'daisy' })));
    assert.deepEqual(both.map(({ status }) => status).sort(), [200, 200, 409], 'two turns, three people');
    const { garden } = await ask('Ann');
    assert.deepEqual([garden.turns, garden.plants.length], [0, 2]);
    assert.ok(!JSON.stringify(garden).includes('Lee'), 'first names only');
    assert.equal(garden.tasks, undefined);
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
    const save = (was, is) => countSavedTasks(URL_, [{ previous: was && task('one', was), current: task('one', is) }], { recordsFor: () => records });
    await save('pending', 'completed');
    assert.equal(await records.read(PLAN), null, 'counted when the garden is first opened');
    await ask('Ann');
    const turns = async () => (await records.read(PLAN)).turns;
    await save('pending', 'completed'); assert.equal(await turns(), 1);
    await save('completed', 'completed'); assert.equal(await turns(), 1);
    await save('completed', 'archived'); assert.equal(await turns(), 1, 'put away, not undone');
    await save('completed', 'in_progress'); assert.equal(await turns(), 0);
    await save(null, 'completed'); assert.equal(await turns(), 1);
    await countSavedTasks(URL_, [{ previous: task('two', 'pending'), current: task('two') }], { recordsFor: () => ({ change: async () => { throw new Error('down'); } }) });
});

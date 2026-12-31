import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlanGamesHandler } from '../netlify/functions/plan-games.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

const PLAN = 'recPlan1111111111';
function setup(access = 'live') {
    const blobs = { live: memoryBlobs(), practice: memoryBlobs() };
    const handler = createPlanGamesHandler({ recordsFor: practice => sharedRecords('games', practice ? blobs.practice : blobs.live), load: async id => (id === PLAN ? {} : null), access: () => access });
    const ask = async (body, query = `?sessionId=${PLAN}`) => {
        const response = await handler(new Request(`https://site.test/api/plan-games${body ? '' : query}`, body ? { method: 'POST', body: JSON.stringify(body) } : {}));
        return { status: response.status, ...await response.json() };
    };
    return { blobs, ask, add: (id, count, sessionId = PLAN) => ask({ sessionId, id, count }) };
}

test('games from several people at once all count, and a repeated one counts once', async () => {
    const { ask, add } = setup();
    assert.deepEqual(await ask(), { status: 200, done: 0 });
    await Promise.all([1, 2, 3, 4].map(n => add(`batch-000${n}`, n)));
    assert.equal((await ask()).done, 10);
    assert.deepEqual(await add('batch-0002', 2), { status: 200, done: 10 });
});

test('only real plans and sensible counts are accepted', async () => {
    const { ask, add, blobs } = setup();
    assert.equal((await add('batch-0001', 1, 'recPlan9999999999')).status, 404);
    for (const [id, count] of [['batch-0001', 0], ['batch-0001', 101], ['batch-0001', 1.5], ['batch-0001', '3'], ['x', 1], [null, 1]]) assert.equal((await add(id, count)).status, 400);
    assert.equal((await ask(null, '?sessionId=../x')).status, 400);
    assert.equal(blobs.live.entries.size, 0);
});

test('a preview keeps its own count', async () => {
    const { add, blobs } = setup('read-only');
    assert.equal((await add('batch-0001', 1)).done, 1);
    assert.equal(blobs.live.entries.size, 0);
    assert.equal(blobs.practice.entries.size, 1);
});

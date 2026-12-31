import test from 'node:test';
import assert from 'node:assert/strict';
import { createChallengeIdeasHandler } from '../netlify/functions/challenge-ideas.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { CHALLENGES, checkIdea, sameIdea } from '../utils/challenges.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

const STORE = 'rec00000000000001';
const person = id => ({ userId: `recUser${id}`, name: `Person ${id}`, email: `${id}@example.com` });

function setup({ access = () => 'live' } = {}) {
    const blobs = { live: memoryBlobs(), practice: memoryBlobs() };
    const clock = { now: Date.parse('2027-01-01T12:00:00Z') };
    const missing = () => { throw Object.assign(new Error('Store not found.'), { status: 404 }); };
    const handler = createChallengeIdeasHandler({
        recordsFor: practice => sharedRecords('ideas', practice ? blobs.practice : blobs.live),
        authenticate: request => (request.headers.get('x-user') ? person(request.headers.get('x-user')) : null),
        loadStore: async id => (id === STORE ? {} : missing()),
        loadAsPublisher: async (id, user) => { if (user.userId !== 'recUserboss') throw Object.assign(new Error('No'), { status: 403 }); },
        access, now: () => clock.now
    });
    const ask = async (user, query, body) => {
        const response = await handler(new Request(`https://site.test/api/challenge-ideas${query}`, { method: body ? 'POST' : 'GET', headers: user ? { 'x-user': user } : {}, body: body && JSON.stringify(body) }));
        return { status: response.status, headers: response.headers, ...await response.json() };
    };
    return { blobs, clock, ask, suggest: (user, text, storeId = STORE) => ask(user, '', { storeId, action: 'suggest', text }), list: () => ask(null, `?storeId=${STORE}`) };
}

test('a suggestion is live for everyone right away, without who wrote it', async () => {
    const { suggest, list, ask } = setup();
    assert.deepEqual((await list()).ideas, []);
    const { status, idea } = await suggest('a', '  Juggle two\n oranges ');
    assert.equal(status, 201);
    assert.deepEqual((await list()).ideas, [{ id: idea.id, text: 'Juggle two oranges' }]);
    const managed = await ask('boss', `?storeId=${STORE}&manage=1`);
    assert.equal(managed.ideas[0].byName, 'Person a');
    assert.match(managed.headers.get('cache-control'), /no-store/);
});

test('it takes signing in, a real store and a new idea', async () => {
    const { suggest, ask } = setup();
    assert.equal((await suggest(null, 'Juggle two oranges')).status, 401);
    assert.equal((await suggest('a', 'Juggle two oranges', 'rec99999999999999')).status, 404);
    assert.equal((await suggest('a', 'Juggle two oranges', 'nope')).status, 400);
    assert.equal((await suggest('a', 'See www.example.com')).status, 400);
    await suggest('a', 'Juggle two oranges');
    assert.equal((await suggest('b', 'juggle TWO oranges!')).status, 409);
    assert.equal((await ask('a', '', { storeId: STORE, action: 'other' })).status, 400);
});

test('five a day each, and none lost when they arrive together', async () => {
    const { suggest, list, clock } = setup();
    const results = await Promise.all(['one', 'two', 'three', 'four', 'five', 'six'].map(n => suggest('a', `Challenge number ${n}`)));
    assert.deepEqual(results.map(r => r.status).sort(), [201, 201, 201, 201, 201, 429]);
    assert.equal((await list()).ideas.length, 5);
    assert.equal((await suggest('b', 'Another person’s idea')).status, 201);
    clock.now += 25 * 3600000;
    assert.equal((await suggest('a', 'The next day’s idea')).status, 201);
});

test('only publishers see the list with names, and remove', async () => {
    const { suggest, list, ask } = setup();
    const { idea } = await suggest('a', 'Juggle two oranges');
    assert.equal((await ask(null, `?storeId=${STORE}&manage=1`)).status, 401);
    assert.equal((await ask('a', `?storeId=${STORE}&manage=1`)).status, 403);
    assert.equal((await ask('a', '', { storeId: STORE, action: 'remove', id: idea.id })).status, 403);
    assert.equal((await list()).ideas.length, 1);
    assert.deepEqual((await ask('boss', '', { storeId: STORE, action: 'remove', id: idea.id })).ideas, []);
    assert.deepEqual((await list()).ideas, []);
});

test('previews keep practice ideas', async () => {
    const { suggest, blobs } = setup({ access: () => 'read-only' });
    await suggest('a', 'Juggle two oranges');
    assert.equal(blobs.live.entries.size, 0);
    assert.equal(blobs.practice.entries.size, 1);
});

test('ideas are tidied, and the built-in ones pass the same rules', () => {
    assert.ok(checkIdea('').error && checkIdea('x'.repeat(141)).error && checkIdea('write to a@b.com now').error);
    assert.equal(checkIdea('Smile at someone.Then wave').text, 'Smile at someone.Then wave');
    assert.ok(sameIdea('Hop, hop!', 'hop hop') && !sameIdea('Hop once', 'Hop twice'));
    for (const [title, what] of CHALLENGES) assert.ok(checkIdea(title).text && checkIdea(what).text);
});

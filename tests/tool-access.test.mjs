// Who can use the AI, publisher and live video tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = 'test-secret';
const require = createRequire(import.meta.url);
const [ai, image, profile, items, tagger, agora, scope] = await Promise.all([
    import('../netlify/functions/ai-tools.mjs'), import('../netlify/functions/generate-ai-image.mjs'),
    import('../netlify/functions/profile-item.mjs'), import('../netlify/functions/airtable.mjs'),
    import('../netlify/functions/process-image-ai.mjs'), import('../netlify/functions/agora-token.js'),
    import('../netlify/functions/utils/publisher-scope.mjs')
]);

const PLAN = 'recPlan0000000001', HOST = 'recHost0000000001', GUEST = 'recGuest000000001', PUB = 'recPub00000000001';
const token = (userId, secret = process.env.JWT_SECRET) => jwt.sign({ userId, email: `${userId}@example.test` }, secret);
const call = (path, { method = 'POST', user, bearer, body, ai = true } = {}) => new Request(`https://site.test${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(ai && { 'X-AI-Permission': 'yes' }), ...(user || bearer ? { Authorization: `Bearer ${bearer || token(user)}` } : {}) },
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body || {}) } : {})
});
const quiet = fn => async t => { for (const name of ['log', 'warn', 'error']) t.mock.method(console, name, () => {}); await fn(t); };

test('anyone can use the AI text tools, within one shared limit', quiet(async () => {
    const seen = [];
    const handler = ai.createAiToolsHandler({ tools: new Map([['refine-item', { handler: async event => { seen.push(JSON.parse(event.body)); return { statusCode: 200, body: '{"success":true}' }; } }]]) });
    assert.deepEqual(await (await handler(call('/api/ai/refine-item', { body: { title: 'A' } }))).json(), { success: true });
    assert.deepEqual(seen, [{ title: 'A' }]);
    assert.equal((await handler(call('/api/ai/other'))).status, 404);
    assert.equal((await handler(call('/api/ai/refine-item', { method: 'GET' }))).status, 405);
    assert.equal((await handler(call('/api/ai/refine-item', { body: 'x'.repeat(70000) }))).status, 413);
    const without = await handler(call('/api/ai/refine-item', { ai: false, body: { title: 'B' } }));
    assert.equal(without.status, 428);
    assert.equal((await without.json()).aiOff, true);
    assert.equal(seen.length, 1, 'nothing reaches a tool without a yes to AI help');
    assert.deepEqual(ai.config.rateLimit.aggregateBy, ['ip', 'domain']);
}));

test('every AI tool the pages call exists', quiet(async () => {
    const called = ['api.js', 'events.js', 'crm.js', 'partner.html', 'components/refinementHandler.js', 'components/presentation/planFocus.js', 'components/presentation/mergeSystem.js', 'components/presentation/searchModal.js']
        .flatMap(file => [...fs.readFileSync(file, 'utf8').matchAll(/\/api\/ai\/([a-z-]+)/g)].map(match => match[1]));
    assert.equal(new Set(called).size, 8);
    // Without details each tool answers that they are missing, before any AI is asked.
    for (const tool of new Set(called)) assert.equal((await ai.default(call(`/api/ai/${tool}`))).status, 400, tool);
}));

test('limits stay within what a project can have, and keep the format they are read in', () => {
    const limited = fs.readdirSync('netlify/functions').filter(name => /\.(js|mjs|ts|cts)$/.test(name) && /rateLimit:/.test(fs.readFileSync(`netlify/functions/${name}`, 'utf8')));
    assert.ok(limited.length <= 5, limited.join(', '));
    for (const name of limited) {
        const [, size] = /windowSize: (\d+)/.exec(fs.readFileSync(`netlify/functions/${name}`, 'utf8'));
        assert.ok(Number(size) <= 180, name);
    }
});

test('making an AI image needs an account', quiet(async () => {
    for (const options of [{}, { bearer: 'nonsense' }, { bearer: token(HOST, 'another-secret') }]) {
        const response = await image.default(call('/api/generate-ai-image', { ...options, body: { name: 'Boat' } }));
        assert.equal(response.status, 401);
        assert.equal((await response.json()).signInRequired, true);
    }
    // Signed in, it gets as far as needing a name.
    assert.equal((await image.default(call('/api/generate-ai-image', { user: HOST }))).status, 400);
}));

test('the catalog tools are for publishers, on their own stores’ items', quiet(async () => {
    const stores = async () => [{ id: 'recStoreA', fields: { PublishPermission: [PUB] } }, { id: 'recStoreB', fields: {} }];
    const authorize = isWtf => request => scope.requirePublisher(request, { isWtf: async () => isWtf, stores });
    const answer = async (event, { canChange } = {}) => ({ statusCode: 200, body: JSON.stringify(canChange ? [['recStoreA'], ['recStoreB'], undefined].map(Stores => canChange({ fields: { Stores } })) : 'done') });
    for (const create of [profile.createProfileItemHandler, items.createProfilingItemsHandler, tagger.createProcessImageHandler]) {
        const handler = create({ authorize: authorize(false), handler: answer });
        assert.equal((await handler(call('/x'))).status, 401, 'stranger');
        assert.equal((await handler(call('/x', { user: GUEST }))).status, 403, 'signed in, not a publisher');
        assert.equal((await handler(call('/x', { user: PUB }))).status, 200, 'publisher');
    }
    const asked = async isWtf => (await profile.createProfileItemHandler({ authorize: authorize(isWtf), handler: answer })(call('/x', { user: PUB }))).json();
    assert.deepEqual(await asked(false), [true, false, true]);
    assert.deepEqual(await asked(true), [true, true, true]);
}));

test('the profiler does not touch another store’s item', quiet(async t => {
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, init = {}) => { calls.push(init.method || 'GET'); return Response.json({ id: 'rec', fields: { Name: 'Kayaks', Stores: ['recStoreB'] } }); });
    const { handler } = require('../netlify/functions/utils/profile-item-handler.js');
    const reply = await handler({ httpMethod: 'POST', body: JSON.stringify({ recordId: 'recItem0000000001' }) }, { canChange: () => false });
    assert.equal(reply.statusCode, 403);
    assert.deepEqual(calls, ['GET']);
}));

test('anyone can watch a live plan; only its collaborators can go live', quiet(async () => {
    const roles = { [HOST]: 'editor', [GUEST]: 'guest' };
    const handler = agora.createAgoraTokenHandler({ appId: 'app', certificate: 'cert', load: async id => (id === PLAN ? { id } : null),
        readRole: async actor => roles[actor.id] || 'guest', build: (app, cert, channel, uid, role) => `token-${role}` });
    const ask = async (role, user, channelName = PLAN, extra = {}) => (await handler(call('/api/agora-token', { user, body: { channelName, role, ...extra } }))).status;
    assert.equal(await ask('audience'), 200);
    assert.equal(await ask('host'), 403);
    assert.equal(await ask('host', undefined, PLAN, { userId: HOST }), 403, 'naming a host is not signing in as one');
    assert.equal(await ask('host', GUEST), 403);
    assert.equal(await ask('host', HOST, 'recGone0000000001'), 403);
    assert.equal(await ask('host', HOST), 200);
}));

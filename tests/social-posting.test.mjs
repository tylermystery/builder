import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarketingPostsHandler } from '../netlify/functions/marketing-posts.mjs';
import { bufferAccounts, bufferCancel, bufferSend, bufferStatus } from '../netlify/functions/utils/buffer-posting.mjs';
import { createConnections } from '../netlify/functions/utils/social-connections.mjs';
import { isOut, weekStatus } from '../utils/marketingPosts.mjs';

const STORE = 'reclj1bpe0wjlZsFz', USER = 'recUser1111111111', KEY = 'buffer-key-for-tests-only';
const channel = (service, type, extra = {}) => ({ id: `${service}-${type}`, name: service, displayName: `Our ${service}`, service, type, externalLink: null, isDisconnected: false, isLocked: false, isQueuePaused: false, ...extra });
const photo = 'https://res.cloudinary.com/demo/image/upload/v1/shop/a.jpg';

/** A pretend Buffer. `world` says how it answers; every request is kept. */
function buffer(world = {}) {
    Object.assign(world, { channels: [channel('linkedin', 'profile'), channel('linkedin', 'page'), channel('instagram', 'business'), channel('facebook', 'page'), channel('mastodon', 'account')], posts: {}, calls: [], uploads: [], ...world });
    const fetcher = async (url, options = {}) => {
        const json = (data, status = 200) => Response.json(data, { status });
        if (url.startsWith('https://res.cloudinary.com/')) return new Response('photo-bytes');
        if (options.headers.Authorization !== `Bearer ${KEY}`) return json({ errors: [{ extensions: { code: 'UNAUTHENTICATED' } }] });
        if (url === 'https://uploads.buffer.com/uploads') {
            if (world.noMedia) return json({}, 403);
            if (!options.body) return json({}, 400);
            world.uploads.push(options);
            return json({ id: `asset-${world.uploads.length}`, status: 'ready' }, 201);
        }
        const { query, variables } = JSON.parse(options.body);
        world.calls.push({ query, variables });
        if (query.includes('account {')) return json({ data: { account: { organizations: [{ id: 'org' }] } } });
        if (query.includes('channels(')) return json({ data: { channels: world.channels } });
        if (query.includes('createPost(')) {
            if (world.create) return world.create(json);
            const { input } = variables;
            const post = { id: `b${Object.keys(world.posts).length + 1}`, status: input.saveToDraft ? 'draft' : input.dueAt ? 'scheduled' : 'sending', dueAt: input.dueAt || null, sentAt: null, externalLink: null, error: null };
            world.posts[post.id] = post;
            return json({ data: { createPost: { __typename: 'PostActionSuccess', post } } });
        }
        const post = world.posts[variables.input.id];
        if (!post) return json({ errors: [{ extensions: { code: 'NOT_FOUND' } }] });
        if (query.includes('deletePost(')) { delete world.posts[post.id]; return json({ data: { deletePost: { __typename: 'DeletePostSuccess' } } }); }
        return json({ data: { post } });
    };
    return { fetcher, world };
}
const creates = world => world.calls.filter(({ query }) => query.includes('createPost(')).map(({ variables }) => variables.input);

function setup({ access = 'live', ...answers } = {}) {
    const { fetcher, world } = buffer(answers);
    Object.assign(world, { user: { userId: USER }, now: '2026-12-30T12:00:00Z', quotes: [{ text: 'So fun.', credit: 'Company client' }] });
    const kept = new Map(), blobs = new Map();
    const memory = map => () => ({
        get: async key => structuredClone(map.get(key)?.data ?? null),
        getWithMetadata: async key => structuredClone(map.get(key) ?? null),
        setJSON: async (key, data, { onlyIfMatch, onlyIfNew } = {}) => {
            const found = map.get(key);
            if ((onlyIfNew && found) || (onlyIfMatch && found?.etag !== onlyIfMatch)) return { modified: false };
            map.set(key, { data: structuredClone(data), etag: String(Math.random()) });
            return { modified: true };
        },
        delete: async key => { map.delete(key); },
    });
    const via = call => (...args) => call(...args, fetcher);
    const connections = createConnections({
        store: memory(kept), encrypt: value => ({ sealed: [...value].reverse().join('') }), decrypt: ({ sealed }) => { if (world.lost) throw new Error('bad'); return [...sealed].reverse().join(''); },
        providers: { buffer: { accounts: via(bufferAccounts), send: via(bufferSend), status: via(bufferStatus), cancel: via(bufferCancel) } },
    });
    const post = { id: 'p1', itemId: 'recItem1111111111', itemName: 'Fort Battle', status: 'approved', photos: [photo, photo.replace('/a.', '/b.')], quote: { text: 'So fun.', credit: 'Company client' }, note: '', facts: '', link: 'https://x.test/a', campaign: 'fort-2026-12-30', texts: { linkedin: 'L', instagram: 'I', facebook: 'F' }, posted: {}, version: 1, updatedAt: '2026-12-30T00:00:00Z' };
    blobs.set(STORE, { data: { posts: [post] }, etag: '1' });
    const handler = createMarketingPostsHandler({
        store: memory(blobs), connections, authenticate: () => world.user, access: () => access, now: () => new Date(world.now),
        loadStore: async id => { if (id !== STORE || world.stranger) throw Object.assign(new Error('Only publishers'), { status: 403 }); return { fields: {} }; },
        loadItems: async () => [], extras: async () => ({ versions: new Map(), quotes: new Map() }), quotesFor: async () => world.quotes,
    });
    const answered = [];
    const call = async body => {
        const response = await handler(new Request(`https://whatthefun.wtf/api/marketing-posts${body ? '' : `?storeId=${STORE}`}`, body && { method: 'POST', body: JSON.stringify({ storeId: STORE, ...body }) }));
        const text = await response.text();
        answered.push(text);
        return { status: response.status, ...JSON.parse(text) };
    };
    const now = () => blobs.get(STORE).data.posts[0];
    const act = (action, extra) => call({ action, postId: 'p1', version: now()?.version, ...extra });
    return { call, act, world, kept, answered, now, link: () => call({ action: 'link', key: KEY }) };
}

test('linking picks the business accounts and never shows the key', async () => {
    const { call, link, kept, answered, world } = setup();
    assert.equal((await call()).social, null);
    assert.equal((await link()).status, 200);
    const { social } = await call();
    assert.deepEqual(social.chosen, { linkedin: 'linkedin-page', instagram: 'instagram-business', facebook: 'facebook-page' });
    assert.equal(social.accounts.length, 4, 'other networks are left out');
    assert.ok(!answered.join().includes(KEY) && !answered.join().includes('sealed'));
    assert.ok(!JSON.stringify([...kept]).includes(KEY), 'saved encrypted');
    await call({ action: 'account', platform: 'linkedin', accountId: 'linkedin-profile' });
    assert.equal((await call({ action: 'account', platform: 'facebook', accountId: 'linkedin-page' })).status, 400);
    world.channels[2].isDisconnected = true;
    await call({ action: 'recheck' });
    const after = (await call()).social;
    assert.equal(after.chosen.linkedin, 'linkedin-profile', 'the choice is kept');
    assert.match(after.accounts.find(({ platform }) => platform === 'instagram').problem, /Reconnect it/);
    await call({ action: 'unlink' });
    assert.equal((await call()).social, null);
});

test('keys that can’t work are refused with a reason', async () => {
    assert.match((await setup().call({ action: 'link', key: 'wrong-key-for-tests-only' })).error, /didn’t accept the key/);
    assert.match((await setup({ noMedia: true }).link()).error, /can’t upload photos/);
    assert.match((await setup({ channels: [] }).link()).error, /no LinkedIn, Instagram or Facebook/);
    assert.equal((await setup().call({ action: 'link', key: 'short' })).status, 400);
    const { link, act, world } = setup();
    await link();
    world.lost = true;
    assert.match((await act('send', { platform: 'linkedin' })).error, /link them again/);
});

test('only the store’s publishers can link accounts or post', async () => {
    const { link, act, world } = setup();
    await link();
    world.stranger = true;
    assert.deepEqual([(await link()).status, (await act('send', { platform: 'linkedin' })).status, (await act('unlink')).status], [403, 403, 403]);
    world.user = null;
    assert.equal((await act('send', { platform: 'linkedin' })).status, 401);
    assert.equal(creates(world).length, 0);
});

test('posting now sends the words and photos in order, then shows the live post', async () => {
    const { link, act, call, world } = setup();
    await link();
    for (const platform of ['linkedin', 'instagram', 'facebook']) assert.equal((await act('send', { platform })).post.sends[platform].state, 'sending');
    const [linkedin, instagram, facebook] = creates(world);
    assert.equal(linkedin.channelId, 'linkedin-page');
    assert.deepEqual([linkedin.text, linkedin.mode, linkedin.schedulingType, linkedin.saveToDraft, linkedin.metadata], ['L', 'shareNow', 'automatic', undefined, undefined]);
    assert.equal(linkedin.assets.length, 2);
    assert.deepEqual([instagram.metadata, facebook.metadata], [{ instagram: { type: 'post', shouldShareToFeed: true } }, { facebook: { type: 'post' } }]);
    assert.equal(world.uploads[0].headers['Upload-Length'], '11');
    assert.equal((await act('send', { platform: 'linkedin' })).status, 409, 'not twice');
    assert.equal((await act('shared', { platform: 'linkedin' })).status, 409);
    assert.equal((await act('reopen')).status, 409);
    assert.equal((await act('remove')).status, 409);
    Object.assign(world.posts.b1, { status: 'sent', sentAt: '2026-12-30T12:01:00Z', externalLink: 'https://linkedin.test/1' });
    Object.assign(world.posts.b2, { status: 'error', error: { message: 'Photo refused' } });
    await call({ action: 'refresh' });
    const { posts: [post] } = await call();
    assert.deepEqual([post.posted, post.sends.linkedin.link], [{ linkedin: '2026-12-30T12:01:00Z' }, 'https://linkedin.test/1']);
    assert.deepEqual([post.sends.instagram.state, post.sends.instagram.error, post.sends.facebook.state], ['failed', 'Photo refused', 'sending']);
    assert.equal((await act('send', { platform: 'instagram' })).post.sends.instagram.state, 'sending', 'a failed one can be tried again');
});

test('two clicks at once post once', async () => {
    const { link, act, world } = setup();
    await link();
    const results = await Promise.all([act('send', { platform: 'linkedin' }), act('send', { platform: 'linkedin' })]);
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
    assert.equal(creates(world).length, 1);
});

test('a post can be scheduled, cancelled, and deleted in Buffer', async () => {
    const { link, act, call, world } = setup();
    await link();
    for (const dueAt of ['2026-12-30T12:01:00Z', '2025-01-01T00:00:00Z', 'soon', '2028-01-01T00:00:00Z', 5]) assert.equal((await act('send', { platform: 'linkedin', dueAt })).status, 400);
    const dueAt = '2027-01-04T17:00:00.000Z';
    let { post } = await act('send', { platform: 'linkedin', dueAt });
    assert.deepEqual([creates(world)[0].mode, creates(world)[0].dueAt, post.sends.linkedin.state], ['customScheduled', dueAt, 'scheduled']);
    assert.match(weekStatus([post]), /^Your next post goes out Monday, Jan 4/);
    ({ post } = await act('cancel', { platform: 'linkedin' }));
    assert.deepEqual([post.sends, world.posts], [{}, {}]);
    await act('send', { platform: 'linkedin', dueAt });
    Object.values(world.posts)[0].status = 'sent';
    assert.match((await act('cancel', { platform: 'linkedin' })).error, /Too late/);
    await act('send', { platform: 'facebook', dueAt });
    delete world.posts.b2;
    await call({ action: 'refresh' });
    assert.match((await call()).posts[0].sends.facebook.error, /deleted in Buffer/);
});

test('when Buffer doesn’t say, a person looks before it’s tried again', async () => {
    const { link, act, world } = setup();
    await link();
    world.create = () => { throw new TypeError('connection lost'); };
    const { post } = await act('send', { platform: 'linkedin' });
    assert.equal(post.sends.linkedin.state, 'unknown');
    assert.ok(isOut(post, 'linkedin'));
    assert.equal((await act('send', { platform: 'linkedin' })).status, 409);
    assert.deepEqual((await act('resolve', { platform: 'linkedin', wentOut: false })).post.sends, {});
    await act('send', { platform: 'linkedin' });
    assert.ok((await act('resolve', { platform: 'linkedin', wentOut: true })).post.posted.linkedin);
    // Buffer clearly said no: nothing was posted, so it can simply be tried again.
    world.create = json => json({ data: { createPost: { __typename: 'LimitReachedError', message: 'Too many scheduled posts.' } } });
    const refused = (await act('send', { platform: 'facebook' })).post;
    assert.deepEqual([refused.sends.facebook.state, isOut(refused, 'facebook')], ['failed', false]);
    assert.match(refused.sends.facebook.error, /Too many scheduled posts/);
});

test('an unapproved post, a withdrawn quote or a broken account stops it', async () => {
    const { link, act, call, world, now } = setup();
    assert.match((await act('send', { platform: 'linkedin' })).error, /Link your accounts/);
    world.channels[2].isLocked = true;
    await link();
    assert.match((await act('send', { platform: 'instagram' })).error, /locked/);
    world.quotes = [];
    assert.match((await act('send', { platform: 'linkedin' })).error, /quote was changed/);
    world.quotes = [{ text: 'So fun.', credit: 'Company client' }];
    assert.equal((await call({ action: 'reopen', postId: 'p1', version: 1 })).status, 200);
    assert.equal(now().status, 'draft');
    assert.match((await act('send', { platform: 'linkedin' })).error, /Approve the post first/);
    assert.equal(creates(world).length, 0);
});

test('previews only save drafts in Buffer', async () => {
    const { link, act, world } = setup({ access: 'read-only' });
    await link();
    // Practice posts live apart, but this fixture shares one record.
    const { post } = await act('send', { platform: 'facebook' });
    assert.equal(post.sends.facebook.state, 'draft');
    await act('send', { platform: 'linkedin', dueAt: '2027-01-04T17:00:00Z' });
    assert.ok(creates(world).every(input => input.saveToDraft === true && input.mode !== 'shareNow'));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPost, composePost, photoFor, rankItems, trackedLink, weekStatus } from '../utils/marketingPosts.mjs';
import { createMarketingPostsHandler, itemFacts } from '../netlify/functions/marketing-posts.mjs';
import { draftPrompt, writePosts } from '../netlify/functions/utils/marketing-post-writer.mjs';

const STORE = 'reclj1bpe0wjlZsFz', OTHER = 'recOther111111111', ITEM = 'recItem1111111111', USER = 'recUser1111111111';
const lib = name => `https://res.cloudinary.com/demo/image/upload/v1/shop/${name}.jpg`;
const quote = { text: 'They raved about it - even if they were sweaty.', credit: 'Company client', general: false };
const facts = 'Name: Fort Battle\nDescription: Build a fort, then defend it.\nGroup size: 8 to 200 people\nLength: 1.5 hours';
const good = `Build a fort. It takes 1.5 hours for 8 to 200 people.\n\n“${quote.text}”\n— Company client\n\nSee how it works: https://x.test/item/a?utm_campaign=fort-2026-12-29`;
const check = (text, extra = {}) => checkPost(text, { platformId: 'linkedin', quote, facts, ...extra });

test('a post that sticks to the facts and the client’s words passes', () => {
    assert.deepEqual(check(good), []);
    assert.deepEqual(check('We build “fort” walls.', { quote: null }), [], 'a word in quotation marks isn’t a quote');
});

test('invented or changed quotes stop a post', () => {
    assert.ok(check(good.replace('raved about it', 'absolutely loved it')).some(entry => entry.stop));
    assert.ok(check(`${good}\n"Best day of the year for us!"`).some(entry => entry.stop));
    assert.deepEqual(check('No quote here.').map(entry => entry.stop), [false], 'leaving it out is only pointed out');
    assert.ok(check('Thanks from [our company]').some(entry => entry.stop));
    assert.ok(checkPost('x'.repeat(2201), { platformId: 'instagram' })[0].stop);
    assert.ok(checkPost('  ', { platformId: 'instagram' })[0].stop);
});

test('numbers, dates and claims that aren’t on the page are pointed out', () => {
    for (const text of ['From $45 each.', 'We’ve hosted 500 events.', 'Last week we built forts.', 'The best game around.', 'Teams love it.']) {
        const found = check(text, { quote: null });
        assert.equal(found.length, 1, text);
        assert.equal(found[0].stop, false);
    }
});

test('the client’s words, link and hashtags are put in exactly', () => {
    const text = composePost({ text: 'Hi there.\n"{{QUOTE}}"\nMore.', hashtags: ['#Team Building', 'Fun', 'Fun'] }, { platformId: 'linkedin', quote: { text: 'Cost $& nothing', credit: 'Past client' }, link: 'https://x.test/a' });
    assert.equal(text, 'Hi there.\n\n“Cost $& nothing”\n— Past client\n\nMore.\n\nSee how it works: https://x.test/a\n\n#TeamBuilding #Fun');
    assert.match(composePost({ text: 'Hi.' }, { platformId: 'instagram', quote, link: 'https://x.test' }), /^Hi\.\n\n“They raved.*\n— Company client\n\nSee how it works at the link in our bio\.$/);
    assert.equal(composePost({ text: 'A {{QUOTE}} b' }, { platformId: 'instagram', quote: null }), 'A  b\n\nSee how it works at the link in our bio.');
});

test('links say where a visitor came from, and photos fit each network', () => {
    assert.equal(trackedLink('https://x.test/item/a?shopId=recA', 'fort-2026-12-29', 'instagram'), 'https://x.test/item/a?shopId=recA&utm_source=instagram&utm_medium=social&utm_campaign=fort-2026-12-29');
    assert.equal(photoFor('https://res.cloudinary.com/demo/image/upload/c_fill,w_600/v1/a.heic', 'instagram', { name: 'fort 1' }), 'https://res.cloudinary.com/demo/image/upload/c_fill,g_auto,w_1080,h_1350,f_jpg,q_auto:good/fl_attachment:fort-1/v1/a.heic');
});

test('the activity that waited longest is suggested first', () => {
    const items = ['a', 'b', 'c', 'd'].map(id => ({ id, name: id, quotes: id === 'd' ? 1 : 0, isActivity: id !== 'c' }));
    const posts = [{ itemId: 'a', posted: { linkedin: '2026-12-20T00:00:00Z' } }, { itemId: 'b', status: 'approved', posted: {} }];
    assert.deepEqual(rankItems(items, posts).map(item => item.id), ['d', 'b', 'c', 'a']);
    const now = Date.parse('2026-12-29T00:00:00Z');
    assert.match(weekStatus([posts[0]], now), /9 days ago\. Time for a new one/);
    assert.match(weekStatus(posts, now), /One approved post is waiting/);
    assert.match(weekStatus([{ posted: { facebook: '2026-12-27T00:00:00Z' } }], now), /due in 5 days/);
});

test('the writer gets public facts only, and is asked again when it makes something up', async () => {
    const prompts = [];
    const answer = text => Object.fromEntries(['linkedin', 'instagram', 'facebook'].map(id => [id, { text, hashtags: ['Fun'] }]));
    const details = { storeName: 'Shop', audience: 'planners', itemName: 'Fort Battle', facts, note: '', quote, link: 'https://x.test/item/a', campaign: 'fort' };
    const texts = await writePosts(details, async prompt => { prompts.push(prompt); return answer(prompts.length === 1 ? 'We have run 900 of these. {{QUOTE}}' : 'Build a fort. {{QUOTE}}'); });
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /900 isn’t on the activity’s page/);
    assert.ok(texts.linkedin.startsWith(`Build a fort.\n\n“${quote.text}”`));
    assert.match(texts.facebook, /utm_source=facebook/);
    await assert.rejects(writePosts(details, async () => null), { status: 503 });
    assert.doesNotMatch(draftPrompt(details), /Company client/);
});

test('facts read as sentences', () => {
    assert.equal(itemFacts({ Name: 'Fort', Description: '**Build** it', Capacity: '8-200', Duration: '1.5' }), 'Name: Fort\nDescription: Build it\nGroup size: 8 to 200 people\nLength: 1.5 hours');
    assert.equal(itemFacts({ Name: 'Fort', Description: 'x', Capacity: '2+' }), 'Name: Fort\nDescription: x\nGroup size: 2 or more people');
});

function setup({ user = { userId: USER }, access = 'live' } = {}) {
    const saved = {}, opened = [];
    let etag = 0;
    const world = { quotes: [quote], hidden: [], user, wrote: [] };
    const store = practice => {
        const name = practice ? 'practice' : 'live';
        opened.push(name);
        return {
            get: async key => saved[name]?.[key]?.data ?? null,
            getWithMetadata: async key => saved[name]?.[key] ?? null,
            setJSON: async (key, data, { onlyIfMatch }) => {
                if ((saved[name]?.[key]?.etag) !== onlyIfMatch) return { modified: false };
                (saved[name] ||= {})[key] = { data: structuredClone(data), etag: `e${++etag}` };
                return { modified: true };
            },
        };
    };
    const handler = createMarketingPostsHandler({
        store, connections: { view: async () => null }, authenticate: () => world.user, access: () => access,
        loadStore: async id => { if (id !== STORE) throw Object.assign(new Error('Only publishers'), { status: 403 }); return { fields: { Name: 'Shop' } }; },
        loadItems: async () => [
            { id: ITEM, fields: { Name: 'Fort Battle', Description: 'Build a fort.', Capacity: '2+', Duration: '1.5', Stores: [STORE], Categories: 'Activities', 'Media Tags': 'fort' } },
            { id: 'recElse1111111111', fields: { Name: 'Elsewhere', Stores: [OTHER] } },
            { id: 'recGroup111111111', fields: { Name: 'Group', 'Item Type': 'Grouping', Stores: [STORE] } }],
        extras: async () => ({ versions: new Map([[ITEM, { data: { details: { Capacity: '8-200' } } }]]), quotes: new Map([[ITEM, 1]]) }),
        quotesFor: async () => world.quotes,
        photosFor: async () => [lib('a'), lib('b'), lib('c'), 'https://files.test/expires.jpg'],
        choices: async () => ({ [ITEM]: { order: ['shop/b', 'shop/a', 'shop/c'], hidden: ['shop/c', ...world.hidden] } }),
        write: async details => { world.wrote.push(details); return { linkedin: good, instagram: good, facebook: good }; },
        now: () => new Date('2026-12-29T12:00:00Z'),
    });
    const call = async (body, query = '') => {
        const response = await handler(new Request(`https://whatthefun.wtf/api/marketing-posts${query}`, body && { method: 'POST', body: JSON.stringify({ storeId: STORE, ...body }) }));
        return { status: response.status, ...await response.json() };
    };
    return { call, world, saved, opened };
}
const draft = { action: 'draft', itemId: ITEM, photos: [lib('b')], quote: quote.text, note: '' };

test('a store’s publishers see its activities, public photos and quotes', async () => {
    const { call, world } = setup();
    const { items, practice } = await call(null, `?storeId=${STORE}`);
    assert.deepEqual([items, practice], [[{ id: ITEM, name: 'Fort Battle', quotes: 1, lastPosted: null }], false]);
    assert.deepEqual((await call(null, `?storeId=${STORE}&itemId=${ITEM}`)).photos, [lib('b'), lib('a')], 'arranged order, without hidden or expiring photos');
    assert.equal((await call(null, `?storeId=${OTHER}`)).status, 403);
    assert.equal((await call(null, `?storeId=${STORE}&itemId=recElse1111111111`)).status, 404);
    world.user = null;
    assert.equal((await call(null, `?storeId=${STORE}`)).status, 401);
    assert.equal((await call(draft)).status, 401);
});

test('a post goes from draft to approved to shared', async () => {
    const { call, world } = setup();
    let { post, status } = await call(draft);
    assert.equal(status, 200);
    assert.match(world.wrote[0].facts, /8 to 200 people/, 'uses the published edits');
    assert.equal(world.wrote[0].link, `https://www.tylersmysterytours.com/item/fort-battle-${ITEM}`);
    assert.equal(post.campaign, 'fort-battle-2026-12-29');
    const target = () => ({ postId: post.id, version: post.version });
    assert.equal((await call({ action: 'shared', ...target(), platform: 'linkedin' })).status, 409, 'not before approval');
    ({ post } = await call({ action: 'save', ...target(), texts: { ...post.texts, facebook: 'Build a fort.' } }));
    assert.equal(post.texts.facebook, 'Build a fort.');
    assert.equal((await call({ action: 'save', postId: post.id, version: 1, texts: post.texts })).status, 409, 'someone else changed it');
    assert.equal((await call({ action: 'approve', ...target(), texts: post.texts })).status, 400, 'photos not confirmed');
    const invented = await call({ action: 'approve', ...target(), photosAllowed: true, texts: { ...post.texts, instagram: '"We had the time of our lives!"' } });
    assert.equal(invented.status, 400);
    assert.match(invented.error, /^Instagram: /);
    ({ post } = await call({ action: 'approve', ...target(), photosAllowed: true, texts: post.texts }));
    assert.equal(post.status, 'approved');
    assert.equal((await call({ action: 'save', ...target(), texts: post.texts })).status, 409);
    ({ post } = await call({ action: 'shared', ...target(), platform: 'linkedin' }));
    assert.deepEqual(Object.keys(post.posted), ['linkedin']);
    assert.equal((await call(null, `?storeId=${STORE}`)).items[0].lastPosted, '2026-12-29T12:00:00.000Z');
});

test('a quote or photo taken off the site can’t be used', async () => {
    const { call, world } = setup();
    const { post } = await call(draft);
    world.quotes = [];
    assert.equal((await call({ action: 'approve', postId: post.id, version: 1, photosAllowed: true, texts: post.texts })).status, 409);
    assert.equal((await call(draft)).status, 409);
    assert.equal((await call({ ...draft, quote: null, photos: [lib('c')] })).status, 409, 'hidden photo');
    assert.equal((await call({ ...draft, quote: null, photos: ['https://evil.test/a.jpg'] })).status, 409);
    assert.equal((await call({ ...draft, quote: null, photos: [] })).status, 400);
    assert.equal(world.wrote.length, 1);
});

test('writing again replaces the draft but never an approved post', async () => {
    const { call } = setup();
    const { post: first } = await call(draft);
    const { post: second } = await call({ ...draft, replaces: first.id });
    await call({ action: 'approve', postId: second.id, version: 1, photosAllowed: true, texts: second.texts });
    await call({ ...draft, replaces: second.id });
    assert.equal((await call(null, `?storeId=${STORE}`)).posts.length, 2);
});

test('previews keep practice posts apart from the live ones', async () => {
    const { call, saved } = setup({ access: 'read-only' });
    await call(draft);
    assert.deepEqual(Object.keys(saved), ['practice']);
    assert.equal((await call(null, `?storeId=${STORE}`)).practice, true);
});

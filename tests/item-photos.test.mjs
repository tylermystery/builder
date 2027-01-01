import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrangePhotos, coverPosition, orderPhotos, originalPhoto, photoKey, uniquePhotos } from '../utils/itemPhotos.mjs';
import { createItemPhotosHandler, leadPhoto } from '../netlify/functions/item-photos.mjs';

const lib = (name, how = 'c_fill,g_auto,w_600,h_520,f_jpg/') => `https://res.cloudinary.com/demo/image/upload/${how}v17/shop/${name}.heic`;
const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(name => lib(name));

test('a photo keeps its key in any size, format or version', () => {
    for (const how of ['', 'w_60,h_60/c_fill,g_auto,w_600,h_520,f_jpg/', 'c_fit,w_600/']) assert.equal(photoKey(lib('a', how)), 'shop/a');
    assert.equal(photoKey({ url: 'https://img.test/x.jpg?size=2' }), 'https://img.test/x.jpg');
    assert.equal(photoKey('https://files.test/one?expires=1#attAbc123'), photoKey('https://files.test/two?expires=2#attAbc123'));
    assert.equal(originalPhoto(a), 'https://res.cloudinary.com/demo/image/upload/v17/shop/a.heic');
    assert.deepEqual(uniquePhotos([a, lib('a', ''), b]), [a, b]);
    assert.equal(photoKey(null), '');
});

test('photos follow the choice; new uploads come first and new library photos last', () => {
    const choice = { order: ['shop/c', 'shop/a'], hidden: ['shop/a'] };
    assert.deepEqual(orderPhotos([a, b, c, d], choice, [d]), [d, c, a, b]);
    assert.deepEqual(arrangePhotos([a, b, c, d], choice, [d]), [d, c, b]);
    assert.deepEqual(arrangePhotos([a, b], null), [a, b]);
});

test('a plan keeps its cover when photos are arranged, unless that photo was hidden', () => {
    const base = ['shop/a', 'shop/b', 'shop/c'];
    const choice = { order: ['shop/c', 'shop/b', 'shop/a'], hidden: [], base };
    assert.equal(coverPosition({ selectedImageIndex: 1 }, [a, b, c], null), 1, 'as before without a choice');
    assert.equal(coverPosition({ selectedImageIndex: 9 }, [a, b, c], null), 2);
    assert.equal(coverPosition({ selectedImageIndex: 2 }, [c, b, a], choice), 0);
    assert.equal(coverPosition({ selectedImageIndex: 1 }, [c, b, a], choice), 1);
    assert.equal(coverPosition({}, [c, b, a], choice), 0, 'no cover of its own follows the item');
    assert.equal(coverPosition({ selectedImageIndex: 1 }, [c, a], { ...choice, hidden: ['shop/b'] }), 0, 'a hidden photo never shows');
    assert.equal(coverPosition({ selectedImageIndex: 0, selectedImageKey: 'shop/a' }, [c, b, a], choice), 2);
});

const STORE = 'recStore111111111', ITEM = 'recItem1111111111';
function setup({ user = { userId: 'recUser1111111111' }, stores = [STORE], access = 'live' } = {}) {
    let saved = null, etag = 0;
    const store = {
        get: async () => saved?.data ?? null,
        getWithMetadata: async () => saved,
        setJSON: async (_, data, when) => {
            if (when.onlyIfNew ? saved : when.onlyIfMatch !== saved?.etag) return { modified: false };
            saved = { data, etag: String(++etag) };
            return { modified: true };
        },
    };
    const handler = createItemPhotosHandler({
        store: () => store, authenticate: () => user, access: () => access, loadItem: async () => ({ fields: { Stores: stores } }),
        loadStore: async () => { if (user.userId !== 'recUser1111111111') throw Object.assign(new Error('no'), { status: 403 }); },
    });
    const url = 'https://whatthefun.wtf/api/item-photos';
    return {
        store, data: () => saved?.data,
        post: body => handler(new Request(url, { method: 'POST', body: JSON.stringify({ storeId: STORE, itemId: ITEM, order: ['shop/b', 'shop/a'], hidden: ['shop/b'], base: ['shop/a', 'shop/b'], lead: a, ...body }) })),
        get: async () => (await handler(new Request(url))).json(),
    };
}

test('a publisher’s choice is saved for everyone, and what older covers mean never changes', async () => {
    process.env.CLOUDINARY_CLOUD_NAME = 'demo';
    const { post, get, store } = setup();
    assert.equal((await post()).status, 200);
    assert.deepEqual(await get(), { choices: { [ITEM]: { order: ['shop/b', 'shop/a'], hidden: ['shop/b'], base: ['shop/a', 'shop/b'] } } });
    const first = await leadPhoto(ITEM, store);
    assert.deepEqual([first.url, [...first.hidden]], [originalPhoto(a), ['shop/b']]);
    await post({ hidden: [], base: ['shop/b', 'shop/a'], lead: 'https://elsewhere.test/a.jpg' });
    assert.deepEqual((await get()).choices[ITEM], { order: ['shop/b', 'shop/a'], hidden: [], base: ['shop/a', 'shop/b'] });
    assert.equal((await leadPhoto(ITEM, store)).url, null, 'only our own library’s photos are linked to');
});

test('photos can’t be arranged from a preview, signed out, by other people, for other shops’ items, or all hidden', async () => {
    const status = async (options, body) => { const { post, data } = setup(options); const { status: code } = await post(body); assert.equal(data(), undefined); return code; };
    assert.equal(await status({ access: 'read-only' }), 403);
    assert.equal(await status({ user: null }), 401);
    assert.equal(await status({ user: { userId: 'recOther111111111' } }), 403);
    assert.equal(await status({ stores: ['recOther111111111'] }), 403);
    assert.equal(await status({}, { hidden: ['shop/a', 'shop/b'] }), 400);
    assert.equal(await status({}, { itemId: 'public-4' }), 400);
    assert.equal(await status({}, { order: 'shop/a' }), 400);
});

test('photos made for an item, such as collages, are kept with its choice until told otherwise', async () => {
    const { post, get } = setup();
    const made = 'https://res.cloudinary.com/demo/image/upload/v1/shop/made.jpg';
    process.env.CLOUDINARY_CLOUD_NAME = 'demo';
    assert.equal((await post({ added: [made] })).status, 200);
    assert.deepEqual((await get()).choices[ITEM].added, [made]);
    await post({ order: ['shop/a', 'shop/b'] });
    assert.deepEqual((await get()).choices[ITEM].added, [made], 'arranging them doesn’t lose one');
    await post({ added: [] });
    assert.equal('added' in (await get()).choices[ITEM], false);
    assert.equal((await post({ added: ['https://elsewhere.test/a.jpg'] })).status, 400);
});

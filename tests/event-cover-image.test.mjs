import test from 'node:test';
import assert from 'node:assert/strict';
import { createEventCoverHandler, eventMainPhoto } from '../netlify/functions/event-cover-image.mjs';

process.env.CLOUDINARY_CLOUD_NAME = 'demo';
const EVENT = 'recEvent111111111', photo = 'https://res.cloudinary.com/demo/image/upload/v1/scene.jpg';
const own = name => `https://res.cloudinary.com/demo/image/upload/v1/${name}.jpg`;
const scene = time => own(`plan_scene-${EVENT}_${time}`);

function setup({ type = 'Event', user = { userId: 'recMe' } } = {}) {
    let saved = { recOther: 'kept' };
    const handler = createEventCoverHandler({
        records: { read: async () => saved, change: async (_, change) => { saved = change(saved); return saved; } },
        authenticate: () => user, loadItem: async () => ({ fields: { 'Item Type': type } }), mayPublish: async id => id === 'recMe'
    });
    const url = 'https://site.test/.netlify/functions/event-cover-image';
    return { saved: () => saved, get: async () => (await handler(new Request(url))).json(),
        post: async body => (await handler(new Request(url, { method: 'POST', body: JSON.stringify({ eventId: EVENT, ...body }) }))).status };
}

test('a publisher’s photo is saved beside the others and read back', async () => {
    const { post, get } = setup();
    assert.equal(await post({ imageUrl: photo }), 200);
    assert.deepEqual(await get(), { photos: { recOther: ['kept'], [EVENT]: [photo] } });
});

test('an event’s photos are saved in order, without repeats, and can all be taken away', async () => {
    const { post, get, saved } = setup();
    assert.equal(await post({ photos: [own('b'), own('a'), own('b')] }), 200);
    assert.deepEqual((await get()).photos[EVENT], [own('b'), own('a')]);
    assert.equal(await post({ photos: [] }), 200);
    assert.deepEqual(saved(), { recOther: 'kept' });
});

test('a new scene becomes the main photo in place of the last one, and keeps the rest', async () => {
    const { post, get } = setup();
    await post({ imageUrl: scene(1) });
    await post({ photos: [scene(1), own('a')] });
    await post({ imageUrl: scene(2) });
    assert.deepEqual((await get()).photos[EVENT], [scene(2), own('a')]);
});

test('the server’s main photo is the first, or none when it can’t be read', async () => {
    assert.equal(await eventMainPhoto(EVENT, { read: async () => ({ [EVENT]: [own('a'), own('b')] }) }), own('a'));
    assert.equal(await eventMainPhoto(EVENT, { read: async () => ({ [EVENT]: own('a') }) }), own('a'));
    assert.equal(await eventMainPhoto(EVENT, { read: async () => { throw new Error('down'); } }), '');
});

test('nobody else can change photos, and only our own library’s photos of events are taken', async () => {
    for (const [options, body, status] of [
        [{ user: null }, {}, 401], [{ user: { userId: 'recStranger' } }, {}, 403], [{ type: 'Bookable Item' }, {}, 400],
        [{}, { eventId: 'nope' }, 400], [{}, { imageUrl: 'https://elsewhere.test/x.jpg' }, 400], [{}, { imageUrl: 'https://res.cloudinary.com/other/x.jpg' }, 400],
        [{}, { photos: 'x' }, 400], [{}, { photos: [photo, 'https://elsewhere.test/x.jpg'] }, 400], [{}, { photos: Array(25).fill(photo) }, 400],
        [{ user: { userId: 'recStranger' } }, { photos: [] }, 403]
    ]) {
        const view = setup(options);
        assert.equal(await view.post({ imageUrl: photo, ...body }), status);
        assert.deepEqual(view.saved(), { recOther: 'kept' });
    }
});

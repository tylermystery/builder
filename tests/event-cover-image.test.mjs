import test from 'node:test';
import assert from 'node:assert/strict';
import { createEventCoverHandler } from '../netlify/functions/event-cover-image.mjs';

process.env.CLOUDINARY_CLOUD_NAME = 'demo';
const EVENT = 'recEvent111111111', photo = 'https://res.cloudinary.com/demo/image/upload/v1/scene.jpg';

function setup({ type = 'Event', user = { userId: 'recMe' } } = {}) {
    let saved = { recOther: 'kept' };
    const handler = createEventCoverHandler({
        records: { read: async () => saved, change: async (_, change) => { saved = change(saved); } },
        authenticate: () => user, loadItem: async () => ({ fields: { 'Item Type': type } }), mayPublish: async id => id === 'recMe'
    });
    const url = 'https://site.test/.netlify/functions/event-cover-image';
    return { saved: () => saved, get: async () => (await handler(new Request(url))).json(),
        post: async body => (await handler(new Request(url, { method: 'POST', body: JSON.stringify({ eventId: EVENT, imageUrl: photo, ...body }) }))).status };
}

test('a publisher’s photo is saved beside the others and read back', async () => {
    const { post, get } = setup();
    assert.equal(await post(), 200);
    assert.deepEqual(await get(), { covers: { recOther: 'kept', [EVENT]: photo } });
});

test('nobody else can change a photo, and only our own library’s photos of events are taken', async () => {
    for (const [options, body, status] of [
        [{ user: null }, {}, 401], [{ user: { userId: 'recStranger' } }, {}, 403], [{ type: 'Bookable Item' }, {}, 400],
        [{}, { eventId: 'nope' }, 400], [{}, { imageUrl: 'https://elsewhere.test/x.jpg' }, 400], [{}, { imageUrl: 'https://res.cloudinary.com/other/x.jpg' }, 400]
    ]) {
        const view = setup(options);
        assert.equal(await view.post(body), status);
        assert.deepEqual(view.saved(), { recOther: 'kept' });
    }
});

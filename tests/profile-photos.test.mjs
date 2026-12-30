import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProfilePhotosHandler, profilePhotoUrls } from '../netlify/functions/profile-photos.mjs';
import { firstNameOf, initialsOf, profileIconHTML } from '../utils/profilePhotos.js';

const PAT = 'recPat11111111111', SAM = 'recSam11111111111';
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function setup(userId = PAT) {
    const saved = new Map();
    const store = {
        get: async key => saved.get(key)?.data ?? null,
        getMetadata: async key => (saved.has(key) ? { metadata: saved.get(key).metadata } : null),
        set: async (key, data, { metadata } = {}) => { saved.set(key, { data, metadata }); },
        delete: async key => { saved.delete(key); },
    };
    const handler = createProfilePhotosHandler({ store: () => store, authenticate: () => userId && { userId } });
    const send = (path = '', init) => handler(new Request(`https://whatthefun.wtf/api/profile-photos${path}`, init));
    return { saved, store, send, put: (body, init) => send('', { method: 'PUT', body, ...init }) };
}

test('a saved picture is served, and its address changes when it is replaced', async () => {
    const { send, put } = setup();
    const { photo } = await (await put(JPEG)).json();
    assert.match(photo, new RegExp(`^/api/profile-photos/${PAT}\\?v=[0-9a-f]{12}$`));
    const picture = await send(photo.replace('/api/profile-photos', ''));
    assert.equal(picture.headers.get('content-type'), 'image/jpeg');
    assert.equal(picture.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(new Uint8Array(await picture.arrayBuffer()), JPEG);
    const second = await (await put(PNG)).json();
    assert.notEqual(second.photo, photo);
    assert.deepEqual(await (await send(`?ids=${PAT},${SAM},guest_1`)).json(), { photos: { [PAT]: second.photo, [SAM]: null } });
});

test('removing a picture only removes your own', async () => {
    const { saved, store, send, put } = setup();
    await put(JPEG);
    await store.set(SAM, JPEG);
    assert.deepEqual(await (await send(`/${SAM}`, { method: 'DELETE' })).json(), { photo: null });
    assert.deepEqual([...saved.keys()], [SAM]);
    assert.equal((await send(`/${PAT}`)).status, 404);
});

test('signed-out people and unusable files are refused', async () => {
    const guest = setup(null);
    assert.equal((await guest.put(JPEG)).status, 401);
    assert.equal((await guest.send('', { method: 'DELETE' })).status, 401);
    const { saved, send, put } = setup();
    assert.equal((await put('<svg onload="alert(1)"/>', { headers: { 'content-type': 'image/jpeg' } })).status, 400);
    assert.equal((await put(new Uint8Array(1024 * 1024 + 1).fill(0xff))).status, 413);
    assert.equal((await send('', { method: 'POST', body: JPEG })).status, 405);
    assert.equal((await send(`?ids=${Array(51).fill(PAT)}`)).status, 400);
    assert.equal((await send('/not-an-account')).status, 404);
    assert.equal(saved.size, 0);
});

test('a storage problem is reported without details', async context => {
    context.mock.method(console, 'error', () => {});
    const handler = createProfilePhotosHandler({ store: () => ({ getMetadata: async () => { throw new Error('secret'); } }) });
    const response = await handler(new Request(`https://whatthefun.wtf/api/profile-photos?ids=${PAT}`));
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /secret/);
    await assert.rejects(profilePhotoUrls([PAT], { getMetadata: async () => { throw new Error('down'); } }));
});

test('names become initials and first names', () => {
    for (const [name, initials, first] of [
        ['Pat Doe', 'PD', 'Pat'], ['  pat ann  doe ', 'PD', 'pat'], ['Pat', 'P', 'Pat'], ['Élodie Ünal', 'ÉÜ', 'Élodie'],
        ['jane.roe@example.test', 'JR', 'jane'], ['🎉 Party', '🎉P', '🎉'], ['', '?', ''], [null, '?', ''],
    ]) assert.deepEqual([initialsOf(name), firstNameOf(name)], [initials, first]);
    assert.equal(profileIconHTML('guest"1', '<b x', 'c'), '<span class="c" aria-hidden="true" data-profile-id="guest&#34;1" data-profile-initials="&#60;X">&#60;X</span>');
});

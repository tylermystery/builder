import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MOST_PHOTOS, RATIOS, cleanCollage, cleanWant, collageFromScene, boxAround, cleanBox, cropFor, fitWidth, framesFor, isInside, layoutNames, mainParts, newCollage, newCutout, newPhoto, paperCollage, pickPhotos, placePhotos } from '../utils/collage.mjs';
import { choiceWithPhoto, photoKey } from '../utils/itemPhotos.mjs';
import { createCollagesHandler, MOST_COLLAGES } from '../netlify/functions/collages.mjs';

process.env.CLOUDINARY_CLOUD_NAME = 'demo';
const lib = name => `https://res.cloudinary.com/demo/image/upload/v1/shop/${name}.jpg`;
const photos = n => Array.from({ length: n }, (_, i) => newPhoto(`p${i}`, { url: lib(`p${i}`), itemId: 'recItem1111111111' }));

test('every ready layout fills the collage exactly, in every shape', () => {
    for (let count = 1; count <= MOST_PHOTOS; count += 1) for (const ratio of Object.keys(RATIOS)) for (const layout of layoutNames(count)) {
        const frames = framesFor(layout, count, ratio);
        assert.equal(frames.length, count, `${layout} ${count}`);
        if (layout === 'scrapbook') continue;
        const area = frames.reduce((sum, { w, h }) => sum + w * h, 0);
        assert.ok(Math.abs(area - 1) < 1e-9, `${layout} ${count} covers ${area}`);
        for (const { x, y, w, h } of frames) assert.ok(x >= 0 && y >= 0 && x + w <= 1 + 1e-9 && y + h <= 1 + 1e-9);
        for (const a of frames) for (const b of frames) if (a !== b) assert.ok(a.x + a.w <= b.x + 1e-9 || b.x + b.w <= a.x + 1e-9 || a.y + a.h <= b.y + 1e-9 || b.y + b.h <= a.y + 1e-9, `${layout} ${count} overlaps`);
    }
    assert.deepEqual(framesFor('even', 0, '1:1'), []);
});

test('a collage is the same at any size, with even gaps', () => {
    const doc = { ...newCollage(photos(4)), layout: 'even', gap: 'wide' };
    const small = placePhotos(doc, 400), large = placePhotos(doc, 2000);
    for (const [id, box] of small) for (const side of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(large.get(id)[side] - box[side] * 5) < 1e-6);
    const [a, b] = [...small.values()];
    assert.ok(Math.abs((b.x - b.w / 2) - (a.x + a.w / 2) - (a.x - a.w / 2)) < 1e-9, 'the same space between as around');
});

test('a photo fills its frame, showing the part chosen', () => {
    const image = { width: 1000, height: 500 }, frame = { w: 100, h: 100 };
    assert.deepEqual(cropFor({}, image, frame), { sx: 250, sy: 0, sw: 500, sh: 500 });
    assert.deepEqual(cropFor({ fx: 1, fy: 0, zoom: 2 }, image, frame), { sx: 750, sy: 0, sw: 250, sh: 250 });
    assert.equal(isInside({ x: 50, y: 50, w: 80, h: 10, turn: 90 }, 50, 85), true);
    assert.equal(isInside({ x: 50, y: 50, w: 80, h: 10, turn: 90 }, 85, 50), false);
});

test('the first choice shows every item before a second photo of any', () => {
    const group = (itemId, ...names) => ({ itemId, photos: names.map(lib) });
    const names = picked => picked.map(({ url }) => url.match(/shop\/(\w+)/)[1]).join(' ');
    assert.equal(names(pickPhotos([group('e', 'e1', 'e2'), group('a', 'a1', 'a2'), group('b', 'b1')])), 'e1 a1 b1 e2 a2');
    assert.equal(names(pickPhotos([group('e', 'e1', 'e2', 'e3')], 2)), 'e1 e2');
    assert.equal(names(pickPhotos([null, group('a', 'a1'), group('b', 'a1', 'b2')])), 'a1 b2', 'a plan has none of its own, and no photo is there twice');
    assert.deepEqual(pickPhotos([]), []);
});

test('only what a collage can have is kept', () => {
    const doc = { ...newCollage([...photos(2), newCutout('c', { url: lib('c'), want: 'mascot, <bear>/e_x' })]), colour: 'red', extra: 1 };
    const clean = cleanCollage(doc);
    assert.equal(clean.colour, '#ffffff');
    assert.equal('extra' in clean, false);
    assert.equal(clean.pieces[2].want, 'mascot bear e x');
    assert.deepEqual(cleanCollage(clean), clean);
    assert.equal(cleanWant('  taco   bar! '), 'taco bar');
    assert.equal(cleanCollage(doc, url => !url.includes('p1')), null);
    assert.equal(cleanCollage({ ...doc, pieces: [] }), null);
    assert.equal(cleanCollage({ ...doc, pieces: [...photos(1), ...photos(1)] }), null, 'the same id twice');
    assert.equal(cleanCollage({ ...doc, pieces: photos(MOST_PHOTOS + 1) }), null);
    assert.equal(cleanCollage(null), null);
});

test('a paper cut has one photo behind and a piece from every other item', () => {
    const group = (itemId, ...names) => ({ itemId, photos: names.map(lib) });
    let n = 0;
    const make = (groups, now, most) => paperCollage(groups, now, () => `id${n += 1}`, most);
    const names = doc => doc.pieces.map(({ kind, url }) => `${kind}:${url.match(/shop\/(\w+)/)[1]}`).join(' ');
    const groups = [group('e', 'e1', 'e2'), group('a', 'a1', 'a2'), group('b', 'b1'), group('c', 'c1')];
    const doc = make(groups);
    assert.equal(names(doc), 'photo:e1 cutout:a1 cutout:b1 cutout:c1');
    assert.deepEqual([doc.style, doc.gap, doc.pieces[1].paper], ['paper', 'none', true]);
    assert.deepEqual(cleanCollage(doc), doc);
    assert.equal(names(make(groups, null, 2)), 'photo:e1 cutout:a1 cutout:b1');
    assert.equal(names(make([group('e', 'e1', 'e2', 'e3', 'e4', 'e5')])), 'photo:e1 cutout:e2 cutout:e3 cutout:e4', 'an item on its own uses more of its own');
    assert.equal(names(make([null, group('a', 'a1'), group('b', 'b1')])), 'photo:a1 cutout:b1');
    assert.equal(names(make([group('e', 'e1')])), 'photo:e1');
    assert.deepEqual(make([]).pieces, []);
    const now = { ...newCollage([newPhoto('mine', { url: lib('b1'), itemId: 'b' }), newCutout('cut', { url: lib('c1'), itemId: 'c' })]), ratio: '1:1' };
    const kept = make(groups, now);
    assert.equal(names(kept), 'photo:b1 cutout:c1 cutout:e1 cutout:a1', 'its first photo, and what was cut already, stay');
    assert.equal(kept.ratio, '1:1');
    assert.equal(cleanCollage({ ...doc, pieces: photos(2) }).style, 'photos');
});

test('a box around part of a photo stays within it', () => {
    assert.deepEqual(cleanBox([0.1234567, 0.2, 0.3, 0.4]), [0.123, 0.2, 0.3, 0.4]);
    assert.equal(cleanBox([0, 0, 1, 1]), null, 'all of it');
    assert.deepEqual(cleanBox([0.5, -1, 9, 1]), [0.5, 0, 0.5, 0.999], 'never 1, which the service takes for a pixel');
    for (const bad of [null, 'x', [1, 2], [0, 0, NaN, 1], ['0', 0, 1, 1]]) assert.equal(cleanBox(bad), null);
    for (const ratio of [0.5, 1, 2]) for (const tap of [[0, 0], [1, 1], [0.5, 0.5]]) {
        const [x, y, w, h] = boxAround(tap, ratio);
        assert.ok(x >= 0 && y >= 0 && x + w <= 1 + 1e-9 && y + h <= 1 + 1e-9);
    }
    assert.ok(fitWidth({ width: 200, height: 900 }, 4 / 3) < fitWidth({ width: 900, height: 900 }, 4 / 3), 'a tall piece is narrower');
    assert.equal(fitWidth({ width: 20, height: 20 }, 1), 0.1, 'a tiny one isn’t blown up');
});

test('bits of a neighbour at the edge of a cutout are left out', () => {
    const rows = ['.........9', '.999.....9', '.9999.....', '.999...1..'];
    const alpha = Uint8Array.from(rows.join(''), c => (c === '.' ? 0 : Number(c) * 28));
    const { keep, ...area } = mainParts(alpha, 10, 4);
    assert.deepEqual(area, { x: 1, y: 1, w: 4, h: 3 });
    assert.equal(keep.reduce((sum, value) => sum + value, 0), 10);
    assert.equal(mainParts(new Uint8Array(20), 10, 2), null);
    const pair = mainParts(Uint8Array.from([255, 255, 0, 255, 255]), 5, 1);
    assert.equal(pair.w, 5, 'two things of a size are both kept');
});

test('an old scene opens as a collage that looks close to it', () => {
    const scene = new Map([['b', { imageUrl: lib('b'), recordId: 'recB', x: 800, y: 100, z: 12, scale: 1, rotation: 15, prompt: 'bear' }], ['a', { imageUrl: lib('a'), recordId: 'recA', x: 0, y: 0, z: 11, flipped: true }]]);
    const doc = collageFromScene(scene, { url: lib('venue'), itemId: 'recV' });
    assert.deepEqual(doc.pieces.map(({ kind, itemId }) => [kind, itemId]), [['photo', 'recV'], ['cutout', 'recA'], ['cutout', 'recB']]);
    assert.equal(doc.pieces[1].flip, true);
    assert.equal(doc.pieces[2].turn, 15);
    assert.ok(doc.pieces[2].x > 0.7 && doc.pieces[2].x < 0.9);
    assert.equal(collageFromScene(new Map()), null);
});

test('a finished collage joins an item’s photos without changing the rest', () => {
    const [a, b, c, made, newer] = ['a', 'b', 'c', 'made', 'newer'].map(lib);
    const keys = list => list.map(photoKey);
    const first = choiceWithPhoto(made, { choice: null, uploads: [], photos: [a, b, c], shown: [a, b, c] });
    assert.deepEqual(first, { order: keys([a, b, c, made]), hidden: [], base: keys([a, b, c]), lead: a, added: [made] });
    const main = choiceWithPhoto(made, { choice: null, uploads: [], photos: [a, b], shown: [a, b], main: true });
    assert.deepEqual([main.order, main.lead], [keys([made, a, b]), made]);
    const again = choiceWithPhoto(newer, { choice: { ...first, hidden: keys([b]), order: keys([made, a, b, c]) }, uploads: [], photos: [a, b, c, made], shown: [made, a, c], replaces: made });
    assert.deepEqual([again.order, again.hidden, again.added], [keys([newer, a, b, c]), keys([b]), [newer]], 'a changed one takes the place of the last');
    const only = choiceWithPhoto(made, { choice: null, uploads: [], photos: [], shown: [] });
    assert.deepEqual([only.order, only.lead], [keys([made]), made]);
});

const ITEM = 'recItem1111111111', PLAN = 'recPlan1111111111';
function setup({ user = { userId: 'recMe' }, publisher = true, role = 'owner', access = 'live', type = 'Bookable Item' } = {}) {
    const kept = new Map();
    const handler = createCollagesHandler({
        records: { read: async key => kept.get(key) ?? null, change: async (key, fn) => { const next = await fn(kept.get(key) ?? null); kept.set(key, next); return next; } },
        authenticate: () => user, loadItem: async id => ({ id, fields: { 'Item Type': type } }), mayPublish: async () => publisher,
        loadPlan: async id => (id === PLAN ? { id, fields: {} } : null), planRole: async () => role, access: () => access, newId: () => `made-${kept.get(`item/${ITEM}`)?.collages.length || 0}`
    });
    return async (method, body) => {
        const address = 'https://whatthefun.wtf/api/collages';
        const response = await handler(method === 'GET' ? new Request(`${address}?${new URLSearchParams(body)}`) : new Request(address, { method, body: JSON.stringify(body) }));
        return { status: response.status, ...await response.json() };
    };
}
const collage = { doc: newCollage(photos(3)), image: lib('made') };

test('collages are kept with their item or plan, and can be changed and deleted', async () => {
    const call = setup();
    const { collage: made } = await call('POST', { item: ITEM, collage });
    assert.equal(made.doc.pieces.length, 3);
    await call('POST', { item: ITEM, collage: { ...collage, id: made.id, image: lib('newer') } });
    assert.deepEqual((await call('GET', { item: ITEM })).collages.map(({ image }) => image), [lib('newer')]);
    assert.deepEqual((await call('GET', { plan: PLAN })).collages, []);
    await call('POST', { plan: PLAN, collage });
    assert.equal((await call('GET', { plan: PLAN })).collages.length, 1);
    await call('DELETE', { item: ITEM, id: made.id });
    assert.deepEqual((await call('GET', { item: ITEM })).collages, []);
    for (let i = 0; i < MOST_COLLAGES; i += 1) assert.equal((await call('POST', { item: ITEM, collage })).status, 200);
    assert.equal((await call('POST', { item: ITEM, collage })).status, 400);
});

test('only publishers and a plan’s editors can, and only our own photos are kept', async () => {
    assert.equal((await setup({ user: null })('GET', { item: ITEM })).status, 401);
    assert.equal((await setup({ publisher: false })('GET', { item: ITEM })).status, 403);
    for (const role of ['guest', 'viewer', null]) assert.equal((await setup({ role })('POST', { plan: PLAN, collage })).status, 403);
    assert.equal((await setup({ role: 'editor' })('POST', { plan: PLAN, collage })).status, 200);
    assert.equal((await setup()('POST', { plan: 'recOther111111111', collage })).status, 404);
    assert.equal((await setup()('POST', { item: ITEM, plan: PLAN, collage })).status, 400);
    assert.equal((await setup({ access: 'read-only' })('POST', { item: ITEM, collage })).status, 403);
    assert.equal((await setup({ access: 'read-only' })('GET', { item: ITEM })).status, 200);
    assert.equal((await setup({ access: 'read-only', type: 'Event' })('POST', { item: ITEM, collage })).status, 200);
    assert.equal((await setup()('POST', { item: ITEM, collage: { ...collage, image: 'https://elsewhere.test/a.jpg' } })).status, 400);
    assert.equal((await setup()('POST', { item: ITEM, collage: { ...collage, doc: newCollage([newPhoto('a', { url: 'https://elsewhere.test/a.jpg' })]) } })).status, 400);
    assert.equal((await setup()('PUT', { item: ITEM })).status, 405);
});

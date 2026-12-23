import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRecordBody, recordHash, recordIsLive, planAdditiveMerge, normName, publisherStamp } from '../netlify/functions/utils/shared-catalog-core.mjs';
import seeds from '../netlify/functions/utils/shared-catalog-seed.mjs';

const item = (over = {}) => ({ id: 3, storeId: 'recStore', source: 'custom', catalogItemId: null, name: 'Makerspace Build Out',
  description: 'd', catalogStatus: 'published', hidden: false, currentVariationId: 10, publishedAt: new Date('2026-12-18T00:00:00Z'),
  createdAt: new Date('2026-12-18T00:00:00Z'), ...over });
const vars = [{ id: 10, publicItemId: 3, authorId: 'a', name: 'v', description: 'x', status: 'approved', hidden: false, source: 'edit', position: 0, createdAt: new Date('2026-12-18T01:00:00Z') }];
const cmts = [{ id: 20, publicItemId: 3, variationId: null, parentCommentId: null, userId: 'u', body: 'hi', hidden: false, createdAt: new Date('2026-12-18T02:00:00Z') },
  { id: 21, publicItemId: 3, variationId: null, parentCommentId: 20, userId: 'w', body: 'reply', hidden: false, createdAt: new Date('2026-12-18T03:00:00Z') }];
const reacts = [{ publicItemId: 3, variationId: null, commentId: 20, userId: 'w', emoji: '🔥' }];

test('the fingerprint ignores database ids, so copies in two databases match', () => {
  const a = buildRecordBody('recStore', item(), vars, cmts, reacts);
  const shift = (n) => n + 100;
  const b = buildRecordBody('recStore', item({ id: 9, currentVariationId: 110 }),
    vars.map(v => ({ ...v, id: shift(v.id) })),
    cmts.map(c => ({ ...c, id: shift(c.id), parentCommentId: c.parentCommentId && shift(c.parentCommentId) })),
    reacts.map(r => ({ ...r, commentId: shift(r.commentId) })));
  assert.equal(recordHash(a), recordHash(b));
  assert.notEqual(recordHash(a), recordHash(buildRecordBody('recStore', item({ description: 'changed' }), vars, cmts, reacts)));
});

test('only published, visible, non-removed records are live', () => {
  const body = buildRecordBody('recStore', item());
  assert.equal(recordIsLive(body), true);
  assert.equal(recordIsLive({ ...body, removed: true }), false);
  assert.equal(recordIsLive(buildRecordBody('recStore', item({ catalogStatus: 'none' }))), false);
});

test('merging adds only missing activity and keeps replies linked', () => {
  const existing = buildRecordBody('recStore', item(), vars, [cmts[0]], []);
  const incoming = buildRecordBody('recStore', item(), vars.map(v => ({ ...v, id: 50 })),
    cmts.map(c => ({ ...c, id: c.id + 1000, parentCommentId: c.parentCommentId && c.parentCommentId + 1000 })),
    reacts.map(r => ({ ...r, commentId: r.commentId + 1000 })));
  const plan = planAdditiveMerge(existing, incoming);
  assert.equal(plan.addVariations.length, 0);
  assert.deepEqual(plan.variationMap.get('50'), { existing: '10' });
  assert.deepEqual(plan.addComments.map(c => c.body), ['reply']);
  assert.deepEqual(plan.commentMap.get('1020'), { existing: '20' });
  assert.equal(plan.addReactions.length, 1);
  // Running the same merge again after applying it adds nothing.
  const merged = { ...existing, comments: [...existing.comments, { ...plan.addComments[0], parentRef: '20' }], reactions: [{ ...plan.addReactions[0], commentRef: '20' }] };
  const again = planAdditiveMerge(merged, incoming);
  assert.equal(again.addComments.length + again.addReactions.length + again.addVariations.length, 0);
});

test('shared plan messages are matched by message id', () => {
  const existing = buildRecordBody('recStore', item(), [], [{ ...cmts[0], linkedMessageId: 'recMsg', body: 'edited' }], []);
  const incoming = buildRecordBody('recStore', item(), [], [{ ...cmts[0], id: 99, linkedMessageId: 'recMsg' }], []);
  assert.equal(planAdditiveMerge(existing, incoming).addComments.length, 0);
});

test('recovered items are complete, unique and published', () => {
  const names = seeds.map(s => normName(s.item.name)).sort();
  assert.deepEqual(names, ["let's procure a forklift!", 'makerspace build out', 'mural sponsor', 'power/$ saving savviness']);
  assert.equal(new Set(seeds.map(s => s.uid)).size, seeds.length);
  for (const s of seeds) {
    assert.ok(recordIsLive(s) && s.revision === 1 && s.storeId === 'recx8Hr74G465mJCd');
    const refs = new Set(s.variations.map(v => v.ref));
    if (s.item.currentVariationRef) assert.ok(refs.has(s.item.currentVariationRef));
  }
});

test('the copy a publisher changed last is the newer one, even with the same publish date', () => {
  const original = buildRecordBody('recStore', item({ currentVariationId: null }), []);
  const edited = buildRecordBody('recStore', item(), vars);
  assert.ok(publisherStamp(edited) > publisherStamp(original));
  // A version nobody made current does not count, and choosing an older one again does.
  assert.equal(publisherStamp(buildRecordBody('recStore', item({ currentVariationId: null }), vars)), publisherStamp(original));
  const chosenAgain = buildRecordBody('recStore', item(), vars.map(v => ({ ...v, reviewedAt: new Date('2026-12-20T00:00:00Z') })));
  assert.ok(publisherStamp(chosenAgain) > publisherStamp(edited));
});

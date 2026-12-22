import test from 'node:test';
import assert from 'node:assert/strict';
import { REACTION_SCORES } from '../config.js';
import { mergeReactionMaps, summarizeReactions, emojiUsersToMap, COLLAB_REACTIONS, allReactionGroups, listReactors } from '../utils/collabSummary.js';

test('plan and community reactions combine; one person counts once', () => {
  const plan = new Map([['u1', new Set(['🔥'])], ['u2', new Set(['👍'])]]);
  const community = new Map([['u1', new Set(['🔥', '🚀'])], ['u3', ['🤢']]]);
  const merged = mergeReactionMaps(plan, community);
  assert.equal(merged.size, 3);
  assert.deepEqual([...merged.get('u1')].sort(), ['🔥', '🚀'].sort()); // 🔥 counted once for u1
  const s = summarizeReactions(merged);
  assert.equal(s.has, true);
  assert.equal(s.people, 3);
  assert.equal(s.total, 4);
  assert.equal(s.counts['🔥'], 1);
  assert.ok(typeof s.emoji === 'string' && s.emoji.length > 0);
});

test('chat message reactions convert, and empty sources summarise as nothing yet', () => {
  const map = emojiUsersToMap({ '👍': ['a', 'b'], '🤔': ['a'] });
  assert.equal(map.get('a').size, 2);
  const empty = summarizeReactions(mergeReactionMaps(new Map(), null));
  assert.equal(empty.has, false);
  assert.equal(empty.emoji, '');
  assert.equal(COLLAB_REACTIONS.length, 8);
});

test('the full emoji set offers every scored emoji exactly once', () => {
  const all = allReactionGroups().flatMap(g => g.emojis);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual([...all].sort(), Object.keys(REACTION_SCORES).sort());
  const rest = allReactionGroups(COLLAB_REACTIONS).flatMap(g => g.emojis);
  assert.equal(rest.length, all.length - COLLAB_REACTIONS.length);
  assert.ok(!rest.some(e => COLLAB_REACTIONS.includes(e)));
});

test('reactors list the viewer first and can be narrowed to one emoji', () => {
  const map = new Map([['a', new Set(['🔥', '👍'])], ['me', new Set(['👍'])], ['b', new Set(['🚀'])], ['gone', new Set()]]);
  assert.deepEqual(listReactors(map, 'me').map(p => p.userId), ['me', 'a', 'b']);
  assert.deepEqual(listReactors(map, 'me', '🔥').map(p => p.userId), ['a']);
  assert.equal(listReactors(map, null).some(p => p.isSelf), false);
});

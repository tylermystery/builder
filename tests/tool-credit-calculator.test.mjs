import test from 'node:test';
import assert from 'node:assert/strict';
import { isToolContributionGroup, findTierOptionIndex, normalizeSubmission, buildNoteText } from '../components/toolCreditCalculator.js';

const options = [{ name: 'Basic' }, { name: 'Rentable' }, { name: 'Specialty' }];

test('only the Tool Contribute group gets the calculator', () => {
  assert.equal(isToolContributionGroup({ name: 'Tool Contribute' }), true);
  assert.equal(isToolContributionGroup({ name: 'Specialty Contribute drafted' }), false);
  assert.equal(isToolContributionGroup({ name: 'Options' }), false);
});

test('calculator designations map to the closest tier', () => {
  assert.equal(findTierOptionIndex(options, 'common_use'), 0);
  assert.equal(findTierOptionIndex(options, 'rentable_specialty'), 1);
  assert.equal(findTierOptionIndex([{ name: 'Other' }], 'common_use'), -1);
});

test('submissions are validated', () => {
  assert.equal(normalizeSubmission(null), null);
  assert.equal(normalizeSubmission({ credit_amount_cents: 'x' }), null);
  assert.equal(normalizeSubmission({ credit_amount_cents: -1 }), null);
  const s = normalizeSubmission({ credit_amount_cents: 3200, designation: { tier: 'rentable_specialty' }, catalog_block: 'Block', submission_id: 'abc' });
  assert.deepEqual(s, { cents: 3200, dollars: 32, tier: 'rentable_specialty', catalogBlock: 'Block', submissionId: 'abc' });
});

test('notes keep user text and replace an earlier calculator block', () => {
  const s1 = normalizeSubmission({ credit_amount_cents: 3200, catalog_block: 'First' });
  const s2 = normalizeSubmission({ credit_amount_cents: 533, catalog_block: 'Second' });
  const once = buildNoteText('Mine', s1, 'Rentable');
  assert.match(once, /^Mine\n\n--- UMW Tool Credit ---/);
  assert.match(once, /\$32\.00\/mo/);
  const twice = buildNoteText(once, s2, 'Basic');
  assert.ok(twice.startsWith('Mine'));
  assert.ok(!twice.includes('First'));
  assert.ok(twice.includes('Second') && twice.includes('$5.33/mo'));
  assert.equal(buildNoteText('', s1, '').startsWith('--- UMW Tool Credit ---'), true);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { canAddPlanItemInstance, createPlanItemInstanceDraft, isPlanItemInstanceId } from '../utils/planItemInstances.js';
import { mergeSessionData } from '../utils/planMerge.js';

test('only standard bookable items support additional plan instances', () => {
    assert.equal(canAddPlanItemInstance({ fields: { 'Item Type': 'Bookable Item' } }), true);
    for (const type of ['Event', 'Package', 'Donation', 'Grouping', undefined]) {
        assert.equal(canAddPlanItemInstance({ fields: { 'Item Type': type } }), false);
    }
});

test('a draft gets independent selections and stays tied to the original catalog item', () => {
    const original = { id: 'recOriginal', fields: { 'Item Type': 'Bookable Item', Name: 'Kayak', Images: [{ url: 'image.jpg' }] } };
    const saved = { quantity: 3, selections: { group0: [0, 2] }, note: 'Original note', packageId: 'recPackage', itemStartTime: '9:00 AM' };
    const draft = createPlanItemInstanceDraft(original, saved);
    const another = createPlanItemInstanceDraft(draft.record, draft.itemState);

    assert.ok(isPlanItemInstanceId(draft.record.id));
    assert.notEqual(draft.record.id, another.record.id);
    assert.equal(another.record.planSourceId, original.id);
    assert.equal(draft.itemState.quantity, 3);
    assert.equal(draft.itemState.note, '');
    assert.equal(draft.itemState.packageId, undefined);
    assert.equal(draft.itemState.itemStartTime, undefined);
    draft.itemState.quantity = 1;
    draft.itemState.selections.group0.push(4);
    draft.record.fields.Images[0].url = 'copy.jpg';
    assert.deepEqual(saved.selections.group0, [0, 2]);
    assert.deepEqual(another.itemState.selections.group0, [0, 2]);
    assert.equal(saved.quantity, 3);
    assert.equal(original.fields.Images[0].url, 'image.jpg');
});

test('separate instances and their records survive concurrent plan saves', () => {
    const source = { id: 'recOriginal', fields: { 'Item Type': 'Bookable Item', Name: 'Kayak' } };
    const base = { lockedInItems: { [source.id]: { quantity: 1 } }, aiRecords: {} };
    const local = createPlanItemInstanceDraft(source, { quantity: 2, selections: { group0: 1 } });
    const remote = createPlanItemInstanceDraft(source, { quantity: 3, selections: { group0: 2 } });
    const withInstance = ({ record, itemState }) => JSON.parse(JSON.stringify({
        lockedInItems: { ...base.lockedInItems, [record.id]: itemState },
        aiRecords: { [record.id]: record },
    }));
    const { merged } = mergeSessionData(base, withInstance(local), withInstance(remote));

    assert.equal(Object.keys(merged.lockedInItems).length, 3);
    assert.deepEqual(merged.lockedInItems[source.id], { quantity: 1 });
    assert.deepEqual(merged.lockedInItems[local.record.id], local.itemState);
    assert.deepEqual(merged.lockedInItems[remote.record.id], remote.itemState);
    assert.equal(merged.aiRecords[local.record.id].planSourceId, source.id);
    assert.equal(merged.aiRecords[remote.record.id].planSourceId, source.id);
});

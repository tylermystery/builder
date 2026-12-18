import test from 'node:test';
import assert from 'node:assert/strict';
import { canAddPlanItemInstance, createPlanItemInstanceDraft, isPlanItemInstanceId, refreshPlanItemInstanceOptions, remapOptionSelections, setCatalogOptions, setPlanOnlyOptions } from '../utils/planItemInstances.js';
import { mergeSessionData } from '../utils/planMerge.js';
import { parseOptions } from '../utils.js';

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

test('instances refresh catalog options without changing their own selections or other fields', () => {
    const source = { id: 'recOriginal', fields: { Name: 'Kayak', Options: 'One seat' } };
    const first = createPlanItemInstanceDraft(source, { quantity: 2, selections: { group0: 0 } });
    const second = createPlanItemInstanceDraft(source, { quantity: 3, selections: { group0: 1 } });
    source.fields.Name = 'Renamed kayak';
    source.fields.Options = 'One seat\nTwo seats';

    for (const { record, itemState } of [first, second]) refreshPlanItemInstanceOptions(record, source, itemState);

    assert.equal(first.record.fields.Options, source.fields.Options);
    assert.equal(second.record.fields.Options, source.fields.Options);
    assert.equal(second.record.fields.Name, 'Kayak');
    assert.equal(second.itemState.quantity, 3);
    assert.deepEqual(second.itemState.selections, { group0: 1 });
    assert.notEqual(first.record.id, second.record.id);

    delete source.fields.Options;
    refreshPlanItemInstanceOptions(second.record, source, second.itemState);
    assert.equal('Options' in second.record.fields, false);
});

test('refresh uses catalog options, preserves plan-only overrides, and falls back if the source is missing', () => {
    const source = { id: 'recOriginal', fields: { Options: 'Catalog options' } };
    const instance = createPlanItemInstanceDraft(source, {});

    setPlanOnlyOptions(source, 'Plan-only options');
    setPlanOnlyOptions(source, 'Edited plan-only options');
    const draft = createPlanItemInstanceDraft(source, { generatedOptions: 'Edited plan-only options' });
    assert.equal(draft.record._locallyGeneratedOptions, 'Edited plan-only options');
    refreshPlanItemInstanceOptions(instance.record, source, instance.itemState);
    assert.equal(instance.record.fields.Options, 'Catalog options');

    setCatalogOptions(source, 'Published options');
    refreshPlanItemInstanceOptions(instance.record, source, instance.itemState);
    refreshPlanItemInstanceOptions(instance.record, undefined, instance.itemState);
    assert.equal(instance.record.fields.Options, 'Published options');

    instance.itemState.generatedOptions = 'Instance options';
    setPlanOnlyOptions(instance.record, instance.itemState.generatedOptions);
    refreshPlanItemInstanceOptions(instance.record, source, instance.itemState);
    assert.equal(instance.record.fields.Options, 'Instance options');
});

test('an explicitly cleared option set is carried to a draft and not restored from the catalog', () => {
    const source = { id: 'recOriginal', fields: { Options: 'Catalog options' } };
    setPlanOnlyOptions(source, '');
    const { record } = createPlanItemInstanceDraft(source, { generatedOptions: '' });

    assert.equal(record._locallyGeneratedOptions, '');
    setCatalogOptions(source, 'Updated catalog options');
    refreshPlanItemInstanceOptions(record, source, { generatedOptions: '' });
    assert.equal(record.fields.Options, '');
});

test('option edits preserve selections by name and do not select replacements for removed options', () => {
    const original = parseOptions('[Size] (required)\nRegular\nLarge [price: +5]\n[Extras]\nGift wrap\nCard');
    const edited = parseOptions('[Extras]\nCard\nRibbon\n[Size] (required)\nLarge [price: +8]\nRegular');

    assert.deepEqual(remapOptionSelections(original, edited, { selections: { group0: 1, group1: [0, 1] } }), {
        group0: [0], group1: 0
    });
    assert.deepEqual(remapOptionSelections(original, edited, { selectedOptionIndex: 1 }), { group1: 0 });
    assert.deepEqual(remapOptionSelections(original, edited, { selectedOptionIndex: 2 }), {});
    assert.deepEqual(remapOptionSelections(original, [], { selectedOptionIndex: 1 }), {});
});

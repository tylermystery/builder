import test from 'node:test';
import assert from 'node:assert/strict';
import { moveItemData, selectItemConversation } from '../netlify/functions/utils/item-move-data.mjs';

const item = 'recITEMAAAAAAAAAA';

test('the item keeps its place and plan state, and leaves the source plan', () => {
    const source = {
        lockedInItems: { [item]: { quantity: 2 }, other: {} }, ideasItems: {},
        itemReactions: { [item]: { u1: ['👍'] } }, planItemOrder: ['other', item], completedItems: [item],
        archivedItems: [], aiRecords: {}, userProfiles: { u1: { name: 'Ann' } },
        eventDetails: { _commentTaskLinks: { m1: 't1', m2: 't2' } }
    };
    const { source: s, destination: d } = moveItemData(source, { ideasItems: {} }, item, ['m1']);
    assert.equal(Object.hasOwn(s.lockedInItems, item), false);
    assert.deepEqual(s.planItemOrder, ['other']);
    assert.deepEqual(s.completedItems, []);
    assert.deepEqual(d.lockedInItems[item], { quantity: 2 });
    assert.deepEqual(d.completedItems, [item]);
    assert.deepEqual(d.planItemOrder, [item]);
    assert.deepEqual(d.itemReactions[item], { u1: ['👍'] });
    assert.deepEqual(d.userProfiles.u1, { name: 'Ann' });
    assert.deepEqual(d.eventDetails._commentTaskLinks, { m1: 't1' });
    assert.deepEqual(s.eventDetails._commentTaskLinks, { m2: 't2' });
    assert.deepEqual(source.lockedInItems[item], { quantity: 2 }, 'input is not mutated');
});

test('when the destination already has the item, locked in wins and reactions merge', () => {
    const { destination } = moveItemData(
        { lockedInItems: { [item]: { q: 1 } }, itemReactions: { [item]: { u1: '👍', u2: ['🔥'] } } },
        { ideasItems: { [item]: { q: 5 } }, itemReactions: { [item]: { u1: ['❤️'] } } }, item);
    assert.deepEqual(destination.lockedInItems[item], { q: 1 });
    assert.equal(Object.hasOwn(destination.ideasItems, item), false);
    assert.deepEqual(destination.itemReactions[item], { u1: ['❤️', '👍'], u2: ['🔥'] });
    const idea = moveItemData({ ideasItems: { [item]: { q: 1 } } }, { lockedInItems: { [item]: { q: 9 } } }, item).destination;
    assert.deepEqual(idea.lockedInItems[item], { q: 9 });
    assert.equal(Object.hasOwn(idea.ideasItems, item), false);
});

test('all of the item’s threads and tasks are selected, including chats made into tasks', () => {
    const msg = (id, fields) => ({ id, fields: { SessionID: ['recPLAN'], ...fields } });
    const messages = [
        msg('m1', { 'Item Link': [item], Content: 'About the item' }),
        msg('m2', { ParentMessageID: 'm1', Content: 'reply' }),
        msg('m3', { Content: 'Plan-wide chat' }),
        msg('m4', { Content: `[TASK:t1] task discussion` }),
        msg('m5', { Content: '[PLAN_COMMENT:item:manual-1] custom item' }),
        msg('m6', { 'Item Link': [item], Content: 'made into a task' })
    ];
    const tasks = [
        { id: 't1', fields: { LinkedItem: [item] } },
        { id: 't2', fields: { LinkedItem: [] } },
        { id: 't3', fields: { LinkedItem: [] } }
    ];
    const result = selectItemConversation(messages, tasks, { itemId: item, links: { m6: 't2' } });
    assert.deepEqual(result.messageIds.sort(), ['m1', 'm2', 'm4', 'm6']);
    assert.deepEqual(result.taskIds.sort(), ['t1', 't2']);
    const custom = selectItemConversation(messages, [{ id: 't9', fields: {} }], { itemId: 'manual-1', taskItemLinks: new Map([['t9', 'manual-1']]) });
    assert.deepEqual(custom, { messageIds: ['m5'], taskIds: ['t9'] });
});

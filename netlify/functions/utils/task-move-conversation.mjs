import { taskMessageId } from '../../../utils/taskDiscussion.js';

const itemPrefix = /^\[PLAN_COMMENT:item:[^\]]+\]\s*/;
const withoutItem = content => (content || '').replace(itemPrefix, '');

export class ConversationConflict extends Error {}

export function getConversationChanges(records, { links, taskId, sourcePlanId, destinationPlanId, knownMessageIds }) {
    const byId = new Map(records.map(record => [record.id, record]));
    const children = new Map();
    const converted = [];
    const taskDiscussion = [];
    for (const record of records) {
        const { ParentMessageID: parent, Content: content } = record.fields;
        if (parent) {
            if (!children.has(parent)) children.set(parent, []);
            children.get(parent).push(record.id);
        }
        const markerTask = taskMessageId(content || '');
        if (markerTask === taskId && withoutItem(content).startsWith('[TASK:')) taskDiscussion.push(record.id);
        else if (markerTask === taskId || links[record.id] === taskId) converted.push(record.id);
    }

    const recognized = new Set([...converted, ...taskDiscussion]);
    if (knownMessageIds.some(id => byId.has(id) && !recognized.has(id))) {
        throw new ConversationConflict('The chat link has not synced yet. Wait a moment, then try again.');
    }
    if (!converted.length) return [];

    const selected = new Set();
    const convertedRoots = new Set();
    const convertedIds = new Set(converted);
    for (const id of recognized) {
        let rootId = id;
        const ancestors = new Set();
        while (byId.get(rootId)?.fields?.ParentMessageID) {
            if (ancestors.has(rootId)) throw new ConversationConflict('This chat has an invalid reply tree and cannot be moved.');
            ancestors.add(rootId);
            rootId = byId.get(rootId).fields.ParentMessageID;
        }
        if (!byId.has(rootId)) throw new ConversationConflict('Part of this chat is outside the original plan. The task was not moved.');
        if (convertedIds.has(id)) convertedRoots.add(rootId);
        const pending = [rootId];
        while (pending.length) {
            const messageId = pending.pop();
            if (selected.has(messageId)) continue;
            selected.add(messageId);
            for (const child of children.get(messageId) || []) pending.push(child);
        }
    }

    return [...selected].map(id => {
        const { SessionID: sessions, 'Item Link': itemIds, Content: content } = byId.get(id).fields;
        const markerTask = taskMessageId(content || '');
        if ((markerTask && markerTask !== taskId) || (links[id] && links[id] !== taskId)) {
            throw new ConversationConflict('This chat is also linked to another task. The task was not moved.');
        }
        if (sessions?.length !== 1 || sessions[0] !== sourcePlanId) {
            throw new ConversationConflict('This chat includes messages outside the original plan. The task was not moved.');
        }
        const before = { SessionID: sessions };
        const after = { SessionID: [destinationPlanId] };
        if (itemIds?.length) {
            before['Item Link'] = itemIds;
            after['Item Link'] = [];
        }
        let newContent = withoutItem(content);
        if (convertedRoots.has(id) && !newContent.startsWith('[CHAT_TASK:')) {
            newContent = `[CHAT_TASK:${taskId}] ${newContent.replace(/^\[TASK:[^\]]+\]\s*/, '')}`;
        }
        if (newContent !== (content || '')) {
            before.Content = content || '';
            after.Content = newContent;
        }
        return { id, before, after };
    });
}

// Pure helpers for moving one plan item (with its chats and tasks) to another plan.
import { taskMessageId } from '../../../utils/taskDiscussion.js';

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
// Per-item maps in a plan's saved data, keyed by item id.
const ITEM_MAPS = ['itemReactions', 'itemPositions', 'aiRecords', 'itemIterations', 'activeVariationIndices'];
// Id lists that say something about an item in this plan.
const ITEM_LISTS = ['planItemOrder', 'archivedItems', 'completedItems', 'goalItems'];

export function itemInPlanData(data, itemId) {
    return Object.hasOwn(data?.ideasItems || {}, itemId) || Object.hasOwn(data?.lockedInItems || {}, itemId);
}

function reactionList(value) {
    if (Array.isArray(value)) return value.filter(emoji => typeof emoji === 'string');
    return typeof value === 'string' && value ? [value] : [];
}

function mergeReactions(destination = {}, source = {}) {
    const merged = { ...destination };
    for (const [userId, value] of Object.entries(source)) {
        if (!Object.hasOwn(merged, userId)) { merged[userId] = value; continue; }
        const union = [...new Set([...reactionList(merged[userId]), ...reactionList(value)])];
        merged[userId] = union.length === 1 && !Array.isArray(merged[userId]) ? union[0] : union;
    }
    return merged;
}

/**
 * Take an item out of the source plan's saved data and put it into the destination's.
 * The item keeps its place (locked in or idea) and its plan state. When the
 * destination already has it, the two are combined: locked in wins over idea,
 * reactions are merged and the destination's own settings are kept.
 * Chat-to-task links for moved messages travel with them.
 */
export function moveItemData(sourceData, destinationData, itemId, movedMessageIds = []) {
    const source = structuredClone(sourceData || {});
    const destination = structuredClone(destinationData || {});
    const take = key => {
        const map = source[key];
        if (!isPlainObject(map) || !Object.hasOwn(map, itemId)) return undefined;
        const value = map[itemId];
        delete map[itemId];
        return value;
    };

    const locked = take('lockedInItems');
    const idea = take('ideasItems');
    destination.lockedInItems = isPlainObject(destination.lockedInItems) ? destination.lockedInItems : {};
    destination.ideasItems = isPlainObject(destination.ideasItems) ? destination.ideasItems : {};
    const destinationLocked = Object.hasOwn(destination.lockedInItems, itemId);
    if (locked !== undefined || destinationLocked) {
        if (!destinationLocked) destination.lockedInItems[itemId] = locked !== undefined ? locked : destination.ideasItems[itemId] ?? idea;
        delete destination.ideasItems[itemId];
    } else if (idea !== undefined && !Object.hasOwn(destination.ideasItems, itemId)) {
        destination.ideasItems[itemId] = idea;
    }

    for (const key of ITEM_MAPS) {
        const value = take(key);
        if (value === undefined) continue;
        if (!isPlainObject(destination[key])) destination[key] = {};
        if (key === 'itemReactions') destination[key][itemId] = mergeReactions(destination[key][itemId], value);
        else if (!Object.hasOwn(destination[key], itemId)) destination[key][itemId] = value;
    }

    for (const key of ITEM_LISTS) {
        if (!Array.isArray(source[key]) || !source[key].includes(itemId)) continue;
        source[key] = source[key].filter(id => id !== itemId);
        if (!Array.isArray(destination[key])) destination[key] = [];
        if (!destination[key].includes(itemId)) destination[key].push(itemId);
    }

    // People who reacted keep their names and pictures in the destination.
    const reactors = Object.keys(destination.itemReactions?.[itemId] || {});
    if (reactors.length && isPlainObject(source.userProfiles)) {
        if (!isPlainObject(destination.userProfiles)) destination.userProfiles = {};
        for (const userId of reactors) {
            if (source.userProfiles[userId] && !destination.userProfiles[userId]) destination.userProfiles[userId] = source.userProfiles[userId];
        }
    }

    const links = source.eventDetails?._commentTaskLinks;
    const moving = movedMessageIds.filter(id => isPlainObject(links) && Object.hasOwn(links, id));
    if (moving.length) {
        if (!isPlainObject(destination.eventDetails)) destination.eventDetails = {};
        const destinationLinks = isPlainObject(destination.eventDetails._commentTaskLinks) ? destination.eventDetails._commentTaskLinks : {};
        for (const id of moving) {
            destinationLinks[id] = links[id];
            delete links[id];
        }
        destination.eventDetails._commentTaskLinks = destinationLinks;
    }
    return { source, destination };
}

const itemPrefix = itemId => `[PLAN_COMMENT:item:${itemId}]`;

/**
 * Which conversations and tasks go with the item: every thread started about the
 * item, every task linked to it, and the chats those tasks were made from or are
 * discussed in. A task made from one of the item's chats moves with that chat.
 * @returns {{ messageIds: string[], taskIds: string[] }}
 */
export function selectItemConversation(messages, tasks, { itemId, links = {}, taskItemLinks = new Map() }) {
    const byId = new Map(messages.map(record => [record.id, record]));
    const children = new Map();
    for (const record of messages) {
        const parent = record.fields?.ParentMessageID;
        if (!parent) continue;
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(record.id);
    }
    const rootOf = id => {
        const seen = new Set();
        let current = id;
        while (byId.get(current)?.fields?.ParentMessageID && byId.has(byId.get(current).fields.ParentMessageID) && !seen.has(current)) {
            seen.add(current);
            current = byId.get(current).fields.ParentMessageID;
        }
        return current;
    };
    const taskLinkOf = record => links[record.id] || taskMessageId(record.fields?.Content || '');
    const aboutItem = record => {
        const itemLinks = record.fields?.['Item Link'];
        return (Array.isArray(itemLinks) ? itemLinks : [itemLinks]).includes(itemId) || String(record.fields?.Content || '').startsWith(itemPrefix(itemId));
    };

    const taskIds = new Set(tasks.filter(task => (task.fields?.LinkedItem || []).includes(itemId) || taskItemLinks.get(task.id) === itemId).map(task => task.id));
    const knownTasks = new Set(tasks.map(task => task.id));
    const roots = new Set();
    let changed = true;
    while (changed) {
        changed = false;
        for (const record of messages) {
            const root = rootOf(record.id);
            if (roots.has(root)) continue;
            const rootRecord = byId.get(root);
            const linkedTask = taskLinkOf(record);
            if ((record.id === root && aboutItem(rootRecord)) || (linkedTask && taskIds.has(linkedTask))) {
                roots.add(root);
                changed = true;
            }
        }
        // Tasks made from (or discussed in) a moving thread come along too.
        for (const root of roots) {
            const pending = [root];
            while (pending.length) {
                const id = pending.pop();
                const linkedTask = byId.get(id) && taskLinkOf(byId.get(id));
                if (linkedTask && knownTasks.has(linkedTask) && !taskIds.has(linkedTask)) { taskIds.add(linkedTask); changed = true; }
                pending.push(...(children.get(id) || []));
            }
        }
    }

    const messageIds = new Set();
    for (const root of roots) {
        const pending = [root];
        while (pending.length) {
            const id = pending.pop();
            if (messageIds.has(id)) continue;
            messageIds.add(id);
            pending.push(...(children.get(id) || []));
        }
    }
    return { messageIds: [...messageIds], taskIds: [...taskIds] };
}

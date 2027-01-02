// The rules of the organizing board, without the page: the cards of each plan, what a drop does,
// and how the board looks once it is saved. The screen is components/chat/planBoard.js.
//
// A plan on the board: { id, name, messages, tasks, links, resolved, shared }
//   links: message id → the task made from it; resolved: message id → finished; shared: Set of the
//   chats and tasks its guests can see, or null when there is nothing to keep from anyone
// A card is an entry as in chatOrganize.mjs, with what the board shows. A reply can be picked up too:
// its key is `reply:<message id>`.
import { isAbove, nestedTasks, parentTaskId, planMerge, subTaskProgress, subTasksByParent, taskNameFor } from './chatOrganize.mjs';
import { getTaskDiscussion, isTaskRoot, taskMessageId, taskMessageText } from './taskDiscussion.js';

const ITEM_PREFIX = /^\[PLAN_COMMENT:item:([^\]]+)\]\s*/;
const at = record => String(record.fields?.Timestamp || record.createdTime || '');
const byTime = (a, b) => at(a).localeCompare(at(b));
const isDone = task => ['completed', 'archived'].includes(task.fields?.Status);

export const messageText = record => taskMessageText(record?.fields?.Content || '').replace(/^\[IDEA\]\s*/, '');
const itemOf = record => [].concat(record?.fields?.['Item Link'] || [])[0] || String(record?.fields?.Content || '').match(ITEM_PREFIX)?.[1] || null;
const nameOf = text => taskNameFor(text).replace(/^https?:\/\/\S+$/, 'Photo or link') || 'Message';

const order = task => (Number.isFinite(task.fields?.Order) ? task.fields.Order : Infinity);
const byOrder = (a, b) => (order(a) === order(b) ? String(a.createdTime || '').localeCompare(String(b.createdTime || '')) : order(a) - order(b));

// A plan on the board is never changed, only replaced, so its cards are worked out once.
const worked = new WeakMap();

/** A plan's cards: { tasks, chats, byKey }. Tasks in the plan's order with their sub-tasks inside; chats latest first. */
export function planCards(plan) {
    if (!worked.has(plan)) worked.set(plan, makeCards(plan));
    return worked.get(plan);
}

function makeCards(plan) {
    const messages = plan.messages.filter(record => record.fields && record.fields.SenderID !== 'system');
    const byId = new Map(messages.map(record => [record.id, record]));
    const rootOf = record => {
        const seen = new Set();
        while (byId.has(record.fields.ParentMessageID) && !seen.has(record.id)) { seen.add(record.id); record = byId.get(record.fields.ParentMessageID); }
        return record;
    };
    const taskIds = new Set(plan.tasks.map(task => task.id));
    const sees = id => !!plan.shared?.has(id);
    const byKey = new Map();
    const inTasks = new Set(); // conversations shown as their task

    const cards = new Map(plan.tasks.map(task => {
        const talk = getTaskDiscussion(messages, task, plan.links);
        talk.messages.forEach(record => inTasks.add(rootOf(record).id));
        const root = talk.roots.find(record => !isTaskRoot(record.fields.Content)) || talk.roots[0] || null;
        const written = root && !isTaskRoot(root.fields.Content) ? root : null;
        const card = {
            key: `task:${task.id}`, kind: 'task', planId: plan.id, name: task.fields?.Name || 'Untitled task', text: (written && messageText(written)) || task.fields?.Name || '',
            senderName: written?.fields.SenderName || '', messageId: written && !written.fields.ParentMessageID ? written.id : null, rootId: root?.id || null,
            taskId: task.id, task, parentTaskId: parentTaskId(task), itemId: task.fields?.LinkedItem?.[0] || itemOf(written), done: isDone(task),
            guests: sees(task.id) || talk.roots.some(record => sees(record.id)), shared: false,
            talk: talk.messages.filter(record => !record.fields.IsDeleted && !isTaskRoot(record.fields.Content)), replyCount: talk.replyCount, subTasks: [], progress: null
        };
        byKey.set(card.key, card);
        return [task.id, card];
    }));
    for (const [id, taskId] of Object.entries(plan.links || {})) if (taskIds.has(taskId) && byId.has(id)) inTasks.add(rootOf(byId.get(id)).id);

    const nested = nestedTasks(plan.tasks);
    for (const [parent, children] of subTasksByParent(plan.tasks)) cards.get(parent).progress = subTaskProgress(children);
    const inside = new Set();
    for (const [parent, children] of nested) {
        cards.get(parent).subTasks = [...children].sort(byOrder).map(child => { inside.add(child.id); return cards.get(child.id); });
    }
    const tasks = [...plan.tasks].sort(byOrder).filter(task => !inside.has(task.id)).map(task => cards.get(task.id));

    const replies = new Map();
    for (const record of messages) {
        const root = rootOf(record);
        if (root === record) continue;
        if (!replies.has(root.id)) replies.set(root.id, []);
        replies.get(root.id).push(record);
    }
    const chats = messages.filter(record => rootOf(record) === record && !inTasks.has(record.id) && !record.fields.IsDeleted && !isTaskRoot(record.fields.Content)).map(record => {
        const under = (replies.get(record.id) || []).filter(reply => !reply.fields.IsDeleted).sort(byTime);
        const card = {
            key: record.id, kind: 'chat', planId: plan.id, name: nameOf(messageText(record)), text: messageText(record), senderName: record.fields.SenderName || 'Anonymous',
            messageId: record.id, rootId: record.id, taskId: null, task: null, parentTaskId: null, itemId: itemOf(record), done: !!plan.resolved?.[record.id],
            guests: sees(record.id), shared: false, talk: [record, ...under], replyCount: under.length, subTasks: [], latest: at(under.at(-1) || record)
        };
        byKey.set(card.key, card);
        return card;
    }).sort((a, b) => b.latest.localeCompare(a.latest));
    return { tasks, chats, byKey };
}

/** What a key on a plan stands for: a card, or a reply that is to stand by itself. */
export function cardFor(plan, key, cards = planCards(plan)) {
    if (!key.startsWith('reply:')) return cards.byKey.get(key) || null;
    const id = key.slice(6);
    const record = plan.messages.find(message => message.id === id);
    const home = [...cards.byKey.values()].find(card => card.rootId !== id && card.talk.some(message => message.id === id));
    if (!record?.fields?.ParentMessageID || !home || taskMessageId(record.fields.Content) || plan.links?.[id]) return null;
    return {
        key, kind: 'chat', planId: plan.id, name: nameOf(messageText(record)), text: messageText(record), senderName: record.fields.SenderName || 'Anonymous', messageId: id, rootId: id,
        taskId: null, task: null, parentTaskId: null, itemId: itemOf(record), done: false, guests: home.guests, shared: false,
        replyOf: record.fields.ParentMessageID, homeKey: home.key, talk: [record], replyCount: 0, subTasks: []
    };
}

/** A task and everything under it, parents first. */
export function taskFamily(tasks, taskId) {
    const children = subTasksByParent(tasks);
    const all = [];
    const add = id => { if (all.includes(id)) return; all.push(id); (children.get(id) || []).forEach(child => add(child.id)); };
    add(taskId);
    return all;
}

/** The orders to save so that `ids` come just before `beforeId`, or last. Only those that change. */
export function orderChanges(siblings, ids, beforeId = null) {
    const rest = siblings.filter(task => !ids.includes(task.id));
    const found = beforeId ? rest.findIndex(task => task.id === beforeId) : -1;
    const index = found < 0 ? rest.length : found;
    const result = [...rest.slice(0, index).map(task => task.id), ...ids, ...rest.slice(index).map(task => task.id)];
    if (result.length === siblings.length && siblings.every((task, n) => task.id === result[n])) return [];
    const before = index ? order(rest[index - 1]) : 0;
    const after = index < rest.length ? order(rest[index]) : Infinity;
    const known = new Map(siblings.map(task => [task.id, order(task)]));
    const fits = Number.isInteger(before) && (after === Infinity ? index === rest.length : after - before > ids.length);
    const wanted = fits ? ids.map((id, n) => [id, before + n + 1])
        : result.map((id, n) => [id, n + 1]);
    return wanted.filter(([id, value]) => known.get(id) !== value).map(([taskId, value]) => ({ taskId, order: value }));
}

/**
 * What dropping does, or null when it would change nothing or can't be done.
 * @param {Map<string, object>} plans the plans on the board
 * @param {{ planId: string, key: string }[]} items what is being dragged
 * @param {{ planId: string, under?: string, section?: 'tasks'|'chats', parent?: string|null, before?: string|null }} target
 *   on a card: `under` is its key; between cards: the section, the task it is inside of, and the task it goes before
 */
export function planDrop(plans, items, target) {
    const destination = plans.get(target.planId);
    if (!destination) return null;
    const inPlan = planId => planCards(plans.get(planId));
    let entries = items.map(({ planId, key }) => plans.has(planId) && cardFor(plans.get(planId), key, inPlan(planId))).filter(Boolean);
    const parentIn = plan => { const tasks = new Map(plan.tasks.map(task => [task.id, task])); return id => parentTaskId(tasks.get(id)); };
    // What is inside something else being dragged goes along with it.
    const picked = new Set(entries.map(entry => entry.key));
    entries = entries.filter(entry => (entry.replyOf ? !picked.has(entry.homeKey)
        : !entry.taskId || !entries.some(other => other.taskId && other !== entry && other.planId === entry.planId && isAbove(other.taskId, entry.taskId, parentIn(plans.get(entry.planId))))));
    if (!entries.length) return null;
    const parentOf = parentIn(destination);
    const op = { to: destination.id, toName: destination.name, under: null, merge: null, place: null, makeTasks: false, orders: [] };

    if (target.under) {
        const top = inPlan(destination.id).byKey.get(target.under);
        if (!top || entries.some(entry => entry.key === top.key || (entry.taskId && top.taskId && isAbove(entry.taskId, top.taskId, parentOf)))) return null;
        entries = entries.filter(entry => !(entry.planId === destination.id && (entry.replyOf ? entry.homeKey === top.key : entry.taskId && top.taskId && entry.parentTaskId === top.taskId)));
        op.under = top;
        op.merge = planMerge([top, ...entries], [top.key], {}, parentOf);
        if (!op.merge) return null;
    } else {
        const chats = entries.filter(entry => entry.kind === 'chat'), tasks = entries.filter(entry => entry.kind === 'task');
        op.makeTasks = target.section === 'tasks' && chats.length > 0;
        const parent = target.section === 'tasks' ? target.parent || null : null;
        if (parent && entries.some(entry => entry.taskId === parent || (entry.taskId && isAbove(entry.taskId, parent, parentOf)))) return null;
        op.place = { parent };
        if (!op.makeTasks) entries = entries.filter(entry => entry.kind === 'task' || entry.replyOf || entry.planId !== destination.id);
        const staying = tasks.every(entry => entry.planId === destination.id && (entry.parentTaskId || null) === parent);
        const siblings = [...destination.tasks].sort(byOrder).filter(task => (parent ? parentOf(task.id) === parent : inPlan(destination.id).tasks.some(card => card.taskId === task.id)));
        const ids = target.section === 'tasks' ? entries.map(entry => entry.taskId || `new:${entry.messageId}`) : tasks.filter(entry => entry.planId !== destination.id || entry.parentTaskId).map(entry => entry.taskId);
        op.orders = ids.length ? orderChanges(siblings, ids, target.section === 'tasks' ? target.before : null) : [];
        if (target.section === 'chats') entries = entries.filter(entry => entry.kind === 'chat' || ids.includes(entry.taskId));
        if (!entries.length || (staying && !op.orders.length && entries.every(entry => entry.kind === 'task'))) return null;
    }
    op.entries = entries.map(entry => ({ ...entry, crossing: entry.planId !== destination.id, takes: entry.taskId ? taskFamily(plans.get(entry.planId).tasks, entry.taskId) : [] }));
    // Replies are seen by everyone who sees the chat they are in.
    op.exposes = op.under?.guests ? op.entries.filter(entry => entry.kind === 'chat' && (entry.crossing || !entry.guests)).map(entry => entry.name) : [];
    return op;
}

const quoted = name => `“${name.length > 44 ? `${name.slice(0, 43).trim()}…` : name}”`;
const counted = entries => {
    const tasks = entries.filter(entry => entry.kind === 'task').length, chats = entries.length - tasks;
    return [chats && `${chats} ${chats === 1 ? 'chat' : 'chats'}`, tasks && `${tasks} ${tasks === 1 ? 'task' : 'tasks'}`].filter(Boolean).join(' and ');
};

/** What will happen, in a few words, while something is held over a place. */
export function dropHint(op) {
    const crossing = op.entries.some(entry => entry.crossing);
    const many = op.entries.length > 1;
    if (op.under) {
        const becomes = op.merge.becomeTasks.length ? ', which becomes a task' : '';
        return `${crossing ? `Move to ${op.toName}, under` : 'Put under'} ${quoted(op.under.name)}${becomes}`;
    }
    if (op.makeTasks) return `${crossing ? `Move to ${op.toName} and make` : 'Make'} ${many ? 'tasks' : 'it a task'}`;
    if (crossing) return `Move to ${op.toName}`;
    if (op.entries.every(entry => entry.replyOf)) return many ? 'Make these their own chats' : 'Make it its own chat';
    if (op.place.parent) return 'Move here';
    return op.entries.some(entry => entry.parentTaskId) ? (many ? 'Make these their own tasks' : 'Make it its own task') : 'Move here';
}

/** What happened, for the bar with Undo. */
export function dropDone(op) {
    const what = op.entries.length === 1 ? quoted(op.entries[0].name) : counted(op.entries);
    const crossing = op.entries.some(entry => entry.crossing);
    if (op.under) return `${crossing ? `Moved ${what} to ${op.toName}, under` : `Put ${what} under`} ${quoted(op.under.name)}.`;
    if (op.makeTasks) return `Made ${what} ${op.entries.length === 1 ? 'a task' : 'tasks'}${crossing ? ` in ${op.toName}` : ''}.`;
    return crossing ? `Moved ${what} to ${op.toName}.` : `Moved ${what}.`;
}

/** The plans as they are once a drop is saved, so the board shows it straight away. The ones given stay as they were. */
export function applyDrop(plans, op) {
    const next = new Map(plans);
    const open = id => {
        if (next.get(id) === plans.get(id)) { const plan = plans.get(id); next.set(id, { ...plan, messages: [...plan.messages], tasks: [...plan.tasks], links: { ...plan.links }, resolved: { ...plan.resolved } }); }
        return next.get(id);
    };
    if (!next.has(op.to)) return next;
    const destination = open(op.to);
    const change = (list, id, fields) => { const i = list.findIndex(record => record.id === id); if (i >= 0) list[i] = { ...list[i], fields: { ...list[i].fields, ...fields } }; };
    const moveMessages = (source, rootIds) => {
        const ids = new Set(rootIds);
        for (let size = -1; size !== ids.size;) { size = ids.size; for (const record of source.messages) if (ids.has(record.fields?.ParentMessageID)) ids.add(record.id); }
        destination.messages.push(...source.messages.filter(record => ids.has(record.id)).map(record => ({ ...record, fields: { ...record.fields, 'Item Link': undefined } })));
        source.messages = source.messages.filter(record => !ids.has(record.id));
        for (const id of ids) {
            if (source.links[id]) destination.links[id] = source.links[id];
            if (source.resolved[id]) destination.resolved[id] = source.resolved[id];
        }
    };
    const makeTask = (entry, status = 'pending') => {
        const id = `new:${entry.messageId}`;
        destination.tasks.push({ id, createdTime: new Date().toISOString(), fields: { Name: taskNameFor(entry.text) || 'Photo from the chat', Status: status, ProjectId: [op.to] } });
        destination.links[entry.messageId] = id;
        return id;
    };
    for (const entry of op.entries) {
        if (entry.replyOf) change(next.has(entry.planId) ? open(entry.planId).messages : [], entry.messageId, { ParentMessageID: null });
        if (!entry.crossing || !next.has(entry.planId)) continue;
        const source = open(entry.planId);
        if (entry.kind === 'chat') { moveMessages(source, [entry.messageId]); continue; }
        for (const id of entry.takes) {
            const task = source.tasks.find(each => each.id === id);
            if (!task) continue;
            const talk = getTaskDiscussion(source.messages, task, source.links);
            moveMessages(source, talk.messages.map(record => record.id));
            source.tasks = source.tasks.filter(each => each.id !== id);
            destination.tasks.push({ ...task, fields: { ...task.fields, ProjectId: [op.to], LinkedItem: [] } });
        }
    }
    const taskOf = new Map([...(op.under ? [op.under] : []), ...op.entries].filter(entry => entry.taskId).map(entry => [entry.key, entry.taskId]));
    if (op.merge) {
        for (const key of op.merge.becomeTasks) taskOf.set(key, makeTask(op.under));
        for (const key of op.merge.detach) change(destination.tasks, taskOf.get(key), { ParentTask: null });
        for (const key of op.merge.reopen) delete destination.resolved[key];
        for (const step of op.merge.steps) {
            const entry = op.entries.find(each => each.key === step.key);
            if (!entry) continue;
            if (step.do === 'sub-task') { change(destination.tasks, entry.taskId, { ParentTask: [taskOf.get(step.parent)] }); continue; }
            let root = op.under.kind === 'chat' ? op.under.messageId : op.under.rootId;
            if (!root) { // a task nobody has written about yet
                root = `new:root:${op.under.taskId}`;
                if (!destination.messages.some(record => record.id === root)) destination.messages.push({ id: root, fields: { Content: `[TASK:${op.under.taskId}] Task: ${op.under.name}` } });
            }
            change(destination.messages, entry.messageId, { ParentMessageID: root });
        }
    } else {
        for (const entry of op.entries) {
            const id = entry.taskId || (op.makeTasks ? makeTask(entry, entry.done ? 'completed' : 'pending') : null);
            if (id) change(destination.tasks, id, { ParentTask: op.place.parent ? [op.place.parent] : null });
        }
        for (const { taskId, order: value } of op.orders) change(destination.tasks, taskId, { Order: value });
    }
    return next;
}

/** Cards that say what was searched for, themselves or in what is under them. */
export function matchesSearch(card, text, people = () => []) {
    const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const said = [card.name, card.text, card.senderName, ...people(card), ...card.talk.map(record => `${record.fields.SenderName || ''} ${messageText(record)}`)].join(' ').toLowerCase();
    return words.every(word => said.includes(word)) || card.subTasks.some(each => matchesSearch(each, text, people));
}

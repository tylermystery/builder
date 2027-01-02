// The rules for organizing chats and tasks, without the page: what merging does, a parent's progress,
// and what the Organize sheet asks for. The screens are in components/chat/.
//
// An entry is a chat or a task someone picked:
//   { key, kind: 'chat' | 'task', name, messageId, taskId, parentTaskId, done, guests, shared }
// messageId is the chat's first message, or the one a task was made from (null when there is none).
import { isDueTime } from './dueTime.mjs';

export const MOST_PICKED = 50;

/** What a chat is called once it is a task: its first line, at most 100 characters. */
export function taskNameFor(text) {
    const name = String(text || '').split('\n').map(line => line.trim()).find(Boolean) || '';
    return name.length > 100 ? `${name.slice(0, 97).trim()}...` : name;
}

const dayText = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** The quick choices for a due date, in the person's own time zone. */
export function quickDates(now = new Date()) {
    const inDays = days => dayText(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
    const toFriday = ((5 - now.getDay()) + 7) % 7;
    return [
        { label: 'Today', value: inDays(0) },
        { label: 'Tomorrow', value: inDays(1) },
        ...(toFriday > 1 ? [{ label: 'Friday', value: inDays(toFriday) }] : []),
        { label: 'In a week', value: inDays(7) }
    ];
}

// ===== Sub-tasks =====

export const parentTaskId = task => [].concat(task?.fields?.ParentTask || [])[0] || null;
const isDone = task => ['completed', 'archived'].includes(task?.fields?.Status);

/** Whether `taskId` is somewhere above `childId`. Parents that go round in a circle are survived. */
export function isAbove(taskId, childId, parentOf) {
    const seen = new Set();
    for (let id = parentOf(childId); id && !seen.has(id); id = parentOf(id)) {
        if (id === taskId) return true;
        seen.add(id);
    }
    return false;
}

/** Map of task id → its sub-tasks, for the tasks given. One that is its own parent's parent counts as having none. */
export function subTasksByParent(tasks) {
    const byId = new Map(tasks.map(task => [task.id, task]));
    const parentOf = id => { const parent = parentTaskId(byId.get(id)); return byId.has(parent) ? parent : null; };
    const children = new Map();
    for (const task of tasks) {
        const parent = parentOf(task.id);
        if (!parent || parent === task.id || isAbove(task.id, task.id, parentOf)) continue;
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(task);
    }
    return children;
}

/** { done, total } of a task's sub-tasks, or null without any. Archived ones count only when nothing else is left. */
export function subTaskProgress(subTasks) {
    if (!subTasks?.length) return null;
    const counted = subTasks.filter(task => task.fields?.Status !== 'archived');
    const list = counted.length ? counted : subTasks;
    return { done: list.filter(isDone).length, total: list.length };
}

/**
 * Which tasks a list shows inside another's card. An unfinished sub-task of a finished task is shown
 * by itself, so hiding what is done never hides something still to do.
 * @returns {Map<string, object[]>} parent id → the sub-tasks shown under it
 */
export function nestedTasks(tasks) {
    const byId = new Map(tasks.map(task => [task.id, task]));
    const nested = new Map();
    for (const [parent, children] of subTasksByParent(tasks)) {
        const shown = children.filter(child => isDone(child) || !isDone(byId.get(parent)));
        if (shown.length) nested.set(parent, shown);
    }
    return nested;
}

// ===== Merging =====

/**
 * What merging does. Tasks become sub-tasks and keep their own status, date and people. Chats become
 * replies. A chat that gets a task under it becomes a task itself, since only tasks have sub-tasks.
 *
 * @param {object[]} entries what was picked
 * @param {string[]} parents keys of the entries that stay on top
 * @param {Object<string, string>} under which parent each of the others goes under; the first when it isn't said
 * @param {(taskId: string) => string|null} parentOf a task's parent as it is now
 * @returns {{ steps: object[], becomeTasks: string[], detach: string[], reopen: string[] } | null} null when there is nothing to merge
 *   steps: { do: 'sub-task' | 'reply', key, parent }; detach: parents that were under something going under them
 */
export function planMerge(entries, parents, under = {}, parentOf = () => null) {
    const byKey = new Map(entries.map(entry => [entry.key, entry]));
    const tops = [...new Set(parents)].filter(key => byKey.has(key));
    const rest = entries.filter(entry => !tops.includes(entry.key));
    if (!tops.length || !rest.length) return null;
    const steps = rest.map(entry => ({
        do: entry.kind === 'task' ? 'sub-task' : 'reply', key: entry.key,
        parent: tops.includes(under[entry.key]) ? under[entry.key] : tops[0]
    }));
    const becomeTasks = tops.filter(key => byKey.get(key).kind === 'chat' && steps.some(step => step.parent === key && step.do === 'sub-task'));
    const goingUnder = new Map(steps.filter(step => step.do === 'sub-task').map(step => [byKey.get(step.key).taskId, byKey.get(step.parent).taskId || step.parent]));
    const after = id => goingUnder.get(id) || parentOf(id);
    const detach = tops.filter(key => byKey.get(key).kind === 'task' && isAbove(byKey.get(key).taskId, byKey.get(key).taskId, after));
    // A resolved chat that gets an unfinished one under it would hide it.
    const reopen = tops.filter(key => byKey.get(key).kind === 'chat' && byKey.get(key).done && !becomeTasks.includes(key)
        && steps.some(step => step.parent === key && !byKey.get(step.key).done));
    return { steps, becomeTasks, detach, reopen };
}

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the merge will do, in a sentence, and what to know before doing it. */
export function describeMerge(entries, plan) {
    if (!plan) return { text: '', notes: [] };
    const byKey = new Map(entries.map(entry => [entry.key, entry]));
    const quoted = key => `“${byKey.get(key).name}”`;
    const tasks = plan.steps.filter(step => step.do === 'sub-task').length;
    const replies = plan.steps.length - tasks;
    const parts = [tasks && `${count(tasks, 'task becomes a sub-task', 'tasks become sub-tasks')}`, replies && `${count(replies, 'chat becomes a reply', 'chats become replies')}`];
    const notes = [];
    for (const key of plan.becomeTasks) notes.push(`${quoted(key)} becomes a task, so it can have sub-tasks.`);
    for (const key of plan.reopen) notes.push(`${quoted(key)} opens again.`);
    const seen = [...new Set(plan.steps.filter(step => step.do === 'reply' && byKey.get(step.parent).guests && !byKey.get(step.key).guests).map(step => step.parent))];
    for (const key of seen) notes.push(`Guests can see ${quoted(key)}, so they will see what goes under it.`);
    if (plan.steps.some(step => step.do === 'reply' && byKey.get(step.key).shared)) notes.push('What was shared with the community stays there.');
    return { text: `${parts.filter(Boolean).join(' and ')}.`, notes };
}

// ===== The Organize sheet =====

const STATUSES = ['pending', 'in_progress', 'blocked', 'completed'];

/** The task fields someone chose, ready to save. Only what was touched, so the rest of a task stays as it is. */
export function chosenTaskFields(choices, touched) {
    const fields = {};
    if (touched.has('status') && STATUSES.includes(choices.status)) fields.Status = choices.status;
    if (touched.has('due')) fields.DueDate = /^\d{4}-\d{2}-\d{2}$/.test(choices.due || '') ? choices.due : null;
    // A new date keeps each task's time, so the time is only saved when it was chosen too.
    if (touched.has('time')) fields.DueTime = isDueTime(choices.time) ? choices.time : null;
    if (touched.has('priority')) fields.Priority = ['high', 'medium', 'low'].includes(choices.priority) ? choices.priority : null;
    return fields;
}

/** Whether everything picked has the same value, to start the sheet from. */
export function sameValue(values) {
    return values.length && values.every(value => value === values[0]) ? values[0] : undefined;
}

// What people are saying about a thing, as a list: an item's chats and tasks, or the
// replies under a chat. Used by the reactions sheet and the item detail view.
// Each entry: { kind, id, author, text, at (its last activity), done?, task? }, where kind + id name a
// collab target, so an entry has the same summary and sheet as everything else.
import { state, getRecordById } from '../../state.js';
import { communityCommentsForRecord } from '../publicCatalog.js';
import {
    getMessageTask, getPlanReplies, getTaskItemIds, getTaskThread, getTaskThreadRoots, isThreadResolved, planMessagesForItem
} from '../../utils/openConversations.js';
import { isTaskRoot, taskMessageText } from '../../utils/taskDiscussion.js';

const finished = (task) => ['completed', 'archived'].includes(task.fields?.Status);
const newestFirst = (a, b) => String(b.at || '').localeCompare(String(a.at || ''));

export const messageText = (record) => taskMessageText(record.fields?.Content || '').replace(/^\[IDEA\]\s*/, '');

function messageEntry(record) {
    return {
        kind: 'message', id: record.id, author: record.fields.SenderName || 'Anonymous',
        text: messageText(record), at: record.fields.Timestamp || record.createdTime, task: getMessageTask(record.id)
    };
}

const communityEntry = (recordId, comment) => ({ kind: 'ccomment', id: `${recordId}::${comment.id}`, author: comment.author, text: comment.text, at: comment.at, done: false, community: true });

/** Chats, tasks and community comments about an item: open ones first, then the latest active. */
export function itemConversations(recordId) {
    const tasks = (state.tasks?.byProject?.get(state.session?.id) || []).map(t => state.tasks.all.get(t.id) || t);
    const { roots, itemIdsByTask } = getTaskThreadRoots();
    const messages = planMessagesForItem(recordId);
    const listed = new Set();
    const entries = [];
    for (const record of messages) {
        if (record.fields.ParentMessageID || isTaskRoot(record.fields.Content || '')) continue;
        const entry = messageEntry(record);
        if (entry.task) listed.add(entry.task.id);
        else if (roots.has(record.id)) continue; // one of its replies became the task, listed below
        const latest = getPlanReplies(record.id).at(-1);
        if (latest) entry.at = latest.fields?.Timestamp || latest.createdTime;
        entries.push({ ...entry, done: entry.task ? finished(entry.task) : isThreadResolved(record.id) });
    }
    for (const task of tasks) {
        if (listed.has(task.id) || !getTaskItemIds(task, itemIdsByTask).has(recordId)) continue;
        const { messages: thread } = getTaskThread(task);
        const latest = thread.at(-1);
        entries.push({ kind: 'task', id: task.id, task, text: '', at: latest?.fields?.Timestamp || latest?.createdTime || task.createdTime, done: finished(task) });
    }
    const here = new Set(messages.map(m => m.id));
    for (const comment of communityCommentsForRecord(getRecordById(recordId))) {
        if (comment.parentId != null || here.has(comment.linkedMessageId)) continue;
        entries.push(communityEntry(recordId, comment));
    }
    return entries.sort((a, b) => a.done - b.done || newestFirst(a, b));
}

/** The replies under a message, oldest first. */
export function messageReplies(id) {
    return getPlanReplies(id).filter(r => !r.fields?.IsDeleted).map(messageEntry);
}

/** The replies under a community comment, oldest first. */
export function commentReplies(id) {
    const at = String(id).lastIndexOf('::');
    const recordId = String(id).slice(0, at);
    const commentId = Number(String(id).slice(at + 2));
    return communityCommentsForRecord(getRecordById(recordId)).filter(c => c.parentId === commentId).map(c => communityEntry(recordId, c));
}

// Pure helpers for moving one chat (with its replies) to another plan.
import { taskMessageId } from '../../../utils/taskDiscussion.js';

const itemPrefix = /^\[PLAN_COMMENT:item:[^\]]+\]\s*/;

export class ChatMoveError extends Error {}

/** The chat and every reply under it, or a ChatMoveError saying why it can't be moved. */
export function selectChatThread(records, { messageId, sourcePlanId, links = {} }) {
    const byId = new Map(records.map(record => [record.id, record]));
    const root = byId.get(messageId);
    if (!root?.fields?.SessionID?.includes(sourcePlanId) || root.fields.IsDeleted || root.fields.SenderID === 'system') {
        throw new ChatMoveError('This chat is no longer in the plan. Reload and try again.');
    }
    if (root.fields.ParentMessageID) throw new ChatMoveError('Replies move with their chat. Move the chat they belong to.');
    const thread = new Map([[root.id, root]]);
    let size;
    do {
        size = thread.size;
        for (const record of records) if (thread.has(record.fields?.ParentMessageID)) thread.set(record.id, record);
    } while (thread.size > size);
    for (const record of thread.values()) {
        if (links[record.id] || taskMessageId(record.fields.Content || '')) {
            throw new ChatMoveError('Part of this chat is a task. Open the task and use Organize to move them together.');
        }
        if (record.fields.SessionID?.length !== 1 || record.fields.SessionID[0] !== sourcePlanId) {
            throw new ChatMoveError('Part of this chat is shared with another plan, so it can’t be moved.');
        }
    }
    return [...thread.values()];
}

/** What to save on each message, and what to put back if the move fails. The item stays in the old plan, so its link is cleared. */
export function chatMoveUpdates(thread, destinationPlanId) {
    return thread.map(({ id, fields }) => {
        const before = { SessionID: fields.SessionID };
        const after = { SessionID: [destinationPlanId] };
        if (fields['Item Link']?.length) {
            before['Item Link'] = fields['Item Link'];
            after['Item Link'] = [];
        }
        if (itemPrefix.test(fields.Content || '')) {
            before.Content = fields.Content;
            after.Content = fields.Content.replace(itemPrefix, '');
        }
        return { id, before, after };
    });
}

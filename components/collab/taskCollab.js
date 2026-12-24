// Tasks as collab targets. A task made from a chat is that chat: the same reactions,
// the same replies. A task that wasn't gets its own thread the first time someone
// reacts or replies, so there is always one place where they are kept.
import { state } from '../../state.js';
import { planText } from '../../utils/planWording.js';
import * as api from '../../api.js';
import { createTaskRoot, isTaskRoot } from '../../utils/taskDiscussion.js';
import { getTaskInProject } from '../../utils/projectTasks.js';
import { addPlanMessage, getTaskThread } from '../../utils/openConversations.js';
import { isPlanReadOnly } from '../../utils/planAccess.js';
import { getCollabAdapter, registerCollabKind } from './collabControl.js';
import { messageReplies } from './conversationList.js';
import { openTask } from './taskCard.js';

const taskById = (id) => getTaskInProject(id, state.session?.id);
const threadOf = (id) => { const task = taskById(id); return task ? getTaskThread(task) : null; };
const rootId = (id) => threadOf(id)?.root?.id || null;

export function registerTaskCollab(getUser) {
    const message = () => getCollabAdapter('message');
    registerCollabKind('task', {
        title: (id) => taskById(id)?.fields?.Name || 'this task',
        excerpt: (id) => {
            const root = threadOf(id)?.root;
            return root && !isTaskRoot(root.fields?.Content || '') ? message().excerpt(root.id) : '';
        },
        sources: (id) => {
            const root = rootId(id);
            return root ? message().sources(root) : [{ scope: 'plan', label: planText('in this {plan}'), icon: '👥', map: new Map() }];
        },
        scopes: (id) => (taskById(id) && getUser()?.id && !isPlanReadOnly() ? ['plan'] : []),
        mine: (id) => { const root = rootId(id); return root ? message().mine(root) : new Set(); },
        selfId: () => getUser()?.id || null,
        toggle: async (id, scope, emoji) => {
            const task = taskById(id);
            const user = getUser();
            if (!task || !user?.id) return null;
            let root = rootId(id);
            if (!root) {
                const record = await createTaskRoot(api, task, state.session.id, user);
                addPlanMessage(record);
                root = record.id;
                window.dispatchEvent(new CustomEvent('task-discussion-updated'));
            }
            return message().toggle(root, scope, emoji);
        },
        openCount: (id) => threadOf(id)?.replyCount || 0,
        conversations: (id) => { const root = rootId(id); return root ? messageReplies(root) : []; },
        openConversation: (id) => openTask(id, { replies: true })
    });
}

import { EMOJI_REACTIONS } from '../config.js';
import { planText } from '../utils/planWording.js';
import { state } from '../state.js';
import * as api from '../api.js';
import { markReadOnScreen } from './notifications/readOnScreen.js';
import { createTaskRoot, getTaskDiscussion, messageReactions, taskMessageText } from '../utils/taskDiscussion.js';

// The scored collab set, everywhere.
const QUICK_REACTIONS = EMOJI_REACTIONS;

/**
 * Mount independently of the task form so posting a reply never submits task edits.
 * `view` connects the replies to the rest of the app (the panel shows the same ones):
 *   summaryHTML(messageId, title) -> the message's reactions and replies summary
 *   contentHTML(text)             -> a message's text as safe HTML, with its links and photos
 *   openReactions(messageId)      -> every reaction to a message
 *   subscribe(fn)                 -> calls fn(records) when they change elsewhere; returns a stop function
 *   readOnly()                    -> whether replies and reactions are view-only
 * `onChange(change)` receives { reactions, id } or { message } after something is saved here;
 * `started` marks the message that opens the thread, with the reply or reaction still to come.
 */
export function mountTaskDiscussion(container, task, sessionId, getUser, onChange, view = {}) {
    let records = [];
    let discussion;
    let replyTo = null;
    let busy = false;
    let disposed = false;
    let loading = false;
    const active = () => !disposed && container.isConnected && state.session.id === sessionId;
    let unsubscribe = null;
    const cleanup = () => { disposed = true; unsubscribe?.(); };
    const canWrite = () => !!getUser()?.id && !view.readOnly?.();
    const signature = (list) => JSON.stringify(list.map(r => [r.id, r.fields]));
    let drawn = '';
    const element = (tag, text, className) => {
        const el = document.createElement(tag);
        if (text != null) el.textContent = text;
        if (className) el.className = className;
        return el;
    };
    container.appendChild(element('h4', 'Discussion'));
    const summary = element('p', 'Loading discussion…', 'task-discussion-summary');
    summary.setAttribute('aria-live', 'polite');
    const list = element('div', null, 'task-discussion-messages');
    const status = element('p', '', 'task-discussion-status');
    status.setAttribute('role', 'status');
    const retry = element('button', 'Retry');
    retry.type = 'button';
    retry.hidden = true;
    retry.addEventListener('click', () => load());
    const composer = element('form', null, 'task-discussion-composer');
    const target = element('span', 'Reply to task discussion');
    const cancel = element('button', 'Cancel reply');
    cancel.type = 'button';
    cancel.hidden = true;
    const input = element('textarea');
    input.rows = 2;
    input.placeholder = 'Add a reply…';
    input.setAttribute('aria-label', 'Reply to task discussion');
    input.required = true;
    const send = element('button', 'Send reply');
    send.type = 'submit';
    composer.append(target, cancel, input, send);
    container.append(summary, list, status, retry, composer);

    function resetTarget() {
        replyTo = null;
        target.textContent = 'Reply to task discussion';
        cancel.hidden = true;
    }
    cancel.addEventListener('click', resetTarget);
    function updateDisabled() {
        const disabled = busy || loading || !discussion || !canWrite() || !active();
        container.querySelectorAll('button, textarea').forEach(el => {
            if (el !== retry) el.disabled = disabled;
        });
    }
    function render() {
        discussion = getTaskDiscussion(records, task, state.eventDetails.combined.get('_commentTaskLinks') || {});
        drawn = signature(discussion.messages);
        summary.textContent = `${discussion.replyCount} ${discussion.replyCount === 1 ? 'reply' : 'replies'}`;
        list.replaceChildren();
        if (!discussion.messages.length) list.appendChild(element('p', 'No discussion yet. Add a reply or reaction to start.', 'task-discussion-empty'));
        for (const record of discussion.messages) {
            const fields = record.fields || {};
            const article = element('article', null, 'task-discussion-message');
            article.dataset.messageId = record.id;
            const author = fields.SenderName || 'Anonymous';
            article.appendChild(element('strong', author));
            if (view.summaryHTML && !fields.IsDeleted) {
                const collab = element('span', null, 'task-discussion-collab');
                collab.innerHTML = view.summaryHTML(record.id, `${author}'s message`);
                article.appendChild(collab);
            }
            if (fields.Timestamp || record.createdTime) {
                const date = new Date(fields.Timestamp || record.createdTime);
                if (!Number.isNaN(date.getTime())) article.appendChild(element('time', date.toLocaleString()));
            }
            const parent = records.find(item => item.id === fields.ParentMessageID);
            if (parent) article.appendChild(element('small', `Reply to ${parent.fields?.SenderName || 'Anonymous'}`));
            const text = element('p', fields.IsDeleted ? 'This message was deleted.' : taskMessageText(fields.Content || ''));
            // Photos and links as in the chat, since a chat that became a task is only shown here.
            if (view.contentHTML && !fields.IsDeleted) text.innerHTML = view.contentHTML(text.textContent);
            article.appendChild(text);
            if (!fields.IsDeleted) {
                const actions = element('div', null, 'task-discussion-reactions');
                addReactions(actions, record);
                const reply = element('button', 'Reply', 'task-discussion-reply');
                reply.type = 'button';
                reply.addEventListener('click', () => {
                    replyTo = record.id;
                    target.textContent = `Replying to ${author}`;
                    cancel.hidden = false;
                    input.focus();
                });
                actions.appendChild(reply);
                article.appendChild(actions);
            }
            list.appendChild(article);
        }
        status.textContent = !getUser()?.id ? 'Sign in to reply or react.' : canWrite() ? '' : planText('You can view this {plan} but not reply or react.');
        updateDisabled();
        watchReading();
    }
    /** What others wrote here counts as read once it has been on the screen. */
    function watchReading() {
        const known = new Map(discussion.messages.map(record => [record.id, record]));
        markReadOnScreen(list, [...list.children].filter(el => known.has(el.dataset.messageId)).map(el => {
            const record = known.get(el.dataset.messageId);
            let root = record;
            for (let hops = 0; known.has(root.fields?.ParentMessageID) && hops < 50; hops++) root = known.get(root.fields.ParentMessageID);
            return { el: el.firstElementChild, planId: sessionId, chatId: root.id, at: record.createdTime || record.fields?.Timestamp, own: record.fields?.SenderID === getUser()?.id };
        }).filter(({ own, at }) => !own && at));
    }
    function addReactions(parent, record) {
        const reactions = messageReactions(record?.fields?.Reactions);
        const activeEmojis = Object.keys(reactions).filter(emoji => (reactions[emoji] || []).length > 0);

        // Active reaction pills (only emojis with at least 1 reaction)
        for (const emoji of activeEmojis) {
            const users = reactions[emoji] || [];
            const selected = users.includes(getUser()?.id);
            const button = element('button', `${emoji} ${users.length}`, 'task-discussion-reaction-pill');
            button.type = 'button';
            button.setAttribute('aria-label', `${selected ? 'Remove' : 'Add'} ${emoji} reaction (${users.length})`);
            button.setAttribute('aria-pressed', String(selected));
            button.addEventListener('click', () => mutate(async user => {
                const root = record || await ensureRoot(user);
                const result = await api.toggleMessageReaction(root.id, user.id, emoji, !selected);
                if (result === null) throw new Error('Unable to save reaction. Please retry.');
                root.fields.Reactions = result;
                return { id: root.id, reactions: result };
            }));
            parent.appendChild(button);
        }

        // "+😀" reaction picker toggle button
        const addBtn = element('button', '+😀', 'task-discussion-add-reaction-btn');
        addBtn.type = 'button';
        addBtn.setAttribute('aria-label', 'Add reaction');
        addBtn.title = 'Add reaction';

        const picker = element('div', null, 'task-discussion-picker');
        picker.hidden = true;

        for (const emoji of QUICK_REACTIONS) {
            const users = reactions[emoji] || [];
            const selected = users.includes(getUser()?.id);
            const pickBtn = element('button', emoji, 'task-discussion-pick-btn');
            pickBtn.type = 'button';
            pickBtn.setAttribute('aria-label', `${selected ? 'Remove' : 'Add'} ${emoji} reaction (${users.length})`);
            pickBtn.setAttribute('aria-pressed', String(selected));
            pickBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                picker.hidden = true;
                mutate(async user => {
                    const root = record || await ensureRoot(user);
                    const result = await api.toggleMessageReaction(root.id, user.id, emoji, !selected);
                    if (result === null) throw new Error('Unable to save reaction. Please retry.');
                    root.fields.Reactions = result;
                    return { id: root.id, reactions: result };
                });
            });
            picker.appendChild(pickBtn);
        }
        if (view.openReactions && record) {
            const more = element('button', '+', 'task-discussion-pick-btn');
            more.type = 'button';
            more.setAttribute('aria-label', 'More reactions');
            more.setAttribute('aria-haspopup', 'dialog');
            more.addEventListener('click', () => { picker.hidden = true; view.openReactions(record.id); });
            picker.appendChild(more);
        }

        addBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            picker.hidden = !picker.hidden;
        });

        parent.appendChild(addBtn);
        parent.appendChild(picker);
    }
    async function ensureRoot(user) {
        const root = discussion.roots.find(record => !record.fields?.IsDeleted);
        if (root) return root;
        const record = await createTaskRoot(api, task, sessionId, user);
        records.push(record);
        onChange?.({ message: record, started: true });
        discussion = getTaskDiscussion(records, task, state.eventDetails.combined.get('_commentTaskLinks') || {});
        return record;
    }
    async function mutate(operation) {
        const user = getUser();
        if (busy || loading || !discussion || !active() || !user?.id) return;
        busy = true;
        status.textContent = '';
        updateDisabled();
        try {
            const change = await operation(user);
            if (active()) render();
            onChange?.(change);
        } catch (error) {
            if (active()) status.textContent = error.message || 'Unable to save discussion. Please retry.';
        } finally {
            busy = false;
            if (active()) updateDisabled();
        }
    }
    composer.addEventListener('submit', event => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        mutate(async user => {
            const root = replyTo ? records.find(record => record.id === replyTo) : await ensureRoot(user);
            if (!active()) return;
            const result = await api.postReplyMessage(root.id, sessionId, task.fields?.LinkedItem?.[0] || null,
                user.id, user.name || 'Anonymous', text);
            if (!result?.id) throw new Error('Unable to send reply. Your text is preserved; please retry.');
            records.push(result);
            if (active()) { input.value = ''; resetTarget(); }
            return { message: result };
        });
    });
    async function load() {
        if (loading || !active()) return;
        loading = true;
        retry.hidden = true;
        status.textContent = '';
        updateDisabled();
        try {
            const result = await api.fetchChatMessages(sessionId, { throwOnError: true });
            if (!active()) return;
            records = result;
            render();
        } catch {
            if (active()) {
                summary.textContent = 'Discussion unavailable';
                status.textContent = 'Unable to load replies and reactions.';
                retry.hidden = false;
            }
        } finally {
            loading = false;
            if (active()) updateDisabled();
        }
    }
    // The same replies changed somewhere else (the reactions sheet, the panel, a collaborator).
    let waiting = null;
    const follow = latest => {
        clearTimeout(waiting);
        if (busy || loading || !discussion || !active()) return;
        const next = getTaskDiscussion(latest, task, state.eventDetails.combined.get('_commentTaskLinks') || {});
        if (signature(next.messages) === drawn) return;
        // Not while a reaction is being picked.
        if (list.querySelector('.task-discussion-picker:not([hidden])')) { waiting = setTimeout(follow, 500, latest); return; }
        records = latest;
        const focused = document.activeElement;
        const at = list.contains(focused) && [...list.querySelectorAll('button, [tabindex]')].indexOf(focused);
        render();
        if (typeof at === 'number' && at >= 0) list.querySelectorAll('button, [tabindex]')[at]?.focus({ preventScroll: true });
    };
    unsubscribe = view.subscribe?.(follow);
    load();
    return cleanup;
}

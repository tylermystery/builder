// Updates: everything in all of someone's plans that they haven't read, by plan, with what is aimed at them
// first; it follows along while it is open. Here they can go to a message, answer it, or mark it read.
// Data: /api/updates, utils/chatNews.js and their private messages.
import { state } from '../../state.js';
import { planText } from '../../utils/planWording.js';
import { loadChatNews, mayBeNew, newsTotals, readChats, readEverything } from '../../utils/chatNews.js';
import { getPrivateConversations, loadPrivateMessages, markPrivateRead } from '../../utils/directMessages.js';
import { notificationsRequest } from '../../utils/notificationState.js';
import { goToMessage, messageLink } from './openNotifications.js';

const LOOK_AGAIN_MS = 1500, LEAST_GAP_MS = 8000;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const many = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const ago = at => {
    const minutes = Math.max(0, Math.round((Date.now() - Date.parse(at)) / 60000));
    if (minutes < 60) return minutes < 2 ? 'just now' : `${minutes} min ago`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
    return minutes < 10080 ? `${many(Math.floor(minutes / 1440), 'day')} ago` : new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
const historyLink = planId => `/?${new URLSearchParams({ session: planId, chat: 'history' })}`;
const VIEWS = { new: 'New', you: 'For you', all: 'All' };
const isForYou = chat => !chat.read && (chat.urgent || chat.mentioned);

export function openUpdates({ trigger = document.activeElement } = {}) {
    if (document.getElementById('plan-updates')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'plan-updates';
    dialog.className = 'notices-window updates-window';
    dialog.setAttribute('aria-labelledby', 'updates-title');
    dialog.innerHTML = `<header><h2 id="updates-title">Updates</h2><button type="button" class="notices-link" data-open-notifications>🔔 Settings</button><button type="button" class="notices-x" data-close aria-label="Close">&times;</button></header>
        <div class="updates-bar"><div class="updates-views" role="group" aria-label="Which updates">${Object.entries(VIEWS).map(([key, name]) => `<button type="button" data-view="${key}" aria-pressed="${key === 'new'}">${name}<span></span></button>`).join('')}</div><button type="button" class="notices-link" data-read-all hidden>Mark all read</button></div>
        <div class="notices-body" aria-busy="true"><p>Looking through your ${esc(planText('{plans}'))}…</p></div><p class="notices-status" role="status"></p>`;
    const body = dialog.querySelector('.notices-body'), status = dialog.querySelector('.notices-status'), readAll = dialog.querySelector('[data-read-all]');
    let data = null, view = 'new', asked = 0, lastLook = 0, soon = null, drawLater = false;

    const chatRow = (plan, chat) => {
        const target = chat.first || chat.last.id;
        return `<article class="update-row${isForYou(chat) ? ' is-for-you' : ''}${chat.read ? ' is-read' : ''}" data-chat="${esc(chat.id)}"><a class="update-main" href="${esc(messageLink(plan.id, target))}" data-go="${esc(target)}">
            ${chat.urgent ? '<b class="notice-tag is-urgent">Urgent</b>' : ''}${chat.mentioned ? '<b class="notice-tag">Mentions you</b>' : ''}${chat.about ? `<small class="update-about">In “${esc(chat.about)}”</small>` : ''}
            <span><strong>${esc(chat.last.from)}:</strong> ${esc(chat.last.text)}</span><small>${chat.count > 1 ? `${chat.count} new · ` : ''}${esc(ago(chat.last.at))}</small></a>
            <div class="update-acts"><button type="button" class="notices-link" data-reply aria-label="Reply to ${esc(chat.last.from)} in ${esc(plan.name)}">Reply</button>${chat.read ? '' : `<button type="button" class="notices-link" data-read-chat aria-label="Mark ${esc(chat.last.from)}’s message read">Mark read</button>`}</div></article>`;
    };
    const planBox = plan => `<section class="update-plan" data-plan="${esc(plan.id)}"><div class="update-plan-head"><h3><a href="${esc(messageLink(plan.id))}">${esc(plan.name)}</a>${plan.chatCount ? ` <span class="updates-count${plan.forYou ? ' is-for-you' : ''}">${plan.chatCount}<span class="visually-hidden"> new</span></span>` : ''}</h3>${view !== 'you' && (plan.chatCount || plan.changes.length) ? `<button type="button" class="notices-link" data-read="${esc(plan.id)}" aria-label="Mark all of ${esc(plan.name)} read">Mark all read</button>` : ''}</div>
        ${plan.chats.map(chat => chatRow(plan, chat)).join('')}${view !== 'you' && plan.moreChats ? `<a class="update-more" href="${esc(messageLink(plan.id))}">${many(plan.moreChats, 'more chat')}</a>` : ''}
        ${view !== 'you' && plan.changes.length ? `<details${plan.chats.length ? '' : ' open'}><summary>${many(plan.changeCount, 'change')}</summary><ul>${plan.changes.map(change => `<li><strong>${esc(change.by)}:</strong> ${esc(change.text)} <small>${esc(ago(change.at))}</small></li>`).join('')}</ul>${plan.changeCount > plan.changes.length ? `<a class="update-more" href="${esc(historyLink(plan.id))}">All changes</a>` : ''}</details>` : ''}</section>`;
    const letterRow = ({ id, name, unread, last }) => `<article class="update-row${unread ? ' is-for-you' : ' is-read'}"><a class="update-main" href="/?chat=private"><span><strong>${esc(name)}:</strong> ${esc(last?.text || '')}</span><small>${unread ? many(unread, 'new message') : esc(last?.at ? ago(last.at) : '')}</small></a>${unread ? `<div class="update-acts"><button type="button" class="notices-link" data-read-letter="${esc(id)}" aria-label="Mark ${esc(name)}’s messages read">Mark read</button></div>` : ''}</article>`;

    function draw() {
        // Not while an answer is being written.
        if (body.querySelector('form')) { drawLater = true; return; }
        drawLater = false;
        const letters = getPrivateConversations().filter(({ unread, last }) => unread || (view === 'all' && last)).slice(0, 20);
        const plans = view === 'you' ? data.plans.map(plan => ({ ...plan, chats: plan.chats.filter(isForYou), chatCount: 0 })).filter(plan => plan.chats.length)
            : view === 'new' ? data.plans.map(plan => ({ ...plan, chats: plan.chats.filter(chat => !chat.read) })).filter(plan => plan.chats.length || plan.changes.length) : data.plans;
        const unreadLetters = letters.filter(({ unread }) => unread).length;
        const sum = key => data.plans.reduce((total, plan) => total + plan[key], 0);
        const counts = { new: sum('chatCount') + unreadLetters, you: sum('forYou') + unreadLetters };
        for (const button of dialog.querySelectorAll('[data-view]')) {
            button.setAttribute('aria-pressed', String(button.dataset.view === view));
            button.querySelector('span').textContent = counts[button.dataset.view] ? ` ${counts[button.dataset.view]}` : '';
        }
        readAll.hidden = view === 'you' || !data.plans.some(plan => plan.chatCount || plan.changes.length);
        const focused = body.contains(document.activeElement) ? document.activeElement.closest('[data-chat]')?.dataset.chat : null;
        const top = body.scrollTop;
        const none = view === 'you' ? 'Nothing is waiting for you. Mentions, urgent and private messages will be listed here.'
            : view === 'all' ? `No chats in your ${planText('{plans}')} in the last two weeks.` : `You’re all caught up. New chats and changes in your ${planText('{plans}')} will be listed here.`;
        body.innerHTML = !plans.length && !letters.length ? `<p class="updates-none">${esc(none)}</p>`
            : `${letters.length ? `<section class="update-plan"><div class="update-plan-head"><h3>🔒 Private messages</h3></div>${letters.map(letterRow).join('')}</section>` : ''}${plans.map(planBox).join('')}`;
        body.removeAttribute('aria-busy');
        body.scrollTop = top;
        if (focused) body.querySelector(`[data-chat="${CSS.escape(focused)}"] a`)?.focus({ preventScroll: true });
    }

    async function load() {
        clearTimeout(soon);
        soon = null;
        lastLook = Date.now();
        const ask = ++asked, wanted = view;
        const [answer] = await Promise.all([
            fetch(`/api/updates${wanted === 'all' ? '?all=1' : ''}`, { headers: { Authorization: `Bearer ${localStorage.getItem('jwt')}` } }).then(async response => ({ ok: response.ok, data: await response.json().catch(() => null) })).catch(() => ({})),
            loadPrivateMessages().catch(() => {})
        ]);
        if (!dialog.isConnected || ask !== asked) return;
        if (!answer.ok || !answer.data) {
            if (data && wanted !== 'all') return; // what is shown stays
            body.innerHTML = `<p>${esc(answer.data?.error || 'Your updates couldn’t be loaded. Check your connection.')}</p><button type="button" class="notices-btn" data-again>Try again</button>`;
            body.removeAttribute('aria-busy');
            return;
        }
        data = answer.data;
        draw();
        followReads();
        if (data.chats !== newsTotals().chats) void loadChatNews({ force: true }); // a signal was missed
    }
    /** Something is new: read the list again, but not for each message of a busy chat. */
    const loadSoon = () => { soon ||= setTimeout(load, Math.max(LOOK_AGAIN_MS, lastLook + LEAST_GAP_MS - Date.now())); };

    /** What was read leaves the list, or stays in All without its mark. */
    function settle(planId, chatIds = null) {
        for (const plan of data.plans) {
            if (planId !== 'all' && plan.id !== planId) continue;
            for (const chat of plan.chats) if (!chatIds || chatIds.includes(chat.id)) {
                if (!chat.read) { plan.chatCount--; if (chat.urgent || chat.mentioned) plan.forYou--; }
                Object.assign(chat, { read: true, count: 0 });
            }
            if (!chatIds) Object.assign(plan, { chatCount: 0, forYou: 0, changes: [], changeCount: 0 });
        }
        draw();
    }

    async function readPlan(planId, button) {
        button.disabled = true;
        try {
            // Up to what is listed: what came since stays new.
            await notificationsRequest('POST', { read: planId, at: data.at });
            readEverything(planId, data.at);
            if (planId === 'all') for (const { id, unread } of getPrivateConversations()) if (unread) void markPrivateRead(id);
            status.textContent = planId === 'all' ? 'Everything is marked read.' : `${data.plans.find(plan => plan.id === planId).name} is marked read.`;
            settle(planId);
            dialog.querySelector('[data-close]').focus();
        } catch (error) { status.textContent = error.message; button.disabled = false; }
    }
    function readChat(plan, chat, text) {
        readChats(plan.id, [{ id: chat.id, at: chat.last.at }]);
        status.textContent = text;
        settle(plan.id, [chat.id]);
        (body.querySelector('.update-main') || dialog.querySelector('[data-close]')).focus({ preventScroll: true });
    }

    function startReply(row, plan, chat) {
        const open = body.querySelector('form');
        if (open) { open.querySelector('textarea').focus(); if (row.contains(open) || open.querySelector('textarea').value.trim()) return; open.remove(); }
        const form = document.createElement('form');
        form.className = 'update-reply';
        form.innerHTML = `<textarea rows="2" required aria-label="Your reply to ${esc(chat.last.from)}" placeholder="Reply…"></textarea><div><button type="button" class="notices-link" data-cancel>Cancel</button><button type="submit" class="notices-btn">Send</button></div>`;
        const input = form.querySelector('textarea'), sendButton = form.querySelector('[type="submit"]');
        const close = () => { form.remove(); if (drawLater) draw(); };
        form.querySelector('[data-cancel]').addEventListener('click', () => { close(); body.querySelector(`[data-chat="${CSS.escape(chat.id)}"] [data-reply]`)?.focus(); });
        form.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); form.querySelector('[data-cancel]').click(); }
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && window.matchMedia?.('(pointer: fine)').matches) { event.preventDefault(); form.requestSubmit(); }
        });
        form.addEventListener('submit', async event => {
            event.preventDefault();
            const text = input.value.trim(), { user } = state.session;
            if (!text || sendButton.disabled) return;
            sendButton.disabled = true;
            input.readOnly = true;
            status.textContent = 'Sending…';
            const sent = await (await import('../../api.js')).postReplyMessage(chat.id, plan.id, chat.item || null, user.id, user.name, text).catch(() => null);
            if (!sent) {
                status.textContent = 'Your reply wasn’t sent. You may not be able to write in this chat, or you’re offline. Your text is still here.';
                sendButton.disabled = false;
                input.readOnly = false;
                return;
            }
            form.remove();
            readChat(plan, chat, `Your reply was posted in ${plan.name}.`);
        });
        row.append(form);
        input.focus();
    }

    const onNews = ({ detail }) => { if (detail?.arrived) loadSoon(); else if (data) followReads(); };
    /** Read somewhere else, or in the chats: it goes from here too. */
    function followReads() {
        for (const plan of data.plans) {
            const done = plan.chats.filter(chat => !chat.read && !mayBeNew(plan.id, chat.id, chat.last.at)).map(chat => chat.id);
            if (done.length) settle(plan.id, done);
        }
    }

    dialog.addEventListener('click', event => {
        const button = event.target.closest('button'), link = event.target.closest('a[data-go]');
        const plan = data?.plans.find(({ id }) => id === event.target.closest('[data-plan]')?.dataset.plan);
        const row = event.target.closest('[data-chat]'), chat = plan?.chats.find(({ id }) => id === row?.dataset.chat);
        if (event.target === dialog || button?.matches('[data-close]')) dialog.close();
        else if (link && plan?.id === state.session?.id && !event.metaKey && !event.ctrlKey && !event.shiftKey) { event.preventDefault(); trigger = null; dialog.close(); void goToMessage(plan.id, link.dataset.go); }
        else if (button?.dataset.view) { view = button.dataset.view; status.textContent = ''; if (data) draw(); if (view === 'all' || !data) { body.setAttribute('aria-busy', 'true'); void load(); } }
        else if (button?.matches('[data-read-all]')) void readPlan('all', button);
        else if (button?.dataset.read) void readPlan(button.dataset.read, button);
        else if (button?.dataset.readLetter) { void markPrivateRead(button.dataset.readLetter); status.textContent = 'Marked read.'; draw(); }
        else if (chat && button?.matches('[data-read-chat]')) readChat(plan, chat, 'Marked read.');
        else if (chat && button?.matches('[data-reply]')) startReply(row, plan, chat);
        else if (button?.matches('[data-again]')) { body.innerHTML = '<p>Loading…</p>'; void load(); }
    });
    window.addEventListener('chat-news-changed', onNews);
    const onLetters = () => { if (data) draw(); };
    window.addEventListener('private-messages-changed', onLetters);
    dialog.addEventListener('close', () => {
        clearTimeout(soon);
        window.removeEventListener('chat-news-changed', onNews);
        window.removeEventListener('private-messages-changed', onLetters);
        dialog.remove();
        if (trigger?.isConnected) trigger.focus?.({ preventScroll: true });
    });
    document.body.append(dialog);
    dialog.showModal();
    void loadChatNews().then(load);
}

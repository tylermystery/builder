// Updates: everything new in all of someone's plans since they last read each one, with what is aimed at them
// first. For coming back after a while, and for whoever gets no emails. Data: /api/updates, and their private messages.
import { planText } from '../../utils/planWording.js';
import { getPrivateConversations, loadPrivateMessages } from '../../utils/directMessages.js';
import { notificationsRequest } from '../../utils/notificationState.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const many = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const ago = at => {
    const minutes = Math.max(0, Math.round((Date.now() - Date.parse(at)) / 60000));
    if (minutes < 60) return minutes < 2 ? 'just now' : `${minutes} min ago`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
    return minutes < 10080 ? `${many(Math.floor(minutes / 1440), 'day')} ago` : new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
const planLink = (planId, view = 'all') => `/?${new URLSearchParams({ session: planId, chat: view })}`;

export function openUpdates({ trigger = document.activeElement, onCount } = {}) {
    if (document.getElementById('plan-updates')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'plan-updates';
    dialog.className = 'notices-window updates-window';
    dialog.setAttribute('aria-labelledby', 'updates-title');
    dialog.innerHTML = `<header><h2 id="updates-title">Updates</h2><button type="button" class="notices-link" data-open-notifications>🔔 Settings</button><button type="button" class="notices-x" data-close aria-label="Close">&times;</button></header>
        <div class="updates-bar" hidden><p></p><button type="button" class="notices-btn" data-read-all>Mark all read</button></div><div class="notices-body" aria-busy="true"><p>Looking through your ${esc(planText('{plans}'))}…</p></div><p class="notices-status" role="status"></p>`;
    const body = dialog.querySelector('.notices-body'), bar = dialog.querySelector('.updates-bar'), status = dialog.querySelector('.notices-status');
    let data = null;

    const chatRow = (plan, chat) => `<a class="update-row${chat.urgent || chat.mentioned ? ' is-for-you' : ''}" href="${esc(planLink(plan.id))}">
        ${chat.urgent ? '<b class="notice-tag is-urgent">Urgent</b>' : ''}${chat.mentioned ? '<b class="notice-tag">Mentions you</b>' : ''}${chat.about ? `<small class="update-about">In “${esc(chat.about)}”</small>` : ''}
        <span><strong>${esc(chat.last.from)}:</strong> ${esc(chat.last.text)}</span><small>${chat.count > 1 ? `${chat.count} new · ` : ''}${esc(ago(chat.last.at))}</small></a>`;
    const planBox = plan => `<section class="update-plan" data-plan="${esc(plan.id)}"><div class="update-plan-head"><h3><a href="${esc(planLink(plan.id))}">${esc(plan.name)}</a></h3><button type="button" class="notices-link" data-read="${esc(plan.id)}" aria-label="Mark ${esc(plan.name)} read">Mark read</button></div>
        ${plan.chats.map(chat => chatRow(plan, chat)).join('')}${plan.chatCount > plan.chats.length ? `<a class="update-more" href="${esc(planLink(plan.id))}">${many(plan.chatCount - plan.chats.length, 'more chat')}</a>` : ''}
        ${plan.changes.length ? `<details${plan.chats.length ? '' : ' open'}><summary>${many(plan.changeCount, 'change')}</summary><ul>${plan.changes.map(change => `<li><strong>${esc(change.by)}:</strong> ${esc(change.text)} <small>${esc(ago(change.at))}</small></li>`).join('')}</ul>${plan.changeCount > plan.changes.length ? `<a class="update-more" href="${esc(planLink(plan.id, 'history'))}">All changes</a>` : ''}</details>` : ''}</section>`;

    function draw() {
        const letters = getPrivateConversations().filter(({ unread }) => unread);
        const nothing = !data.plans.length && !letters.length;
        bar.hidden = !data.plans.length;
        bar.querySelector('p').textContent = data.forYou ? `${many(data.forYou, 'chat')} ${data.forYou === 1 ? 'needs' : 'need'} you` : 'Nothing aimed at you, only news';
        body.innerHTML = nothing ? `<p class="updates-none">You’re all caught up. New chats and changes in your ${esc(planText('{plans}'))} will be listed here.</p>`
            : `${letters.length ? `<section class="update-plan"><div class="update-plan-head"><h3>🔒 Private messages</h3></div>${letters.map(({ name, unread, last }) => `<a class="update-row is-for-you" href="/?chat=private"><span><strong>${esc(name)}:</strong> ${esc(last?.text || '')}</span><small>${many(unread, 'new message')}</small></a>`).join('')}</section>` : ''}${data.plans.map(planBox).join('')}`;
        body.removeAttribute('aria-busy');
        onCount?.(data);
    }

    async function load() {
        const [answer] = await Promise.all([
            fetch('/api/updates', { headers: { Authorization: `Bearer ${localStorage.getItem('jwt')}` } }).then(async response => ({ ok: response.ok, data: await response.json().catch(() => null) })).catch(() => ({})),
            loadPrivateMessages().catch(() => {})
        ]);
        if (!dialog.isConnected) return;
        if (!answer.ok || !answer.data) {
            body.innerHTML = `<p>${esc(answer.data?.error || 'Your updates couldn’t be loaded. Check your connection.')}</p><button type="button" class="notices-btn" data-again>Try again</button>`;
            body.removeAttribute('aria-busy');
            return;
        }
        data = answer.data;
        draw();
    }

    async function read(planId, button) {
        button.disabled = true;
        try {
            await notificationsRequest('POST', { read: planId });
            const done = data.plans.find(plan => plan.id === planId);
            data.plans = planId === 'all' ? [] : data.plans.filter(plan => plan !== done);
            data.chats = planId === 'all' ? 0 : data.chats - done.chatCount;
            data.forYou = planId === 'all' ? 0 : data.forYou - done.forYou;
            status.textContent = planId === 'all' ? 'Everything is marked read.' : `${done.name} is marked read.`;
            draw();
            dialog.querySelector('[data-read], [data-close]')?.focus();
        } catch (error) { status.textContent = error.message; button.disabled = false; }
    }

    dialog.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (event.target === dialog || button?.matches('[data-close]')) dialog.close();
        else if (button?.matches('[data-read-all]')) void read('all', button);
        else if (button?.dataset.read) void read(button.dataset.read, button);
        else if (button?.matches('[data-again]')) { body.innerHTML = '<p>Loading…</p>'; void load(); }
    });
    dialog.addEventListener('close', () => { dialog.remove(); if (trigger?.isConnected) trigger.focus?.({ preventScroll: true }); });
    document.body.append(dialog);
    dialog.showModal();
    void load();
}

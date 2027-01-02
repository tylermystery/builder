// Opens Updates and the notification settings (downloaded when first opened) from any [data-open-updates] or
// [data-open-notifications] button, ?updates=1 and ?notifications=1; keeps the numbers on the buttons and in
// the plan lists; and says so when something for this person arrives while they are doing something else.
import { showToast } from '../../ui.js';
import { state } from '../../state.js';
import { followChatNews, newsTotals, planNews } from '../../utils/chatNews.js';
import { getPrivateConversations } from '../../utils/directMessages.js';
import { canChooseNotifications, notificationsRequest } from '../../utils/notificationState.js';
import { followWithoutPlan } from '../../utils/planChannel.js';

const NOTICE_MS = 12000;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const label = (chats, forYou, what) => `${chats > 99 ? '99+' : Number(chats)}<span class="visually-hidden"> ${what}${chats === 1 ? '' : 's'} with something new${forYou ? `, ${Number(forYou)} for you` : ''}</span>`;

function planCount(planId) {
    const chats = Object.values(planNews(planId) || {});
    return { chats: chats.length, forYou: chats.filter(chat => chat.forYou).length };
}
/** How many of a plan's chats have something new, for a list of plans. Follows along by itself. */
export function planNewsBadge(planId) {
    if (!/^rec\w+$/.test(planId || '')) return '';
    const { chats, forYou } = planCount(planId);
    return `<span class="updates-count plan-news${forYou ? ' is-for-you' : ''}" data-plan-news="${esc(planId)}"${chats ? '' : ' hidden'}>${chats ? label(chats, forYou, 'chat') : ''}</span>`;
}

function fill(badge, { chats, forYou }, what) {
    badge.hidden = !chats;
    badge.innerHTML = chats ? label(chats, forYou, what) : '';
    badge.classList.toggle('is-for-you', forYou > 0);
}
function showCounts() {
    const { chats, forYou } = newsTotals();
    const letters = getPrivateConversations().filter(({ unread }) => unread).length; // always for you
    for (const badge of document.querySelectorAll('[data-updates-count]')) fill(badge, { chats: chats + letters, forYou: forYou + letters }, 'chat');
    for (const badge of document.querySelectorAll('[data-plan-news]')) fill(badge, planCount(badge.dataset.planNews), 'chat');
}

export const messageLink = (planId, messageId) => `/?${new URLSearchParams({ session: planId, chat: 'all', ...(messageId && { chatThread: messageId }) })}`;
/** Shows a message: in the open plan without leaving the page, otherwise by opening its plan. */
export async function goToMessage(planId, messageId) {
    if (planId !== state.session?.id || !messageId) { window.location.assign(messageLink(planId, messageId)); return; }
    await (await import('../unifiedChatPanel.js')).openChatMessage(messageId);
}

/** Someone mentions them, or marked something urgent, and the chat isn't in front of them. */
function showNotice({ plan, planName, message, from, urgent }) {
    const reading = plan === state.session?.id && document.body.classList.contains('ucp-panel-open');
    if (reading || document.visibilityState !== 'visible' || document.getElementById('plan-updates')) return;
    document.getElementById('news-notice')?.remove();
    const notice = document.createElement('div');
    notice.id = 'news-notice';
    notice.setAttribute('role', 'status');
    notice.innerHTML = `<button type="button" class="news-notice-open">🔔 <span><strong>${esc(from)}</strong> ${urgent ? 'sent an urgent message' : 'mentioned you'} in ${esc(planName)}</span></button><button type="button" class="notices-x" aria-label="Dismiss">&times;</button>`;
    const gone = setTimeout(() => notice.remove(), NOTICE_MS);
    notice.addEventListener('click', event => {
        clearTimeout(gone);
        notice.remove();
        if (event.target.closest('.news-notice-open')) void goToMessage(plan, message);
    });
    document.body.append(notice);
}

let opening = false;
async function open(what, trigger, options = {}) {
    if (opening) return;
    if (!canChooseNotifications()) { (await import('../../auth.js')).showUserModal(); return; }
    opening = true;
    try {
        if (what === 'updates') (await import('./updatesView.js')).openUpdates({ trigger });
        else (await import('./settingsDialog.js')).openNotificationSettings({ trigger, ...options });
    } catch (error) {
        console.error('[Notifications] Could not open:', error);
        showToast('That didn’t open. Check your connection and try again.', 3500, 'error');
    } finally { opening = false; }
}
export const openNotificationSettings = (trigger, options) => open('settings', trigger, options);

if (typeof document !== 'undefined') document.addEventListener?.('click', event => {
    const button = event.target.closest?.('[data-open-updates], [data-open-notifications]');
    if (button) void open(button.matches('[data-open-updates]') ? 'updates' : 'settings', button);
});

/** Once the page is ready and it is known who is signed in. */
export function setupNotifications() {
    const asked = new URLSearchParams(window.location.search);
    if (asked.get('updates') === '1') void open('updates', null);
    else if (asked.get('notifications') === '1') void open('settings', null);
    for (const name of ['chat-news-changed', 'private-messages-changed']) window.addEventListener(name, showCounts);
    window.addEventListener('chat-news-changed', ({ detail }) => { if (detail?.arrived?.forYou) showNotice(detail.arrived); });
    // Opening a plan's chats is also seeing what changed in it.
    window.addEventListener('plan-chat-read', ({ detail }) => {
        if (canChooseNotifications() && /^rec\w{14}$/.test(detail.planId || '')) notificationsRequest('POST', { seen: detail.planId }).catch(() => {});
    });
    setTimeout(() => { // after what the page needs
        followChatNews();
        followWithoutPlan().catch(error => console.warn('[Notifications]', error?.message));
    }, 4000);
}

// Opens Updates and the notification settings (downloaded when first opened) from any [data-open-updates] or
// [data-open-notifications] button, ?updates=1 and ?notifications=1; keeps the number of chats with news on
// the buttons; and tells the server when a plan's chats were read, so that holds on every device.
import { showToast } from '../../ui.js';
import { canChooseNotifications, notificationsRequest } from '../../utils/notificationState.js';

const COUNT_AGAIN_MS = 10 * 60 * 1000;
const COUNT_KEY = 'wtf-updates-count';
const idNow = () => { try { return localStorage.getItem('jwt')?.slice(-16) || ''; } catch { return ''; } };

function showCount({ chats = 0, forYou = 0 } = {}) {
    for (const badge of document.querySelectorAll('[data-updates-count]')) {
        badge.hidden = !chats;
        badge.innerHTML = `${chats > 99 ? '99+' : Number(chats)}<span class="visually-hidden"> chats with something new${forYou ? `, ${Number(forYou)} for you` : ''}</span>`;
        badge.classList.toggle('is-for-you', forYou > 0);
    }
}
function keepCount(count) {
    showCount(count);
    try { sessionStorage.setItem(COUNT_KEY, JSON.stringify({ who: idNow(), at: Date.now(), chats: count.chats, forYou: count.forYou })); } catch { /* read again next time */ }
}

async function countUpdates() {
    if (!canChooseNotifications()) return showCount();
    try {
        const kept = JSON.parse(sessionStorage.getItem(COUNT_KEY) || 'null');
        if (kept?.who === idNow() && Date.now() - kept.at < COUNT_AGAIN_MS) return showCount(kept);
    } catch { /* read it */ }
    try {
        const response = await fetch('/api/updates?count=1', { headers: { Authorization: `Bearer ${localStorage.getItem('jwt')}` } });
        if (response.ok) keepCount(await response.json());
    } catch { /* the number is only a hint */ }
}

let opening = false;
async function open(what, trigger, options = {}) {
    if (opening) return;
    if (!canChooseNotifications()) { (await import('../../auth.js')).showUserModal(); return; }
    opening = true;
    try {
        if (what === 'updates') (await import('./updatesView.js')).openUpdates({ trigger, onCount: keepCount });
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
    setTimeout(countUpdates, 6000); // after what the page needs
    document.addEventListener('userLoggedIn', () => setTimeout(countUpdates, 1500));
    document.addEventListener('userLoggedOut', () => showCount());

    let waiting = null;
    window.addEventListener('plan-chat-read', ({ detail }) => {
        if (!canChooseNotifications() || !/^rec\w{14}$/.test(detail?.planId || '')) return;
        clearTimeout(waiting);
        waiting = setTimeout(() => notificationsRequest('POST', { read: detail.planId })
            .then(() => { try { sessionStorage.removeItem(COUNT_KEY); } catch { /* counted again later */ } }, () => { /* said again next time */ }), 1500);
    });
}

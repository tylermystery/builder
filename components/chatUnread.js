/**
 * Chat Unread Tracker
 *
 * Tracks, per device, which plan chat messages arrived since this person last
 * looked at the Conversations panel. The count drives the red badge on the
 * floating 💬 button; the "last read" moment lets the panel draw a "New"
 * divider and highlight the messages that arrived since then.
 *
 * This is kept in localStorage (one timestamp per plan), so it is device-local.
 * For someone signed in, the badge shows the number of chats they haven't read
 * on any device instead (utils/chatNews.js).
 */

const STORAGE_PREFIX = 'wtf-chat-last-read:';

let sessionId = null;
let myId = null;
let unreadIds = new Set();
let notedIds = new Set(); // the same message can be announced more than once
let panelOpen = false;
let toldServer = null; // the plan whose changes the server knows were seen during this visit
let planNews = null; // signed in: how many of the plan's chats have something new, on every device
let privateUnread = 0; // private messages are counted by the server, for every device

function storageKey(id) {
    return `${STORAGE_PREFIX}${id}`;
}

/** The moment this device last read the plan's chat (ISO string), or null. */
export function getChatLastRead(id = sessionId) {
    if (!id) return null;
    try {
        return localStorage.getItem(storageKey(id));
    } catch (e) {
        return null;
    }
}

function setLastRead(id, iso) {
    if (!id) return;
    try {
        localStorage.setItem(storageKey(id), iso);
    } catch (e) { /* storage full or disabled: badge still works for this visit */ }
}

function canSeePanel() {
    return panelOpen && document.visibilityState !== 'hidden';
}

function isChatRecord(fields) {
    if (!fields) return false;
    if (fields.SenderID === 'system' || fields.EventType) return false;
    if (fields.IsDeleted) return false;
    return true;
}

function renderBadges() {
    const count = (planNews ?? unreadIds.size) + privateUnread;
    const what = planNews === null ? 'message' : 'chat';
    const text = count > 99 ? '99+' : String(count);
    const label = count > 0
        ? `Open conversations (${count} new ${what}${count === 1 ? '' : 's'})`
        : 'Open conversations';

    const badge = document.getElementById('chat-unread-badge');
    if (badge) {
        // The button's aria-label is owned by the workspace toggle; the badge
        // carries its own screen-reader text.
        badge.innerHTML = `${text}<span class="visually-hidden"> new ${what}${count === 1 ? '' : 's'}</span>`;
        badge.hidden = count === 0;
    }
    const toggle = document.getElementById('chat-toggle-button');
    if (toggle) {
        toggle.title = label;
        toggle.classList.toggle('has-unread', count > 0);
    }
    const mobileToggle = document.getElementById('ucp-mobile-toggle');
    if (mobileToggle) {
        mobileToggle.dataset.unread = count > 0 ? text : '';
        mobileToggle.title = label;
    }
}

/**
 * Seed unread state from the plan's message history (called once the chat
 * history loads for a plan). First visit on this device starts with nothing
 * unread so old history doesn't show up as a wall of "new" messages.
 * @param {string} id - plan/session id
 * @param {Array} records - chat records ({ id, createdTime, fields })
 * @param {string} currentUserId - this device's chat user id
 */
export function seedChatUnread(id, records, currentUserId) {
    sessionId = id;
    myId = currentUserId;
    unreadIds = new Set();

    let lastRead = getChatLastRead(id);
    if (!lastRead) {
        lastRead = new Date().toISOString();
        setLastRead(id, lastRead);
    }

    if (canSeePanel()) {
        markChatRead();
        return;
    }

    const since = new Date(lastRead).getTime();
    (records || []).forEach(record => {
        const fields = record?.fields || {};
        if (!isChatRecord(fields) || fields.SenderID === myId) return;
        const ts = new Date(record.createdTime || fields.Timestamp || 0).getTime();
        if (ts > since) unreadIds.add(record.id);
    });
    renderBadges();
}

/**
 * Note a chat message or reply that just arrived from someone else in real time.
 * @param {{ id?: string, senderId?: string, timestamp?: string }} message
 */
export function noteIncomingChat(message) {
    if (!message || message.senderId === myId || message.senderId === 'system') return;
    if (message.id) {
        if (notedIds.has(message.id)) return;
        notedIds.add(message.id);
    }
    if (canSeePanel()) {
        markChatRead();
        return;
    }
    unreadIds.add(message.id || `rt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    renderBadges();
}

/** Mark everything in the plan's chat as read on this device. */
export function markChatRead() {
    if (sessionId) setLastRead(sessionId, new Date().toISOString());
    if (sessionId && toldServer !== sessionId) {
        toldServer = sessionId;
        window.dispatchEvent(new CustomEvent('plan-chat-read', { detail: { planId: sessionId } })); // components/notifications/openNotifications.js
    }
    if (unreadIds.size === 0) {
        renderBadges();
        return;
    }
    unreadIds = new Set();
    renderBadges();
}

/** The Conversations panel tells the tracker when it opens or closes. */
export function setChatPanelOpen(open) {
    const wasVisible = canSeePanel();
    panelOpen = !!open;
    // Opening reads what's there; closing reads anything that arrived while open.
    if (canSeePanel() || wasVisible) markChatRead();
}

/** How many private messages are unread (utils/directMessages.js). */
export function setPrivateUnread(count) {
    if (count === privateUnread) return;
    privateUnread = count;
    renderBadges();
}

/** How many of the plan's chats have something new, or null when only this device knows (utils/chatNews.js). */
export function setPlanNews(count) {
    if (count === planNews) return;
    planNews = count;
    renderBadges();
}

export function getChatUnreadCount() {
    return unreadIds.size;
}

document.addEventListener('visibilitychange', () => {
    if (canSeePanel()) markChatRead();
});

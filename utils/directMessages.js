// Private messages on this device: who you write with, what is unread, and what was written from the open
// plan. Everything comes from /api/direct-messages, which lets only the two people read them. Nothing here
// is saved with the plan, kept on the device, or sent to anyone else on it.
// Announces 'private-messages-changed' on window.
import { state } from '../state.js';
import { setPrivateUnread } from '../components/chatUnread.js';

const SIGNAL = 'private-messages-signal'; // from the realtime connection (utils/planChannel.js)
const FIRST_LOOK_MS = 4000;
const AGAIN_MS = 90 * 1000;  // in case a signal was missed, while the page is looked at

const mine = () => (state.session?.user?.isAuthenticated ? state.session.user.id : null);
const token = () => { try { return localStorage.getItem('jwt'); } catch { return null; } };
export const canWritePrivately = () => !!mine() && !!token();

let data = { userId: null, planId: null, conversations: [], messages: [], loaded: false };
let loading = null, again = false, timer = null, lastRead = 0;

async function request(method, body, query) {
    const response = await fetch(`/api/direct-messages${query ? `?${new URLSearchParams(query)}` : ''}`, {
        method, headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) })
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw new Error(result?.error || 'Private messages are unavailable right now. Please try again.');
    return result;
}

function announce({ countOnly = false, nothingNew = false } = {}) {
    setPrivateUnread(getPrivateConversations().reduce((sum, { unread }) => sum + (unread || 0), 0));
    window.dispatchEvent(new CustomEvent('private-messages-changed', { detail: { countOnly, nothingNew } }));
}

const isCurrent = () => data.userId === mine() && !!data.userId;
export const getPrivateConversations = () => (isCurrent() ? data.conversations : []);
export const privateMessagesLoaded = () => isCurrent() && data.loaded;
/** What you wrote, or were sent, privately from this plan. */
export const getPlanPrivateMessages = planId => (isCurrent() && planId && data.planId === planId ? data.messages : []);

/** Read the list again. Requests made meanwhile are answered by one more read. */
export function loadPrivateMessages() {
    const userId = mine();
    if (!canWritePrivately()) { if (data.userId) { data = { userId: null, planId: null, conversations: [], messages: [], loaded: false }; announce(); } return Promise.resolve(); }
    if (loading) { again = true; return loading; }
    const planId = state.session.id || null;
    lastRead = Date.now();
    loading = request('GET', null, planId ? { plan: planId } : null).then(result => {
        if (mine() !== userId) return;
        const next = { userId, planId, conversations: result.conversations || [], messages: result.messages || [], loaded: true };
        const same = JSON.stringify(next) === JSON.stringify({ ...data, loaded: true });
        const firstAndEmpty = !data.loaded && !next.conversations.length;
        const waiting = !data.loaded;
        data = next;
        // Nothing new: don't redraw a list someone may be reading. The Private view does wait for the first answer.
        if (!same || waiting) announce({ nothingNew: firstAndEmpty });
    }).finally(() => {
        loading = null;
        if (again || (state.session.id || null) !== planId) { again = false; loadSoon(0); }
    });
    return loading;
}

function loadSoon(delay = 300) {
    clearTimeout(timer);
    timer = setTimeout(() => loadPrivateMessages().catch(error => console.warn('[Private messages]', error.message)), delay);
}

export const readPrivateConversation = (personId, page) => request('GET', null, { with: personId, ...(page && { page }) });

const unsent = new Map(); // what didn't get an answer, and its id: sent again under that id, it can't arrive twice

export async function sendPrivateMessage(personId, text, { planId = null, itemId = null } = {}) {
    const same = `${personId} ${text}`;
    const id = unsent.get(same) || crypto.randomUUID();
    unsent.set(same, id);
    const { message } = await request('POST', { to: personId, id, text, ...(planId && { plan: planId }), ...(itemId && { item: itemId }) });
    unsent.delete(same);
    await loadPrivateMessages().catch(() => {}); // it was sent, whether or not the list could be read
    return message;
}

export async function changePrivateMessage(personId, id, text) {
    await request(text === null ? 'DELETE' : 'PATCH', { to: personId, id, ...(text !== null && { text }) });
    loadSoon(0);
}

export async function blockPerson(personId, block) {
    await request('PATCH', { to: personId, block });
    loadSoon(0);
}

export async function markPrivateRead(personId) {
    const conversation = getPrivateConversations().find(({ id }) => id === personId);
    if (!conversation?.unread) return;
    conversation.unread = 0;
    announce({ countOnly: true });
    await request('PATCH', { to: personId, read: true }).catch(() => {});
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && window.addEventListener) {
    setTimeout(() => { if (canWritePrivately() && !data.loaded) loadSoon(0); }, FIRST_LOOK_MS);
    for (const name of ['userLoggedIn', 'userLoggedOut']) document.addEventListener?.(name, () => loadSoon(0));
    document.addEventListener?.('planStateChanged', () => { if (data.loaded && (state.session.id || null) !== data.planId) loadSoon(); });
    window.addEventListener(SIGNAL, () => loadSoon());
    setInterval(() => { if (document.visibilityState === 'visible' && data.loaded && Date.now() - lastRead > AGAIN_MS) loadSoon(0); }, AGAIN_MS);
    document.addEventListener?.('visibilitychange', () => { if (document.visibilityState === 'visible' && data.loaded && Date.now() - lastRead > 15 * 1000) loadSoon(0); });
}

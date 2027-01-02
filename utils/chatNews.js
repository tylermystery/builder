// Which chats in all of this person's plans have something new, for every number in the app: read from
// /api/updates?count=1, and kept right as messages arrive and are read, here or on another device
// (the 'updates' signal, utils/planChannel.js). Tells the server what was read, which the emailed digest goes by.
// Announces 'chat-news-changed' on window; `detail.arrived` is a message that just came.
import { state } from '../state.js';
import { setPlanNews } from '../components/chatUnread.js';

const KEPT = 'wtf-chat-news';
const AGAIN_MS = 3 * 60 * 1000;   // looked at again after this long when someone comes back to the page
const POLL_MS = 15 * 60 * 1000;   // and now and then, in case a signal was missed
const SEND_MS = 1200;
const RETRY_MS = 30 * 1000;

const ms = at => Date.parse(at) || 0;
const iso = time => new Date(time).toISOString();
const token = () => { try { return localStorage.getItem('jwt'); } catch { return null; } };
const who = () => (state.session?.user?.isAuthenticated && state.session.user.id && token()) ? state.session.user.id : null;

let news = null;            // { who, at, plans: { <plan>: { <chat>: { at, since, forYou } } } }
let reads = noReads();      // read here, also what the server has yet to hear
let arrived = [];           // signals, for an answer that was already on its way when they came
let waiting = {};           // { <plan>: { <chat>: at } } still to be sent
let sending = null, loading = null, failures = 0;

function noReads() { return { all: 0, plans: {}, chats: {} }; }
const readHere = (plan, chat) => Math.max(reads.all, reads.plans[plan] || 0, reads.chats[`${plan} ${chat}`] || 0);
const mine = () => (news && news.who === who() ? news : null);

/** Leaves out what was read, and forgets plans with nothing new. */
function tidy() {
    for (const [plan, chats] of Object.entries(news.plans)) {
        for (const [chat, about] of Object.entries(chats)) {
            const until = readHere(plan, chat);
            if (ms(about.at) <= until) delete chats[chat];
            else if (until > ms(about.since)) about.since = iso(until);
        }
        if (!Object.keys(chats).length) delete news.plans[plan];
    }
}
function announce(detail = {}) {
    const plans = mine()?.plans;
    setPlanNews(plans && state.session?.id ? Object.keys(plans[state.session.id] || {}).length : null);
    try { if (mine()) sessionStorage.setItem(KEPT, JSON.stringify(news)); } catch { /* read again on the next page */ }
    window.dispatchEvent(new CustomEvent('chat-news-changed', { detail }));
}

/** { <chat>: { at, since, forYou } } for a plan, or null while that isn't known. Chats without anything new are not in it. */
export const planNews = planId => (mine() ? mine().plans[planId] || {} : null);
export function newsTotals() {
    const chats = Object.values(mine()?.plans || {}).flatMap(plan => Object.values(plan));
    return { chats: chats.length, forYou: chats.filter(chat => chat.forYou).length };
}

/** Reads it again. A recent answer is used as it is, unless `force`. */
export function loadChatNews({ force = false } = {}) {
    const me = who();
    if (!me) { if (news) { news = null; reads = noReads(); arrived = []; waiting = {}; announce(); } return Promise.resolve(); }
    if (!news || news.who !== me) {
        if (news) { reads = noReads(); arrived = []; waiting = {}; }
        news = null;
        try { const kept = JSON.parse(sessionStorage.getItem(KEPT)); if (kept?.who === me && kept.plans) { news = kept; tidy(); } } catch { /* ask */ }
    }
    if (news && !force && Date.now() - ms(news.at) < AGAIN_MS) { announce(); return Promise.resolve(); }
    loading ||= fetch('/api/updates?count=1', { headers: { Authorization: `Bearer ${token()}` } }).then(async response => {
        const answer = response.ok ? await response.json() : null;
        if (!answer || who() !== me) return;
        news = { who: me, at: answer.at || iso(Date.now()), plans: answer.plans || {} };
        arrived = arrived.filter(each => ms(each.at) > ms(news.at) - 60000);
        for (const each of arrived) add(each);
        tidy();
        announce();
    }).catch(() => { /* the numbers are only a hint */ }).finally(() => { loading = null; });
    return loading;
}

function add({ plan, chat, at, forYou }) {
    const until = readHere(plan, chat);
    if (!plan || !chat || !ms(at) || ms(at) <= until) return false;
    const before = news.plans[plan]?.[chat];
    if (before && ms(before.at) >= ms(at)) { if (forYou) before.forYou = true; return false; }
    (news.plans[plan] ||= {})[chat] = { at, since: before?.since || iso(Math.max(until, ms(at) - 1)), ...((before?.forYou || forYou) && { forYou: true }) };
    return true;
}

function send({ leaving = false } = {}) {
    clearTimeout(sending);
    sending = null;
    const batch = waiting;
    waiting = {};
    for (const [plan, chats] of Object.entries(batch)) {
        const all = Object.entries(chats).map(([id, at]) => ({ id, at: iso(at) }));
        for (let i = 0; i < all.length; i += 100) {
            const part = all.slice(i, i + 100);
            fetch('/api/notifications', { method: 'POST', keepalive: true, headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ read: { plan, chats: part } }) })
                .then(response => { if (response.status >= 500) throw new Error(String(response.status)); failures = 0; })
                .catch(() => {
                    if (leaving || ++failures > 5) return;
                    for (const { id, at } of part) (waiting[plan] ||= {})[id] = Math.max(waiting[plan]?.[id] || 0, ms(at));
                    sending ||= setTimeout(send, RETRY_MS);
                });
        }
    }
}

/** They have read these chats, [{ id, at }], each up to `at`. */
export function readChats(planId, chats, { tell = true } = {}) {
    if (!who() || !planId) return;
    let changed = false;
    for (const { id, at } of chats) {
        const until = ms(at);
        if (!until || until <= readHere(planId, id)) continue;
        const about = mine()?.plans[planId]?.[id];
        reads.chats[`${planId} ${id}`] = until;
        changed ||= !!about;
        // The server needs to hear only about what it may still count as new.
        if (tell && (!mine() || (about ? until > ms(about.since) : until > ms(news.at)))) (waiting[planId] ||= {})[id] = until;
    }
    if (Object.keys(waiting).length) sending ||= setTimeout(send, SEND_MS);
    if (changed) { tidy(); announce(); }
}
/** They have read all of a plan, or 'all', up to `at`. The server is told by whoever calls this. */
export function readEverything(planId, at) {
    const until = ms(at) || Date.now();
    if (planId === 'all') reads.all = Math.max(reads.all, until);
    else reads.plans[planId] = Math.max(reads.plans[planId] || 0, until);
    if (mine()) { tidy(); announce(); }
}
/** Whether a message may still be new to them. True while that isn't known. */
export function mayBeNew(planId, chatId, at) {
    if (ms(at) <= readHere(planId, chatId)) return false;
    const about = mine()?.plans[planId]?.[chatId];
    return !mine() || ms(at) > ms(about ? about.since : news.at);
}

function follow({ news: message, read } = {}) {
    if (!who()) return;
    if (message) {
        arrived = [...arrived.filter(each => each.message !== message.message), message].slice(-200);
        if (mine() && add(message)) announce({ arrived: message });
    } else if (read) {
        if (read.chats) readChats(read.plan, read.chats, { tell: false });
        else if (read.all || read.plan) readEverything(read.all ? 'all' : read.plan, read.at);
    }
}

/** Once the page is ready. */
export function followChatNews() {
    void loadChatNews();
    const again = () => { if (document.visibilityState === 'visible') void loadChatNews(); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { if (sending) send({ leaving: true }); } else again(); });
    setInterval(() => { if (document.visibilityState === 'visible') void loadChatNews({ force: true }); }, POLL_MS);
    for (const name of ['userLoggedIn', 'userLoggedOut']) document.addEventListener(name, () => void loadChatNews({ force: true }));
    document.addEventListener('planStateChanged', () => announce());
}

if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('chat-news-signal', event => follow(event.detail));
    window.addEventListener('pagehide', () => { if (sending) send({ leaving: true }); });
    // Answering or reacting somewhere: the chat was read up to there (api.js).
    window.addEventListener('chat-joined', ({ detail }) => readChats(detail.planId, [{ id: detail.chatId, at: detail.at }]));
}

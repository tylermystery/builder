// What a chat shows about notifications: who hears about it and when, your own setting for it, what is
// urgent, and which answers came by email or text. Only for people who work on the plan.
import { state } from '../../state.js';
import { mentionsIn } from '../../utils/notificationRules.mjs';
import { isUrgentMessage, planNotifications, planPeople, seesPlanNotices, sentVia, whoHears } from '../../utils/notificationState.js';
import { openNotificationSettings } from './openNotifications.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const GROUPS = [['now', 'Right away'], ['daily', 'Daily digest'], ['weekly', 'Weekly digest'], ['app', 'In the app']];
const me = () => state.session.user?.id;
const named = people => people.map(({ id, name }) => (id === me() ? 'You' : name));
const listed = names => (names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', '));

/** Labels next to a message's time. */
export const messageTags = message => (message.isDeleted ? '' : `${isUrgentMessage(message.id) ? '<b class="notice-tag is-urgent">Urgent</b>' : ''}${sentVia(message.id) ? `<small class="notice-via">by ${sentVia(message.id) === 'text' ? 'text' : 'email'}</small>` : ''}`);

// Names are marked with characters nobody types before the text becomes HTML, and not inside links.
const [OPEN, CLOSE] = ['\uE000', '\uE001'];
export function withMentions(content, format) {
    const people = planPeople();
    if (!people.length || !String(content).includes('@')) return format(content);
    let text = String(content).normalize('NFC');
    for (const { start, end, ids } of mentionsIn(text, people).reverse()) {
        if (/\S*:\/\/\S*$/.test(text.slice(0, start))) continue;
        text = `${text.slice(0, start)}${OPEN}${ids.includes(me()) ? '!' : ''}${text.slice(start, end)}${CLOSE}${text.slice(end)}`;
    }
    return format(text).replaceAll(`${OPEN}!`, '<span class="ucp-mention is-me">').replaceAll(OPEN, '<span class="ucp-mention">').replaceAll(CLOSE, '</span>');
}

const writersOf = chat => new Set([chat, ...(chat.replies || [])].filter(message => !message.isDeleted).map(message => message.senderId));
const groupLines = groups => GROUPS.filter(([key]) => groups[key].length).map(([key, label]) => `<li><b>${label}</b> ${esc(named(groups[key]).join(', '))}</li>`).join('');

/** The 🔔 of a chat: how many hear a reply right away. Opens who does, and this person's setting for the chat. Null for guests. */
export function buildThreadBell(chat, { guestsSee, chatName, opened, onToggle }) {
    const notices = planNotifications();
    if (!notices?.plan || (!seesPlanNotices() && !notices.plan.onPlan)) return null;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ucp-action-btn notice-bell';
    const own = notices.plan.threads?.[chat.id]?.when;
    const sees = seesPlanNotices();
    const groups = sees ? whoHears({ chatId: chat.id, isReply: true, writers: writersOf(chat), senderId: me(), guestsSee }) : null;
    const now = groups?.now.length || 0;
    button.innerHTML = `<span aria-hidden="true">🔔</span>${sees ? ` ${now}` : ''}${own ? '<i class="notice-own" aria-hidden="true"></i>' : ''}<span class="visually-hidden">${sees ? `${now === 1 ? '1 person hears' : `${now} people hear`} about your reply right away. Show who, and your setting for this chat` : 'Your notifications for this chat'}</span>`;
    button.title = sees ? 'Who hears about replies, and when' : 'Your notifications for this chat';
    button.setAttribute('aria-expanded', String(opened));
    button.addEventListener('click', event => {
        event.stopPropagation();
        if (sees) onToggle();
        else openNotificationSettings(button, { chat: { id: chat.id, name: chatName } });
    });
    return button;
}

export function buildThreadNotices(chat, { guestsSee, chatName }) {
    const box = document.createElement('div');
    box.className = 'notice-who';
    const groups = whoHears({ chatId: chat.id, isReply: true, writers: writersOf(chat), senderId: me(), guestsSee });
    const everyone = GROUPS.some(([key]) => groups[key].length);
    const threads = planNotifications().plan.threads;
    box.innerHTML = `<strong>If you reply</strong>${everyone ? `<ul>${groupLines(groups)}</ul>` : '<p>Nobody else is here yet.</p>'}
        <p>Mention someone with @, or mark it urgent, to reach those who chose digests right away.</p>`;
    if (planNotifications().plan.onPlan) {
        const button = Object.assign(document.createElement('button'), { type: 'button', className: 'notices-link', textContent: threads?.[chat.id]?.when ? 'Your setting for this chat (changed)' : 'Your setting for this chat' });
        button.addEventListener('click', event => { event.stopPropagation(); openNotificationSettings(button, { chat: { id: chat.id, name: chatName } }); });
        box.append(button);
    }
    return box;
}

/** One line under what is being written: who hears about it, as mentions and urgent change it. Empty when there is nobody. */
export function composerNotice({ chat = null, text = '', urgent = false, guestsSee = false }) {
    if (!seesPlanNotices()) return '';
    const groups = whoHears({ chatId: chat?.id, isReply: !!chat, writers: chat ? writersOf(chat) : new Set(), text, urgent, senderId: me(), guestsSee });
    return GROUPS.filter(([key]) => groups[key].length).map(([key, label]) => `${label}: ${listed(named(groups[key]))}`).join(' · ');
}

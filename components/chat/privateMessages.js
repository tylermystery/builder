// The Private view of the conversations panel: everyone you write with, and one conversation at a time.
// The data is in utils/directMessages.js. Loaded when the view is first opened.
import { state } from '../../state.js';
import { showToast } from '../../ui.js';
import { planText } from '../../utils/planWording.js';
import { profileIconHTML } from '../../utils/profilePhotos.js';
import { blockPerson, changePrivateMessage, getPrivateConversations, loadPrivateMessages, markPrivateRead, privateMessagesLoaded, readPrivateConversation } from '../../utils/directMessages.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const when = at => { const date = new Date(at); return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };

let shown = null;   // the conversation that is open: { id, messages, older, blocked, error, loaded, seen }
let asked = 0;

/** @returns {HTMLElement} the list of conversations, and who else can be written to */
function drawList({ people, openPerson }) {
    const box = document.createElement('div');
    box.className = 'private-list';
    const conversations = getPrivateConversations();
    const others = people.filter(person => !conversations.some(({ id }) => id === person.id));
    const button = (id, name, inner, extra = '') => `<button type="button" class="private-person${extra}" data-person="${esc(id)}">${profileIconHTML(id, name, 'ucp-msg-icon private-person-icon')}<span class="private-person-text"><b>${esc(name)}</b>${inner}</span></button>`;
    box.innerHTML = `<p class="private-lead">🔒 Only you and the person you write to can read these.</p>${conversations.map(({ id, name, unread, last }) => {
        const text = !last ? '' : last.deleted ? 'Message taken back' : `${last.from === state.session.user.id ? 'You: ' : ''}${last.text}`;
        return button(id, name, `<small>${esc(text)}</small>`, unread ? ' is-unread' : '').replace('</button>', `<span class="private-person-side"><small>${last ? esc(when(last.at)) : ''}</small>${unread ? `<span class="private-count">${unread}<span class="visually-hidden"> unread</span></span>` : ''}</span></button>`);
    }).join('')}${others.length ? `<h3 class="private-heading">${planText('On this {plan}')}</h3>${others.map(({ id, name }) => button(id, name, '<small>Write a private message</small>')).join('')}` : ''}
        ${conversations.length || others.length ? '' : `<div class="ucp-empty"><span class="ucp-empty-icon">🔒</span><div>${privateMessagesLoaded() ? planText('No private messages yet. Open a {plan} with other people on it to write to one of them.') : 'Loading…'}</div></div>`}`;
    box.addEventListener('click', event => { const id = event.target.closest('[data-person]')?.dataset.person; if (id) openPerson(id); });
    return box;
}

async function load(personId, redraw) {
    const ask = ++asked;
    try {
        const { messages, older, blocked } = await readPrivateConversation(personId);
        if (ask !== asked || shown?.id !== personId) return;
        // Older pages that were opened stay.
        shown = { ...shown, recent: messages, older: shown.old.length ? shown.older : older, blocked, loaded: true, error: null };
        void markPrivateRead(personId);
    } catch (error) {
        if (ask !== asked || shown?.id !== personId) return;
        shown = { ...shown, error: error.message };
    }
    redraw();
}

function drawMessage(message, name, redraw, format) {
    const own = message.from === state.session.user.id;
    const element = document.createElement('div');
    element.className = `ucp-msg ucp-msg-private${own ? ' ucp-msg-own' : ''}`;
    element.dataset.privateId = message.id;
    element.innerHTML = `<div class="ucp-msg-header">${profileIconHTML(message.from, own ? state.session.user.name : name, 'ucp-msg-icon')}<span class="ucp-msg-sender">${esc(own ? 'You' : name)}</span><span class="ucp-msg-time">${esc(when(message.at))}</span></div>
        <div class="ucp-msg-body">${message.deleted ? '<em class="ucp-deleted-text">This message was taken back</em>' : `${format(message.text)}${message.edited ? ' <span class="ucp-edited-tag">(edited)</span>' : ''}`}</div>
        ${message.planName ? `<div class="private-plan">${esc(planText('From the {plan}'))} ${esc(message.planName)}</div>` : ''}`;
    if (!own || message.deleted) return element;
    const actions = document.createElement('div');
    actions.className = 'ucp-actions';
    actions.innerHTML = '<button type="button" class="ucp-action-btn" data-edit>✏️ Edit</button><button type="button" class="ucp-action-btn" data-remove>Take back</button>';
    const save = async (text, done) => {
        try {
            await changePrivateMessage(shown.id, message.id, text);
            Object.assign(message, text === null ? { text: '', deleted: true } : { text, edited: true });
            showToast(done, 2000);
            redraw();
        } catch (error) { showToast(error.message, 4000, 'error'); }
    };
    actions.querySelector('[data-remove]').addEventListener('click', event => {
        const button = event.currentTarget;
        if (button.dataset.sure) { button.disabled = true; void save(null, 'Message taken back'); return; }
        button.dataset.sure = 'yes';
        button.textContent = 'Take it back?';
        setTimeout(() => { if (button.isConnected && !button.disabled) { delete button.dataset.sure; button.textContent = 'Take back'; } }, 4000);
    });
    actions.querySelector('[data-edit]').addEventListener('click', () => {
        const body = element.querySelector('.ucp-msg-body');
        body.innerHTML = '<textarea class="ucp-edit-input" rows="2" aria-label="Edit message"></textarea><div class="ucp-edit-actions"><button type="button" class="ucp-edit-save">Save</button><button type="button" class="ucp-edit-cancel">Cancel</button></div>';
        const input = body.querySelector('textarea');
        input.value = message.text;
        input.focus();
        actions.hidden = true;
        body.querySelector('.ucp-edit-cancel').addEventListener('click', redraw);
        body.querySelector('.ucp-edit-save').addEventListener('click', event => { if (input.value.trim()) { event.currentTarget.disabled = true; void save(input.value.trim(), 'Message updated'); } });
        input.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); redraw(); } });
    });
    element.append(actions);
    return element;
}

/** @param {{ person: {id: string, name: string}, back: Function, redraw: Function, format: (text: string) => string }} options */
function drawConversation({ person, back, redraw, format }) {
    const box = document.createElement('div');
    box.className = 'private-conversation';
    box.innerHTML = `<div class="private-top"><button type="button" class="private-back" data-back>‹ All private</button><strong>${esc(person.name)}</strong><button type="button" class="ucp-action-btn" data-block hidden></button></div>
        <p class="private-lead">🔒 Only you and ${esc(person.name)} can read this.</p>`;
    box.querySelector('[data-back]').addEventListener('click', back);
    if (shown.error && !shown.loaded) {
        box.insertAdjacentHTML('beforeend', `<div class="ucp-empty">${esc(shown.error)}</div><button type="button" class="ucp-action-btn" data-retry>Try again</button>`);
        box.querySelector('[data-retry]').addEventListener('click', () => void load(person.id, redraw));
        return box;
    }
    if (!shown.loaded) { box.insertAdjacentHTML('beforeend', '<div class="ucp-loading">Loading…</div>'); return box; }
    const messages = [...shown.old, ...shown.recent];
    const block = box.querySelector('[data-block]');
    block.hidden = !messages.length;
    block.textContent = shown.blocked ? 'Unblock' : 'Block';
    block.title = shown.blocked ? `Let ${person.name} write to you again` : `Stop private messages between you and ${person.name}`;
    block.addEventListener('click', async () => {
        block.disabled = true;
        try {
            await blockPerson(person.id, !shown.blocked);
            shown.blocked = !shown.blocked;
            showToast(shown.blocked ? `${person.name} can’t send you private messages now.` : `You and ${person.name} can write to each other again.`, 3000);
        } catch (error) { showToast(error.message, 4000, 'error'); }
        redraw();
    });
    if (shown.older) {
        box.insertAdjacentHTML('beforeend', '<button type="button" class="ucp-action-btn" data-older>Show older messages</button>');
        box.querySelector('[data-older]').addEventListener('click', async event => {
            event.currentTarget.disabled = true;
            try {
                const { messages: old, older } = await readPrivateConversation(person.id, shown.older);
                shown = { ...shown, old: [...old, ...shown.old], older };
            } catch (error) { showToast(error.message, 4000, 'error'); }
            redraw();
        });
    }
    if (!messages.length) box.insertAdjacentHTML('beforeend', `<div class="ucp-empty"><span class="ucp-empty-icon">🔒</span><div>Nothing yet. What you write here goes to ${esc(person.name)} only.</div></div>`);
    let day = '';
    for (const message of messages) {
        const label = new Date(message.at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
        if (label !== day) box.insertAdjacentHTML('beforeend', `<div class="ucp-date-divider"><span>${esc(label)}</span></div>`);
        day = label;
        box.append(drawMessage(message, person.name, redraw, format));
    }
    return box;
}

/**
 * Draw the view.
 * @param {HTMLElement} container
 * @param {{ personId: string|null, people: {id: string, name: string}[], openPerson: (id: string|null) => void, redraw: () => void, format: (text: string) => string, fresh: boolean }} options
 *   format: a message's text as safe HTML;
 *   fresh: something may have changed, so the open conversation is read again
 */
export function drawPrivateView(container, { personId, people, openPerson, redraw, format, fresh }) {
    if (!personId) {
        shown = null;
        container.replaceChildren(drawList({ people, openPerson }));
        if (!privateMessagesLoaded()) void loadPrivateMessages().catch(error => { if (!shown && container.querySelector('.private-list .ucp-empty > div')) container.querySelector('.private-list .ucp-empty > div').textContent = error.message; });
        return;
    }
    const name = getPrivateConversations().find(({ id }) => id === personId)?.name || people.find(({ id }) => id === personId)?.name || 'this person';
    const opening = shown?.id !== personId;
    if (opening) shown = { id: personId, old: [], recent: [], older: null, blocked: false, loaded: false, error: null };
    if (opening || fresh) void load(personId, redraw);
    container.replaceChildren(drawConversation({ person: { id: personId, name }, back: () => openPerson(null), redraw, format }));
}

/** Show a message that was just sent before it is read again. */
export function addSentMessage(personId, message) {
    if (shown?.id === personId && !shown.recent.some(({ id }) => id === message.id)) shown.recent = [...shown.recent, message];
}

// "Reactions & chats" in the item detail view: one section, closed until it's wanted.
// Its header has the counts; inside are the top reactions and the latest open chats and
// tasks, with links to the reactions sheet and the full conversation. People write in
// the conversations panel, so there is no message box here.
import { state } from '../../state.js';
import * as api from '../../api.js';
import { loadProjectTasks, getProjectTaskLoadState } from '../../utils/projectTasks.js';
import { initOpenConversations, planMessagesLoaded, scheduleOpenConversationsRefresh } from '../../utils/openConversations.js';
import { summarizeReactions } from '../../utils/collabSummary.js';
import { collabSupHTML, getCollabAdapter, getCollabReactions, openCollabConversation, openCollabReactions } from './collabControl.js';
import { openTask, taskStatusLabel } from './taskCard.js';

const MAX_THREADS = 3;
const MAX_EMOJI = 5;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const byId = (id) => document.getElementById(id);

let shownId = null;
let askedFor = null; // the plan whose chats this section has asked for

// The catalog doesn't read a plan's chats until something needs them.
function loadPlanChats() {
    const planId = state.session?.id;
    if (!planId?.startsWith('rec') || askedFor === planId) return;
    askedFor = planId;
    initOpenConversations({ fetchChatMessages: api.fetchChatMessages });
    if (!planMessagesLoaded()) scheduleOpenConversationsRefresh(0);
    if (!getProjectTaskLoadState(planId).loaded) loadProjectTasks(planId, api.fetchTasks).catch(() => {});
}

function threadHTML(entry) {
    const key = `data-kind="${esc(entry.kind)}" data-id="${esc(entry.id)}"`;
    const isTask = entry.kind === 'task';
    const main = isTask
        ? `<span class="modal-collab-text">☑ ${esc(entry.task.fields?.Name || 'Untitled task')}</span>`
        : `<span class="modal-collab-text"><strong>${esc(entry.author)}</strong>${entry.community ? ' <span class="modal-collab-where">Community</span>' : ''} ${esc(entry.text)}</span>`;
    const status = entry.task ? `<span class="task-status is-${esc(entry.task.fields?.Status || 'pending')}">${isTask ? '' : '☑ '}${esc(taskStatusLabel(entry.task))}</span>` : '';
    return `<li><button type="button" class="modal-collab-thread" ${key}>${main}${status}</button>${collabSupHTML(entry.kind, entry.id, isTask ? entry.task.fields?.Name : `${entry.author}’s message`)}</li>`;
}

function render() {
    const container = byId('modal-collab-container');
    if (!container) return;
    const adapter = shownId ? getCollabAdapter('item') : null;
    container.style.display = adapter ? '' : 'none';
    if (!adapter) return;
    const sum = summarizeReactions(getCollabReactions('item', shownId).map);
    const open = Number(adapter.openCount(shownId)) || 0;
    const count = (emoji, n, label) => `<span class="${n ? '' : 'is-empty'}"><span aria-hidden="true">${esc(emoji)}${n ? ` ${n}` : ''}</span><span class="visually-hidden">${n} ${label}</span></span>`;
    container.querySelector('.modal-collab-counts').innerHTML = count(sum.has ? sum.emoji : '☺', sum.total, sum.total === 1 ? 'reaction' : 'reactions') + count('💬', open, open === 1 ? 'open chat' : 'open chats');

    const top = Object.entries(sum.counts).sort((a, b) => b[1] - a[1]).slice(0, MAX_EMOJI);
    const threads = adapter.conversations(shownId).filter(t => !t.done).slice(0, MAX_THREADS);
    const html = `
        <div class="modal-collab-reactions">
            <span class="modal-collab-emoji">${top.length ? top.map(([emoji, n]) => `<span>${esc(emoji)} ${n}</span>`).join('') : 'No reactions yet'}</span>
            <button type="button" class="modal-collab-link" data-open="reactions" aria-haspopup="dialog">${top.length ? 'See all' : 'React'} ›</button>
        </div>
        ${threads.length ? `<ul class="modal-collab-threads">${threads.map(threadHTML).join('')}</ul>` : '<p class="modal-collab-none">No open chats or tasks.</p>'}
        <button type="button" class="modal-collab-link" data-open="conversation">Open full conversation ›</button>`;
    const body = byId('modal-collab-body');
    if (body._html === html && body.childElementCount) return;
    const focused = body.contains(document.activeElement) ? [...body.querySelectorAll('button, [tabindex]')].indexOf(document.activeElement) : -1;
    body.innerHTML = body._html = html;
    if (focused >= 0) body.querySelectorAll('button, [tabindex]')[focused]?.focus({ preventScroll: true });
}

function openThread(kind, id) {
    if (kind === 'task') openTask(id);
    else if (kind === 'message') getCollabAdapter('message').reveal(id);
    else openCollabConversation('item', shownId);
}

let wired = false;
function wire() {
    if (wired) return;
    wired = true;
    byId('modal-collab-container').addEventListener('click', (e) => {
        const button = e.target.closest('button');
        if (!button) return;
        if (button.id === 'modal-collab-toggle') {
            const expanded = byId('modal-collab-container').classList.toggle('expanded');
            button.setAttribute('aria-expanded', String(expanded));
        } else if (button.dataset.open === 'reactions') openCollabReactions('item', shownId);
        else if (button.dataset.open === 'conversation') openCollabConversation('item', shownId);
        else if (button.dataset.kind) openThread(button.dataset.kind, button.dataset.id);
    });
    let queued = false;
    const update = () => {
        if (queued || !shownId || !byId('detail-modal-overlay')?.classList.contains('active')) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; render(); });
    };
    ['collab-updated', 'open-conversations-updated', 'tasks-state-updated'].forEach(name => window.addEventListener(name, update));
    document.addEventListener('planStateChanged', update);
}

/** Show the section for an item, closed. Null hides it (a group of options has no single item). */
export function renderItemCollabSection(recordId) {
    const container = byId('modal-collab-container');
    if (!container) return;
    wire();
    if (recordId !== shownId || !byId('detail-modal-overlay')?.classList.contains('active')) {
        container.classList.remove('expanded');
        byId('modal-collab-toggle').setAttribute('aria-expanded', 'false');
    }
    shownId = recordId || null;
    if (shownId) loadPlanChats();
    render();
}

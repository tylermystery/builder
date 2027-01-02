// "What's next", in the plan's status: everything that isn't done yet, for hosts. Pressing a line opens it
// where it can be finished. It lists the same things the status counts (completionStatus.js).
import { state, getRecordById } from '../../state.js';
import { PLAN_ITEM_STATUSES, getPlanItemStatus } from '../../utils/planItemStatus.js';
import { IN_PROGRESS, NEEDS_ATTENTION } from '../../utils/statusWords.js';
import { openHeader } from './headerGlance.js';
import { showPeople } from './peopleList.js';

const FIRST = 6; // the rest after "Show all"
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const DETAILS = {
    date: { empty: 'Set the event date', filled: 'Confirm the event date' },
    goals: { empty: 'Write a description', filled: 'Confirm the description' }
};
let open = false;
let all = false;
let actions = [];

const noted = status => (['needs-attention', 'blocked'].includes(status) ? NEEDS_ATTENTION : ['check', 'in_progress'].includes(status) ? IN_PROGRESS : '');
const press = selector => document.querySelector(selector)?.click();

/** What is left, as { text, note, urgent, run }. What needs attention is first. */
function remaining({ itemIds, entries }) {
    const left = entries.filter(entry => !entry.done);
    const of = type => left.filter(entry => entry.type === type);
    const rows = [];
    for (const detail of of('tasks').filter(({ id }) => DETAILS[id])) {
        const filled = !!state.eventDetails.combined.get(detail.id);
        const place = detail.id === 'date' ? '#summary-event-date' : '#summary-event-notes';
        rows.push({ text: DETAILS[detail.id][filled ? 'filled' : 'empty'], note: noted(detail.status), run: () => { openHeader('about'); press(`${place} ${filled ? '.task-status-btn' : '.event-edit-btn'}`); } });
    }
    for (const task of of('tasks').filter(({ id }) => !DETAILS[id])) {
        rows.push({ text: task.name, note: noted(task.status) || 'Task', run: async () => (await import('../collab/taskCard.js')).openTask(task.id) });
    }
    for (const chat of of('chats')) {
        rows.push({ text: chat.name || 'Open chat', note: 'Chat', run: async () => (await import('../unifiedChatPanel.js')).openUCPConversations(chat.itemIds[0] || null) });
    }
    for (const id of itemIds.filter(each => !state.session.completedItems?.has(each) && !state.session.archivedItems?.has(each))) {
        const record = getRecordById(id);
        const status = PLAN_ITEM_STATUSES.find(each => each.id === getPlanItemStatus(state, id));
        rows.push({ text: record?.fields?.Name || 'Item', note: status?.label || '', run: async () => { if (record) (await import('../modal.js')).showDetailModal(record); } });
    }
    const people = of('rsvps');
    const waiting = people.filter(person => !person.response && person.status === 'none');
    for (const person of people.filter(each => !waiting.includes(each))) rows.push({ text: `RSVP: ${person.name}`, note: noted(person.status), run: () => showPeople(person.id) });
    if (waiting.length) rows.push({ text: waiting.length === 1 ? `${waiting[0].name} hasn’t answered` : `${waiting.length} people haven’t answered`, note: 'RSVP', run: () => showPeople(waiting[0].id) });
    return [...rows.filter(row => row.note === NEEDS_ATTENTION), ...rows.filter(row => row.note !== NEEDS_ATTENTION)];
}

function draw(rows) {
    const button = document.getElementById('whats-next-btn');
    const list = document.getElementById('whats-next-list');
    if (!button || !list) return;
    if (!button.onclick) {
        button.onclick = () => { open = !open; if (!open) all = false; draw(actions); };
        list.onclick = event => {
            const row = event.target.closest('button');
            if (!row) return;
            event.stopPropagation();
            if (row.dataset.all !== undefined) { all = true; draw(actions); list.querySelectorAll('button')[FIRST]?.focus(); return; }
            void Promise.resolve(actions[row.dataset.row]?.run()).catch(error => console.error('[What’s next]', error));
        };
    }
    actions = rows;
    button.hidden = !rows.length;
    button.setAttribute('aria-expanded', String(open));
    list.hidden = !open || !rows.length;
    if (list.hidden) { list.replaceChildren(); return; }
    const shown = all || rows.length <= FIRST + 1 ? rows : rows.slice(0, FIRST);
    const html = shown.map(({ text, note }, index) => `<li><button type="button" data-row="${index}"${note === NEEDS_ATTENTION ? ' class="is-urgent"' : ''}><span>${esc(text)}</span>${note ? `<small>${esc(note)}</small>` : ''}</button></li>`).join('')
        + (shown.length < rows.length ? `<li><button type="button" class="whats-next-all" data-all>Show all ${rows.length}</button></li>` : '');
    if (list._drawn === html && list.firstElementChild) return;
    const focused = list.contains(document.activeElement) ? [...list.querySelectorAll('button')].indexOf(document.activeElement) : -1;
    list.innerHTML = list._drawn = html;
    if (focused >= 0) (list.querySelectorAll('button')[focused] || button).focus({ preventScroll: true });
}

/** @param {{ itemIds: string[], entries: object[] }|null} left - null while it isn't known, or for guests */
export function updateWhatsNext(left) {
    draw(left ? remaining(left) : []);
}

/** Shown with the plan's status, when someone goes there from the top of the plan. */
export function openWhatsNext() { open = true; draw(actions); }

/** Closed again for the next plan. */
export function closeWhatsNext() { open = false; all = false; }

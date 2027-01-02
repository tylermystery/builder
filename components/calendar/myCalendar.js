// The calendar: someone's tasks, their plans' dates, their RSVPs and stores' public events, with a switch
// for each kind, project and store. What is switched on is also what their calendar app gets
// (utils/calendarEntries.mjs). Signed-out visitors see the open store's public events.
import { showUserModal } from '../../auth.js';
import { planText } from '../../utils/planWording.js';
import { isLate as isPast, minutesInto, timeWords } from '../../utils/dueTime.mjs';
import { shortTimeRange } from '../../utils/itemTimes.mjs';
import { ALL_STORES, NO_STORE, addDays, entryPath, isShown, lastDay, subscribedEntries } from '../../utils/calendarEntries.mjs';
import { TASK_WORDS } from '../../utils/statusWords.js';
import { isSignedIn, loadCalendar, openStore, publicCalendar, savePrefs, saveTask } from './calendarData.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const VIEW_KEY = 'wtfCalendarView';
const ICON = { task: '☐', event: '📅', rsvp: '🎟️', store: '🏪' };
const KIND = { task: 'Task', event: 'Your event', rsvp: 'RSVP', store: 'Public event' };
const ANSWER = { yes: 'Going', maybe: 'Maybe', no: 'Not going' };
const STATUS = { ...TASK_WORDS, archived: 'Archived' };
const COLOURS = 8, IN_CELL = 3, IN_LIST = 40, IN_TRAY = 12;

const localDay = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const asDate = day => new Date(`${day}T12:00:00`);
const say = (day, options) => asDate(day).toLocaleDateString(undefined, options);
const longDay = day => say(day, { weekday: 'long', month: 'long', day: 'numeric', ...(day.slice(0, 4) !== localDay().slice(0, 4) && { year: 'numeric' }) });
const weekStart = day => addDays(day, -asDate(day).getDay());
const clock = minutes => `${Math.floor(minutes / 60) % 24}:${String(minutes % 60).padStart(2, '0')}`;
const timeOf = entry => (entry.start === null ? '' : shortTimeRange(clock(entry.start), clock(entry.start + entry.minutes)));
const timeIn = entry => (entry.start === null || entry.start === undefined ? null : clock(entry.start).padStart(5, '0'));
const colourOf = entry => { let sum = 0; for (const letter of entry.planId || entry.storeId || entry.id) sum = (sum * 31 + letter.charCodeAt(0)) % 9973; return sum % COLOURS; };
const keyOf = entry => `${entry.kind}:${entry.id}`;

let data = null, owner = null; // kept for the next time it is opened, for the same person
const who = () => { try { return localStorage.getItem('jwt')?.slice(-24) || ''; } catch { return ''; } };

export function openMyCalendar({ trigger } = {}) {
    if (document.getElementById('my-calendar')) return;
    if (owner !== who()) data = null;
    owner = who();
    const today = localDay();
    let view = 'month', day = today, listed = IN_LIST, allTray = new Set(), problem = '', note = null, loading = false, saving = Promise.resolve(), closed = false;
    try { view = ['month', 'week', 'list'].includes(localStorage.getItem(VIEW_KEY)) ? localStorage.getItem(VIEW_KEY) : 'month'; } catch { /* month */ }

    const dialog = document.createElement('dialog');
    dialog.id = 'my-calendar';
    dialog.className = 'my-calendar';
    dialog.setAttribute('aria-labelledby', 'mycal-title');
    dialog.innerHTML = `
        <header class="mycal-head">
            <h2 id="mycal-title">My calendar</h2>
            <div class="mycal-nav"><button type="button" class="mycal-btn" data-go="today">Today</button><button type="button" class="mycal-round" data-go="back" aria-label="Earlier">‹</button><button type="button" class="mycal-round" data-go="next" aria-label="Later">›</button><strong class="mycal-when" aria-live="polite"></strong></div>
            <div class="mycal-views" role="group" aria-label="View">${['month', 'week', 'list'].map(name => `<button type="button" data-view="${name}">${name[0].toUpperCase()}${name.slice(1)}</button>`).join('')}</div>
            <button type="button" class="mycal-btn mycal-filter-btn" data-filters aria-expanded="false" aria-controls="mycal-filters">Show…</button>
            <button type="button" class="mycal-btn mycal-sync-btn" data-sync hidden>↗ Google Calendar</button>
            <button type="button" class="mycal-x" data-close aria-label="Close calendar">&times;</button>
        </header>
        <div class="mycal-body">
            <aside class="mycal-side" id="mycal-filters" aria-label="What is shown"></aside>
            <div class="mycal-main" tabindex="-1"></div>
            <div class="mycal-trays"></div>
        </div>
        <footer class="mycal-note-bar" role="status" hidden></footer>`;
    const find = selector => dialog.querySelector(selector);
    const main = find('.mycal-main'), side = find('.mycal-side'), trays = find('.mycal-trays'), noteBar = find('.mycal-note-bar');
    const byKey = key => data?.entries.find(entry => keyOf(entry) === key);
    const order = (a, b) => (a.start ?? -1) - (b.start ?? -1) || (a.kind === 'task') - (b.kind === 'task') || a.title.localeCompare(b.title);
    const shown = () => data.entries.filter(entry => isShown(entry, data.prefs));

    function byDay(entries, from, to) {
        const days = new Map();
        for (const entry of entries) {
            if (!entry.date) continue;
            for (let at = entry.date < from ? from : entry.date, end = lastDay(entry); at <= end && at <= to; at = addDays(at, 1)) days.set(at, [...days.get(at) || [], entry]);
        }
        days.forEach(list => list.sort(order));
        return days;
    }

    // ----- Pieces
    const isLate = entry => entry.kind === 'task' && !entry.done && isPast(entry.date, timeIn(entry));
    const label = entry => [KIND[entry.kind], entry.title, timeOf(entry), entry.planName !== entry.title && entry.planName, entry.kind === 'task' ? STATUS[entry.status] : ANSWER[entry.answer] || (entry.kind === 'rsvp' ? 'Not answered' : ''), isLate(entry) && 'Overdue'].filter(Boolean).join(', ');
    const classes = entry => `mycal-c${colourOf(entry)} is-${entry.kind}${entry.done ? ' is-done' : ''}${isLate(entry) ? ' is-late' : ''}`;
    const icon = entry => (entry.kind === 'task' && entry.done ? '☑' : ICON[entry.kind]);
    const drag = entry => (entry.kind === 'task' && entry.canEdit ? ' draggable="true"' : '');
    const chip = entry => `<button type="button" class="mycal-chip ${classes(entry)}" data-entry="${esc(keyOf(entry))}" aria-label="${esc(label(entry))}" title="${esc(label(entry))}"${drag(entry)}><span aria-hidden="true">${icon(entry)}</span> <span class="mycal-chip-name">${esc(entry.title)}</span></button>`;
    const row = (entry, { date = false } = {}) => `<li><button type="button" class="mycal-entry ${classes(entry)}" data-entry="${esc(keyOf(entry))}"${drag(entry)}><span class="mycal-icon" aria-hidden="true">${icon(entry)}</span><span class="mycal-entry-text"><b>${esc(entry.title)}</b><small>${[
        date && entry.date ? say(entry.date, { month: 'short', day: 'numeric' }) : '', timeOf(entry), entry.planName && entry.planName !== entry.title ? entry.planName : '', entry.storeName,
        entry.kind === 'task' ? (entry.status === 'pending' ? '' : STATUS[entry.status]) : ANSWER[entry.answer] || (entry.kind === 'rsvp' ? 'Not answered yet' : '')].filter(Boolean).map(esc).join(' · ')}</small></span>${entry.priority === 'high' ? '<span class="mycal-high">High</span>' : ''}</button></li>`;
    const rows = (entries, options) => `<ul class="mycal-list">${entries.map(entry => row(entry, options)).join('')}</ul>`;

    // ----- Views
    function drawMonth(entries) {
        const first = `${day.slice(0, 7)}-01`;
        const from = weekStart(first), monthEnd = localDay(new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0, 12)), to = addDays(weekStart(monthEnd), 6);
        const days = byDay(entries, from, to);
        let cells = '';
        for (let at = from; at <= to; at = addDays(at, 1)) {
            const list = days.get(at) || [];
            cells += `<div class="mycal-day${at.slice(0, 7) === day.slice(0, 7) ? '' : ' is-other'}${at === today ? ' is-today' : ''}${at === day ? ' is-picked' : ''}" data-drop="${at}">
                <button type="button" class="mycal-num" data-day="${at}" aria-pressed="${at === day}" aria-label="${esc(longDay(at))}${list.length ? `, ${list.length} ${list.length === 1 ? 'entry' : 'entries'}` : ''}"><span>${Number(at.slice(8))}</span><span class="mycal-dots" aria-hidden="true">${list.slice(0, 4).map(entry => `<i class="${classes(entry)}"></i>`).join('')}</span></button>
                <div class="mycal-chips">${list.slice(0, list.length > IN_CELL + 1 ? IN_CELL : IN_CELL + 1).map(chip).join('')}${list.length > IN_CELL + 1 ? `<button type="button" class="mycal-more" data-day="${at}">${list.length - IN_CELL} more</button>` : ''}</div></div>`;
        }
        const picked = days.get(day) || [];
        main.innerHTML = `<div class="mycal-weekdays" aria-hidden="true">${[0, 1, 2, 3, 4, 5, 6].map(n => `<span>${say(addDays(from, n), { weekday: 'short' })}</span>`).join('')}</div><div class="mycal-grid">${cells}</div>
            <section class="mycal-agenda" aria-live="polite"><h3>${esc(day === today ? `Today, ${say(day, { month: 'long', day: 'numeric' })}` : longDay(day))}</h3>${picked.length ? rows(picked) : '<p class="mycal-quiet">Nothing on this day.</p>'}</section>`;
    }
    function drawWeek(entries) {
        const from = weekStart(day), days = byDay(entries, from, addDays(from, 6));
        main.innerHTML = `<div class="mycal-week">${[0, 1, 2, 3, 4, 5, 6].map(n => { const at = addDays(from, n), list = days.get(at) || []; return `<section class="mycal-week-day${at === today ? ' is-today' : ''}" data-drop="${at}"><h3>${esc(say(at, { weekday: 'short', day: 'numeric' }))}</h3>${list.length ? rows(list) : '<p class="mycal-quiet">–</p>'}</section>`; }).join('')}</div>`;
    }
    function drawList(entries) {
        const coming = entries.filter(entry => entry.date && lastDay(entry) >= day).sort((a, b) => a.date.localeCompare(b.date) || order(a, b));
        let at = null;
        main.innerHTML = coming.length ? coming.slice(0, listed).map(entry => { const head = entry.date !== at ? `${at ? '</ul>' : ''}<h3 class="mycal-list-day">${esc(entry.date === today ? 'Today' : longDay(entry.date))}</h3><ul class="mycal-list">` : ''; at = entry.date; return head + row(entry); }).join('') + '</ul>'
            + (coming.length > listed ? `<button type="button" class="mycal-btn" data-longer>Show more</button>` : '') : `<p class="mycal-quiet">Nothing coming up from ${esc(longDay(day))}.</p>`;
    }

    function drawTrays(entries) {
        const tray = (id, title, list, options) => (!list.length ? '' : `<section class="mycal-tray" data-drop="${id === 'undated' ? 'none' : ''}"><h3>${title} <span>${list.length}</span></h3>${rows(allTray.has(id) ? list : list.slice(0, IN_TRAY), options)}${list.length > IN_TRAY && !allTray.has(id) ? `<button type="button" class="mycal-link-btn" data-tray="${id}">Show all ${list.length}</button>` : ''}</section>`);
        const tasks = entries.filter(entry => entry.kind === 'task');
        const undated = tasks.filter(entry => !entry.date).sort((a, b) => b.mine - a.mine || a.planName.localeCompare(b.planName) || order(a, b));
        trays.innerHTML = tray('late', 'Overdue', tasks.filter(isLate).sort((a, b) => b.date.localeCompare(a.date)), { date: true })
            + tray('undated', 'No date yet', undated) + (undated.length ? '<p class="mycal-quiet mycal-drag-tip"><span class="mycal-drag-words">Drag one onto a day, or </span><span>open one to choose a date.</span> Tasks without a date don’t go to Google.</p>' : '');
    }

    function drawSide() {
        if (data.signedOut) {
            side.innerHTML = '<div class="mycal-sign-in"><p>These are public events. Sign in to see your own tasks, plans and RSVPs here, and in Google Calendar.</p><button type="button" class="mycal-main-btn" data-sign-in>Sign in</button></div>'.replace('plans', planText('{plans}'));
            return;
        }
        const { prefs, plans, stores } = data;
        const count = test => data.entries.filter(test).length;
        const box = (attributes, on, name, number, extra = '') => `<label class="mycal-switch${extra}"><input type="checkbox" ${attributes}${on ? ' checked' : ''}><span>${name}</span>${number === null ? '' : `<small>${number}</small>`}</label>`;
        const here = openStore();
        const publicOnes = [...stores.filter(({ id }) => prefs.publicStores.includes(id)), ...(here && !prefs.publicStores.includes(here.id) ? [here] : [])];
        const groups = new Map();
        for (const plan of plans) groups.set(plan.storeId || NO_STORE, [...groups.get(plan.storeId || NO_STORE) || [], plan]);
        for (const entry of data.entries) if (!entry.planId && entry.kind === 'rsvp' && !groups.has(entry.storeId || NO_STORE)) groups.set(entry.storeId || NO_STORE, []);
        const storeName = id => (id === NO_STORE ? 'No store' : stores.find(store => store.id === id)?.name || 'A store');
        side.innerHTML = `<fieldset><legend>Show</legend>
                ${box('data-kind="tasks"', prefs.tasks, 'My tasks', count(entry => entry.kind === 'task' && entry.mine && !entry.done))}
                ${box(`data-kind="others"${prefs.tasks ? '' : ' disabled'}`, prefs.others, planText('Everyone’s tasks on my {plans}'), null, ' is-under')}
                ${box(`data-kind="done"${prefs.tasks ? '' : ' disabled'}`, prefs.done, 'Finished tasks', null, ' is-under')}
                ${box('data-kind="events"', prefs.events, 'Events I’m hosting', count(entry => entry.kind === 'event'))}
                ${box('data-kind="rsvps"', prefs.rsvps, 'RSVPs and invitations', count(entry => entry.kind === 'rsvp'))}
                ${publicOnes.map(({ id, name }) => box(`data-public="${esc(id)}"`, prefs.publicStores.includes(id), `Public events at ${esc(name)}`, null)).join('')}
                ${box(`data-public="${ALL_STORES}"`, prefs.publicStores.includes(ALL_STORES), 'Public events at every store', null)}</fieldset>
            ${groups.size ? `<fieldset><legend>${planText('Stores and {plans}')}</legend>${[...groups].sort(([a], [b]) => (a === NO_STORE) - (b === NO_STORE) || storeName(a).localeCompare(storeName(b))).map(([id, list]) => {
                const on = !prefs.hiddenStores.includes(id);
                return `<div class="mycal-store">${box(`data-store="${esc(id)}"`, on, `<b>${esc(storeName(id))}</b>`, null)}${list.map(plan => box(`data-plan="${esc(plan.id)}"${on ? '' : ' disabled'}`, !prefs.hiddenPlans.includes(plan.id), `<i class="mycal-dot mycal-c${colourOf({ planId: plan.id })}"></i>${esc(plan.name)}`, count(entry => entry.planId === plan.id && !(entry.done && !prefs.done)), ' is-under')).join('')}</div>`;
            }).join('')}</fieldset>` : ''}`;
    }

    function drawNote() {
        noteBar.hidden = !note;
        noteBar.innerHTML = note ? `<span>${esc(note.text)}</span>${note.undo ? '<button type="button" data-undo>Undo</button>' : ''}` : '';
    }
    let noteTimer = null;
    function tell(text, undo = null) { clearTimeout(noteTimer); note = { text, undo }; drawNote(); noteTimer = setTimeout(() => { note = null; drawNote(); }, undo ? 9000 : 5000); }

    function draw({ sides = true } = {}) {
        if (closed) return;
        const focused = dialog.contains(document.activeElement) ? document.activeElement : null;
        const again = focused && ['data-entry', 'data-day', 'data-kind', 'data-public', 'data-store', 'data-plan'].map(name => focused.hasAttribute(name) && `${focused.className ? `.${focused.className.split(' ')[0]}` : ''}[${name}="${CSS.escape(focused.getAttribute(name))}"]`).find(Boolean);
        dialog.querySelectorAll('[data-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.view === view)));
        const from = weekStart(day), to = addDays(from, 6);
        find('.mycal-when').textContent = view === 'month' ? say(day, { month: 'long', year: 'numeric' }) : view === 'week' ? `${say(from, { month: 'short', day: 'numeric' })} – ${say(to, { month: 'short', day: 'numeric' })}` : `From ${say(day, { month: 'short', day: 'numeric' })}`;
        main.setAttribute('aria-busy', String(loading));
        if (!data) {
            main.innerHTML = problem ? `<div class="mycal-empty"><p>${esc(problem)}</p><button type="button" class="mycal-btn" data-retry>Try again</button></div>` : '<p class="mycal-empty">Loading your calendar…</p>';
            return;
        }
        find('[data-sync]').hidden = !!data.signedOut;
        find('#mycal-title').textContent = data.signedOut ? 'Events calendar' : 'My calendar';
        const entries = shown();
        ({ month: drawMonth, week: drawWeek, list: drawList })[view](entries);
        if (data.signedOut) trays.innerHTML = ''; else drawTrays(entries);
        if (!data.signedOut && !data.entries.length) main.insertAdjacentHTML('afterbegin', `<p class="mycal-tip">${planText('Nothing here yet. Tasks given to you, your {plans} with a date, and your RSVPs show up by themselves.')}${data.prefs.others ? '' : planText(' Turn on “Everyone’s tasks on my {plans}” to see tasks nobody was given.')}</p>`);
        if (sides) { const top = side.scrollTop; drawSide(); side.scrollTop = top; }
        if (again) dialog.querySelector(again)?.focus({ preventScroll: true });
    }

    async function load() {
        const switches = data?.prefs;
        loading = true;
        problem = '';
        draw();
        try {
            if (isSignedIn()) {
                const next = await loadCalendar();
                // A switch pressed meanwhile stays; its own save is on the way.
                data = switches && data.prefs !== switches ? { ...next, prefs: data.prefs } : next;
            }
            else {
                data = publicCalendar();
                for (let tries = 0; !data.ready && tries < 20 && !closed; tries += 1) { await new Promise(resolve => setTimeout(resolve, 500)); data = publicCalendar(); }
            }
        } catch (error) {
            if (error.status === 401) data = publicCalendar(); // the sign-in ran out
            else if (data) tell(error.message); else problem = error.message;
        }
        loading = false;
        draw();
    }

    /** Switches change at once; the save follows, in order. Some need more than what was loaded. */
    function change(prefs, { more = false } = {}) {
        const before = data.prefs;
        data.prefs = { ...before, ...prefs };
        draw();
        const wanted = data.prefs;
        saving = saving.then(() => savePrefs(wanted)).then(() => { if (more) return load(); }, () => { if (data.prefs === wanted) { data.prefs = before; draw(); } tell('That switch couldn’t be saved. Please try again.'); });
    }

    async function setTask(entry, fields, text, { undoable = true } = {}) {
        const before = { date: entry.date, start: entry.start, status: entry.status, done: entry.done };
        const [dated, timed] = ['DueDate', 'DueTime'].map(key => Object.hasOwn(fields, key));
        const time = timeIn(entry); // goes with the date when that is taken away
        const back = { ...(dated && { DueDate: before.date }), ...((timed || (dated && time)) && { DueTime: time }), ...(fields.Status && { Status: before.status }) };
        if (Object.hasOwn(fields, 'DueDate')) entry.date = fields.DueDate;
        if (Object.hasOwn(fields, 'DueTime')) entry.start = minutesInto(fields.DueTime);
        if (!entry.date) entry.start = null; // a time is for a day
        if (fields.Status) Object.assign(entry, { status: fields.Status, done: fields.Status === 'completed' });
        draw();
        try {
            await saveTask(entry, fields);
            tell(text, undoable ? () => setTask(entry, back, 'Undone.', { undoable: false }) : null);
        } catch (error) { Object.assign(entry, before); draw(); tell(error.message); }
    }
    /** Another day keeps the time, unless a time is given too. */
    const moveTo = (entry, date, time = timeIn(entry)) => {
        if (entry.date === date && timeIn(entry) === time) return;
        const fields = { ...(entry.date !== date && { DueDate: date }), ...(timeIn(entry) !== time && { DueTime: time }) };
        void setTask(entry, fields, date ? `“${entry.title}” is due ${say(date, { weekday: 'short', month: 'short', day: 'numeric' })}${time ? ` at ${timeWords(date, time)}` : ''}.` : `“${entry.title}” has no date now.`);
    };

    function openEntry(entry) {
        const sheet = document.createElement('dialog');
        sheet.className = 'mycal-sheet mycal-detail';
        sheet.setAttribute('aria-labelledby', 'mycal-entry-title');
        const isTask = entry.kind === 'task';
        sheet.innerHTML = `<header class="mycal-sheet-head"><h3 id="mycal-entry-title">${esc(entry.title)}</h3><button type="button" class="mycal-x" data-close aria-label="Close">&times;</button></header>
            <p class="mycal-kind">${[KIND[entry.kind], entry.planName !== entry.title && entry.planName, entry.storeName].filter(Boolean).map(esc).join(' · ')}</p>
            ${entry.date && !(isTask && entry.canEdit) ? `<p>${esc(longDay(entry.date))}${timeOf(entry) ? `, ${esc(timeOf(entry))}` : ''}</p>` : ''}${entry.where ? `<p>📍 ${esc(entry.where)}</p>` : ''}
            <p>${esc(isTask ? [STATUS[entry.status], entry.priority && `${entry.priority[0].toUpperCase()}${entry.priority.slice(1)} priority`, isLate(entry) && 'Overdue'].filter(Boolean).join(' · ') : ANSWER[entry.answer] || (entry.kind === 'rsvp' ? 'You haven’t answered yet' : ''))}</p>
            ${isTask && entry.canEdit ? `<div class="mycal-date"><label>Due <input type="date" value="${entry.date || ''}"></label><label>Time <input type="time" value="${timeIn(entry) || ''}"${entry.date ? '' : ' disabled'} title="Optional, Pacific time"></label></div>` : ''}
            <div class="mycal-row">${isTask && entry.canEdit ? `<button type="button" class="mycal-btn" data-done>${entry.done ? '↺ Open again' : '✓ Mark done'}</button>` : ''}<a class="mycal-main-btn" href="${esc(entryPath(entry))}">${entry.kind === 'store' || !entry.planId ? 'See the event' : planText(isTask ? 'Open in its {plan}' : entry.kind === 'rsvp' ? 'Open the event' : 'Open the {plan}')}</a></div>`;
        sheet.addEventListener('click', event => {
            if (event.target === sheet || event.target.closest('[data-close]')) sheet.close();
            if (event.target.closest('[data-done]')) { sheet.close(); void setTask(entry, { Status: entry.done ? 'pending' : 'completed' }, entry.done ? `“${entry.title}” is open again.` : `“${entry.title}” is done.`); }
        });
        // Typing a date passes through others, so it is saved when the sheet closes.
        sheet.addEventListener('close', () => { const [input, clockInput] = ['date', 'time'].map(type => sheet.querySelector(`input[type="${type}"]`)); const date = input?.value || null; sheet.remove(); if (input && input.validity.valid && clockInput.validity.valid) moveTo(entry, date, (date && clockInput.value) || null); }, { once: true });
        sheet.querySelector('input[type="date"]')?.addEventListener('input', event => { sheet.querySelector('input[type="time"]').disabled = !event.target.value; });
        document.body.append(sheet);
        sheet.showModal();
    }

    // ----- Doing things
    const step = by => { if (view === 'month') { const [year, month] = day.split('-').map(Number); const first = new Date(year, month - 1 + by, 1, 12); day = localDay(first).slice(0, 7) === today.slice(0, 7) ? today : localDay(first); } else day = addDays(day, by * 7); listed = IN_LIST; draw({ sides: false }); };
    dialog.addEventListener('click', async event => {
        const on = name => event.target.closest(`[data-${name}]`);
        const entry = on('entry') && byKey(on('entry').dataset.entry);
        if (entry) openEntry(entry);
        else if (on('close')) dialog.close();
        else if (on('go')) { const { go } = on('go').dataset; if (go === 'today') { day = today; draw({ sides: false }); } else step(go === 'back' ? -1 : 1); }
        else if (on('view')) { ({ view } = on('view').dataset); listed = IN_LIST; try { localStorage.setItem(VIEW_KEY, view); } catch { /* month next time */ } draw({ sides: false }); }
        else if (on('day')) { day = on('day').dataset.day; draw({ sides: false }); if (!on('day').isConnected) main.querySelector('.mycal-agenda')?.scrollIntoView({ block: 'nearest' }); }
        else if (on('filters')) { const open = dialog.classList.toggle('shows-filters'); on('filters').setAttribute('aria-expanded', String(open)); }
        else if (on('longer')) { listed += IN_LIST; draw({ sides: false }); }
        else if (on('tray')) { allTray.add(on('tray').dataset.tray); draw({ sides: false }); }
        else if (on('retry')) void load();
        else if (on('undo')) { const { undo } = note; note = null; drawNote(); void undo(); }
        else if (on('sign-in')) { dialog.close(); showUserModal(); }
        else if (on('sync')) {
            const { openSync } = await import('./calendarSync.js').catch(() => ({}));
            if (openSync) openSync({ link: data.link, count: subscribedEntries(data.entries, data.prefs).length, onChange: link => { data.link = link; } });
            else tell('That didn’t open. Check your connection and try again.');
        }
    });
    side.addEventListener('change', event => {
        const { kind, public: store, store: group, plan } = event.target.dataset;
        const on = event.target.checked;
        const without = (list, id, keep) => (keep ? [...list.filter(one => one !== id), id] : list.filter(one => one !== id));
        if (kind) change({ [kind]: on }, { more: kind === 'others' && on });
        else if (store) change({ publicStores: without(data.prefs.publicStores, store, on) }, { more: on });
        else if (group) change({ hiddenStores: without(data.prefs.hiddenStores, group, !on) });
        else if (plan) change({ hiddenPlans: without(data.prefs.hiddenPlans, plan, !on) });
    });

    // Tasks can be dragged to another day, from the list of those without one, or back to it.
    let dragged = null;
    dialog.addEventListener('dragstart', event => {
        dragged = byKey(event.target.closest?.('[data-entry]')?.dataset.entry || '') || null;
        if (dragged) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', dragged.title); }
    });
    const target = event => (dragged ? event.target.closest?.('[data-drop]:not([data-drop=""])') : null);
    dialog.addEventListener('dragover', event => { const over = target(event); dialog.querySelectorAll('.is-over').forEach(one => one !== over && one.classList.remove('is-over')); if (over) { event.preventDefault(); over.classList.add('is-over'); } });
    dialog.addEventListener('drop', event => { const over = target(event); if (!over) return; event.preventDefault(); const entry = dragged; dragged = null; moveTo(entry, over.dataset.drop === 'none' ? null : over.dataset.drop); });
    dialog.addEventListener('dragend', () => { dragged = null; dialog.querySelectorAll('.is-over').forEach(one => one.classList.remove('is-over')); });

    const address = on => { const url = new URL(location.href); if (on) url.searchParams.set('calendar', '1'); else url.searchParams.delete('calendar'); history.replaceState(history.state, '', url); };
    dialog.addEventListener('close', () => { closed = true; clearTimeout(noteTimer); dialog.remove(); address(false); if (trigger?.isConnected) trigger.focus({ preventScroll: true }); }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    address(true);
    void load();
}

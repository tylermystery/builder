// The organizing board: several plans side by side over the whole screen, each with its tasks and chats.
// Dragging a card onto another puts it under that one; dropping it between cards moves it there, in the same
// plan or another. Tasks are grouped by priority, so a drop in another group changes that, and a drop on one of the
// plan's items links it. Each column can show everything, only tasks, only what is open, or what belongs to one
// item. On a phone one plan shows at a time and “Move to…” does the same. Loaded when first opened.
//
// The rules are in utils/chatBoard.mjs and what is saved in boardActions.js. A drop shows straight away and is
// saved in turn; afterwards the plans it touched are read again.
import { getRecordById, state } from '../../state.js';
import { planText } from '../../utils/planWording.js';
import { fetchTaskMoveDestinations } from '../../api.js';
import { fillPlanChoices } from '../../utils/recentPlans.js';
import { getTaskCollaboratorLabels } from '../../utils/taskCollaborators.js';
import { readChats } from '../../utils/chatNews.js';
import { dueWords, isTaskLate } from '../../utils/dueTime.mjs';
import { PRIORITY_ORDER, taskPriority } from '../../utils/taskPriority.js';
import { applyDrop, cardFor, dropDone, dropHint, isAbout, itemCounts, matchesSearch, messageText, planCards, planDrop } from '../../utils/chatBoard.mjs';
import { TASK_STATUSES, taskStatusLabel } from '../collab/taskCard.js';
import { openStatusMenu } from '../collab/statusMenu.js';
import { itemName, missingPeople, openPlanNow, readPlan, saveDone, saveDrop, saveTaskFields, sendReply } from './boardActions.js';

const PLANS_KEY = 'wtfBoardPlans';
const VIEWS_KEY = 'wtfBoardViews';
const ITEMS_KEY = 'wtfBoardItems';
const VIEWS = { all: 'All', tasks: 'Tasks', open: 'Open' };
const MOST_PLANS = 6;
const MOST_UNDO = 20;
const DRAG_FROM = 6;
const AWAY_MS = 60 * 1000;
const CATCH_UP_MS = 1500;
const phone = window.matchMedia('(max-width: 760px)');

let board = null; // everything about the open board; null when it is closed

function el(tag, props = {}, ...children) {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (key === 'data') Object.assign(element.dataset, value);
        else if (key === 'class') element.className = value;
        else if (key.startsWith('aria-') || key === 'role') element.setAttribute(key, value);
        else if (value !== undefined) element[key] = value;
    }
    element.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
    return element;
}

const button = (className, label, props = {}, ...children) => el('button', { type: 'button', class: className, 'aria-label': label, title: label, ...props }, ...children);
const savedPlans = () => { try { const ids = JSON.parse(localStorage.getItem(PLANS_KEY) || '[]'); return Array.isArray(ids) ? ids.filter(id => /^rec\w+$/.test(id)) : []; } catch { return []; } };
const rememberPlans = () => { try { localStorage.setItem(PLANS_KEY, JSON.stringify(board.columns.filter(id => id !== board.openId))); } catch { /* chosen again next time */ } };
const savedViews = () => { try { const views = JSON.parse(localStorage.getItem(VIEWS_KEY) || '{}'); return new Map(Object.entries(views || {}).filter(([, view]) => VIEWS[view])); } catch { return new Map(); } };
const keep = (key, value) => { try { localStorage.setItem(key, value); } catch { /* as usual next time */ } };
/** What a column shows: one of VIEWS, and only what belongs to an item (null: to none; undefined: everything). */
const viewOf = planId => board.views.get(planId) || 'all';
const itemOf = planId => board.onItem.get(planId);
const people = card => (card.taskId ? getTaskCollaboratorLabels(card.planId, card.taskId) : []);
const isNew = id => String(id || '').startsWith('new:');

// ===== The plans, as read and as they will be =====

/** The plans with every drop that isn't read back yet. */
const shown = () => board.ops.reduce((plans, op) => op.apply(plans), board.plans);
const findCard = (planId, key, plans = shown()) => plans.has(planId) ? cardFor(plans.get(planId), key) : null;

/** Cards that are being saved can't be picked up or dropped on until they are. */
function isLocked(card) {
    return !!board.undoing || isNew(card.taskId) || isNew(card.rootId) || board.ops.some(op => !op.settled && op.keys.has(card.key));
}

async function loadPlan(planId) {
    board.problems.delete(planId);
    board.loading.add(planId);
    draw();
    const mine = board;
    try {
        const plan = await readPlan(planId);
        if (board !== mine) return;
        if (!plan) throw new Error(planText('This {plan} could not be read.'));
        board.plans = new Map(board.plans).set(planId, plan);
        if (board.names.get(planId) !== plan.name) board.names.set(planId, plan.name);
    } catch (error) {
        console.error('[Board] Could not read a plan:', error);
        if (board === mine) board.problems.set(planId, error.message || 'This could not be read.');
    } finally {
        if (board === mine) { board.loading.delete(planId); draw(); }
    }
}

/** A few at a time: every plan takes several reads, and there is a limit to how many are answered at once. */
async function loadPlans(ids) {
    const waiting = [...ids];
    const next = async () => { while (waiting.length && board) await loadPlan(waiting.shift()); };
    await Promise.all([next(), next()]);
}

/** Once everything is saved, read what it touched again. Until that is here the board keeps showing what was done. */
async function readBack() {
    const mine = board;
    const settled = [...board.ops];
    const ids = [...new Set(settled.flatMap(op => op.plans))].filter(id => board.plans.has(id));
    const fresh = new Map();
    const read = list => Promise.all(list.map(id => readPlan(id).then(plan => { if (plan) fresh.set(id, plan); }, error => { fresh.delete(id); console.warn('[Board] Could not read a plan again:', error.message); })));
    await read(ids);
    // Storage can list a plan as it was for a moment after a move. Until it has caught up, what was done is shown.
    const late = () => settled.filter(op => op.landed && !op.landed(fresh)).flatMap(op => op.plans);
    for (let tries = 0; late().length && tries < 2; tries++) {
        await new Promise(resolve => setTimeout(resolve, CATCH_UP_MS));
        if (board !== mine || board.running) return;
        await read([...new Set(late())].filter(id => ids.includes(id)));
    }
    for (const id of late()) fresh.delete(id);
    if (board !== mine || board.running) return; // something else is being saved: read after that
    const after = shown();
    board.plans = new Map([...board.plans].map(([id, plan]) => [id, fresh.get(id) || after.get(id) || plan]));
    board.ops = board.ops.filter(op => !settled.includes(op));
    draw();
}

/** Save something in its turn. */
function enqueue(op) {
    const mine = board;
    board.ops.push(op);
    board.running += 1;
    draw();
    board.queue = board.queue.then(() => op.run()).catch(error => { console.error('[Board]', error); say(error.message || 'That couldn’t be saved. Please try again.', { bad: true }, mine); op.apply = plans => plans; })
        .then(() => { op.settled = true; mine.running -= 1; })
        .then(() => {
            if (mine.running) { if (board === mine) draw(); return null; }
            if (board !== mine) { mine.onSaved?.(); return null; }
            draw();
            return readBack();
        });
    return board.queue;
}

// ===== What is said, and Undo =====

function say(text, { bad = false, busy = false } = {}, mine = board) {
    if (board !== mine || !board) return;
    board.note = { text, bad, busy };
    drawBar();
}

function keepUndo(text, undo) {
    board.undo.push({ text, undo });
    if (board.undo.length > MOST_UNDO) board.undo.shift();
}

async function undoLast() {
    if (!board || board.undoing || board.running) return;
    const last = board.undo.pop();
    if (!last) return;
    board.undoing = true;
    say('Undoing…', { busy: true });
    const plans = last.plans;
    let failed = 0;
    await enqueue({ plans, keys: new Set(), apply: each => each, run: async () => { failed = await last.undo(); } });
    if (!board) return;
    board.undoing = false;
    say(failed ? 'Some of it couldn’t be undone. What you see now is how it is saved.' : last.invited ? 'Undone. The invitations that were sent still stand.' : 'Undone.', { bad: !!failed });
    draw();
}

// ===== Dropping =====

const keysOf = op => new Set([...op.entries.flatMap(entry => [entry.key, ...entry.takes.map(id => `task:${id}`), ...(entry.replyOf ? [entry.homeKey, entry.messageId] : [])]), ...(op.under ? [op.under.key] : [])]);

/** Do what a drop says, after asking about what can't simply be undone: who sees it, and who loses their task. */
async function drop(op) {
    const mine = board;
    board.picked.clear();
    let answer = {};
    let missing = [];
    if (op.entries.some(entry => entry.crossing && entry.takes.some(id => getTaskCollaboratorLabels(entry.planId, id).length))) {
        say('Checking who is on it…', { busy: true });
        try { missing = await missingPeople(op); } catch (error) { say(error.message, { bad: true }, mine); draw(); return; }
        if (board !== mine) return;
        say('');
    }
    if (op.exposes.length || missing.length) {
        const choice = await ask(op, missing);
        if (board !== mine) return;
        if (!choice) { say('Nothing was moved.'); draw(); return; }
        answer = { choice: missing.length ? choice : undefined, agreed: missing.map(person => person.label) };
    }
    // What was just moved into a column must not be hidden there.
    if (op.entries.some(entry => entry.crossing) && itemOf(op.to) !== (op.item ? op.item.id : undefined)) board.onItem.delete(op.to);
    const text = dropDone(op);
    say(text, { busy: true });
    const plans = [...new Set([op.to, ...op.entries.map(entry => entry.planId)])];
    const hasLanded = read => op.entries.filter(entry => entry.crossing).every(entry => {
        const has = plan => (entry.taskId ? plan.tasks.some(task => task.id === entry.taskId) : plan.messages.some(record => record.id === entry.messageId));
        return (!read.has(op.to) || has(read.get(op.to))) && (!read.has(entry.planId) || !has(read.get(entry.planId)));
    });
    void enqueue({
        plans, keys: keysOf(op), apply: each => applyDrop(each, op),
        async run() {
            const { done, failed, undo } = await saveDrop(op, board === mine ? board.user : mine.user, answer, (n, total) => { if (total > 1 && n < total) say(`${text} Saving ${n + 1} of ${total}…`, { busy: true }, mine); });
            if (!done) { await undo(); throw new Error(`Nothing was changed. ${failed[0].error.message}`); }
            if (board !== mine) return;
            keepUndo(text, undo);
            Object.assign(board.undo.at(-1), { plans, invited: answer.choice === 'invite' });
            if (!failed.length) this.landed = hasLanded;
            if (failed.length) { this.apply = each => each; say(`${text} ${failed.length} of ${op.entries.length} couldn’t be: ${failed[0].error.message}`, { bad: true }, mine); } else say(text);
        }
    });
}

/** One question for the whole drop. Gives 'invite', 'remove', 'go' or null. */
function ask(op, missing) {
    const names = missing.map(person => person.label);
    const listed = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
    const invitable = missing.filter(person => person.canInvite);
    return new Promise(resolve => {
        const dialog = el('dialog', { class: 'board-sheet', 'aria-labelledby': 'board-ask-title' });
        const answer = (value, label, main) => el('button', { type: 'button', class: main ? 'board-go' : 'board-other', textContent: label, onclick: () => dialog.close(value) });
        dialog.append(...[el('h3', { id: 'board-ask-title', textContent: missing.length ? `${listed} ${names.length > 1 ? 'aren’t' : 'isn’t'} on ${op.toName}` : 'Guests will see this' }),
            missing.length ? el('p', { textContent: `They’re on what you’re moving. Invite them to ${op.toName}, or move it without them?${invitable.length && invitable.length < missing.length ? ` ${missing.filter(person => !person.canInvite).map(person => person.label).join(', ')} can’t be invited from here and will be taken off.` : ''}` }) : null,
            op.exposes.length ? el('p', { textContent: `Guests of ${op.toName} can see “${op.under.name}”, so they will also see ${op.exposes.length === 1 ? `“${op.exposes[0]}”` : `the ${op.exposes.length} chats you put under it`}.` }) : null,
            el('div', { class: 'board-sheet-foot' }, answer('', 'Cancel', false),
                missing.length ? [answer('remove', invitable.length ? 'Move without them' : 'Move and take them off', !invitable.length), invitable.length ? answer('invite', 'Invite and move', true) : null] : answer('go', 'Put it there', true))].filter(Boolean));
        showSheet(dialog, () => resolve(dialog.returnValue || null));
    });
}

function showSheet(dialog, closed) {
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('click', event => { event.stopPropagation(); if (event.target === dialog) dialog.close(''); });
    dialog.addEventListener('cancel', event => event.stopPropagation());
    dialog.addEventListener('close', event => { event.stopPropagation(); dialog.remove(); closed?.(); }, { once: true });
    board.dialog.append(dialog);
    dialog.showModal();
}

/** “Move to…”: the same as dragging, by choosing the plan and what to put it under. */
function openMove(items, trigger) {
    const current = shown();
    const cards = items.map(({ planId, key }) => findCard(planId, key, current)).filter(Boolean);
    if (!cards.length) return;
    const plan = el('select', { id: 'board-move-plan' });
    const where = el('select', { id: 'board-move-where' });
    const note = el('p', { class: 'board-sheet-note', role: 'status' });
    const go = el('button', { type: 'button', class: 'board-go', textContent: 'Move' });
    const dialog = el('dialog', { class: 'board-sheet', 'aria-labelledby': 'board-move-title' },
        el('h3', { id: 'board-move-title', textContent: cards.length === 1 ? `Move “${cards[0].name}”` : `Move ${cards.length}` }),
        el('label', { htmlFor: 'board-move-plan', textContent: planText('{Plan}') }), plan,
        el('label', { htmlFor: 'board-move-where', textContent: 'Where' }), where, note,
        el('div', { class: 'board-sheet-foot' }, el('button', { type: 'button', class: 'board-other', textContent: 'Cancel', onclick: () => dialog.close('') }), go));
    const here = cards[0].planId;
    plan.append(...board.columns.map(id => new Option(board.names.get(id) || planText('{Plan}'), id)));
    const others = board.choices?.filter(choice => !board.columns.includes(choice.id)) || [];
    if (others.length) { const group = el('optgroup', { label: planText('Other {plans}') }); group.append(...others.map(choice => new Option(choice.name, choice.id))); plan.append(group); }
    plan.value = here;
    const target = () => {
        const [kind, key] = [where.value.slice(0, 1), where.value.slice(2)];
        return kind === 'u' ? { planId: plan.value, under: key } : kind === 'i' ? { planId: plan.value, item: key || null } : { planId: plan.value, section: kind === 't' ? 'tasks' : 'chats' };
    };
    const check = () => {
        const op = where.value ? planDrop(shown(), items, target()) : null;
        go.disabled = !op || cards.some(isLocked);
        note.textContent = op ? `${dropHint(op)}.` : where.value ? 'It is there already.' : '';
        return op;
    };
    const onItems = ({ items }) => {
        const group = el('optgroup', { label: 'With an item' });
        group.append(...items.map(item => new Option(item.name, `i:${item.id}`)), ...(cards.some(card => card.itemId) ? [new Option('No item', 'i:')] : []));
        return group.children.length ? [group] : [];
    };
    const places = async () => {
        const id = plan.value;
        if (!shown().has(id)) {
            where.replaceChildren(new Option('Loading…', ''));
            check();
            if (!board.columns.includes(id)) addColumn(id, others.find(choice => choice.id === id)?.name);
            else if (!board.loading.has(id)) void loadPlan(id);
            while (board && dialog.isConnected && board.loading.has(id)) await new Promise(resolve => setTimeout(resolve, 150));
            if (!board || !dialog.isConnected || plan.value !== id) return;
            if (!shown().has(id)) { where.replaceChildren(new Option('—', '')); note.textContent = board.problems.get(id) || 'This could not be read.'; go.disabled = true; return; }
        }
        const { tasks, chats } = planCards(shown().get(id));
        const may = card => !isLocked(card) && planDrop(shown(), items, { planId: id, under: card.key });
        const all = tasks.flatMap(card => [card, ...card.subTasks]);
        const group = (label, list) => { const shownCards = list.filter(card => !card.done && may(card)); if (!shownCards.length) return []; const g = el('optgroup', { label }); g.append(...shownCards.map(card => new Option(card.name, `u:${card.key}`))); return [g]; };
        where.replaceChildren(new Option('By itself', 'c:'), ...(cards.some(card => card.kind === 'chat') ? [new Option('As a task', 't:')] : []), ...group('Under a task', all), ...group('Under a chat', chats), ...onItems(shown().get(id)));
        const first = [...where.options].filter(option => !option.value.startsWith('i:')).find(option => { where.value = option.value; return planDrop(shown(), items, target()); });
        if (first) where.value = first.value;
        check();
    };
    plan.addEventListener('change', places);
    where.addEventListener('change', check);
    go.addEventListener('click', () => { const op = check(); if (!op) return; const to = plan.value; dialog.close(''); if (phone.matches) { board.current = to; } void drop(op); });
    showSheet(dialog, () => { if (trigger?.isConnected) trigger.focus({ preventScroll: true }); });
    void places();
}

// ===== Dragging =====

let drag = null;

function startDrag(event, handle) {
    if (drag || event.button || !event.isPrimary) return;
    const source = handle.closest('[data-card]');
    const reply = handle.closest('[data-reply]');
    if (!source) return;
    const planId = source.dataset.plan;
    const key = reply ? `reply:${reply.dataset.reply}` : source.dataset.card;
    drag = { planId, key, x: event.clientX, y: event.clientY, pointer: event.pointerId, from: reply || source, on: false, op: null };
    window.addEventListener('pointermove', moveDrag);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', cancelDrag);
}

function beginDrag() {
    const plans = shown();
    const card = findCard(drag.planId, drag.key, plans);
    const home = findCard(drag.planId, drag.from.closest('[data-card]')?.dataset.card, plans);
    if (!card || isLocked(card) || (home && isLocked(home))) { say('That one is still being saved. One moment.'); stopDrag(); return; }
    const id = `${drag.planId} ${drag.key}`;
    drag.items = board.picked.has(id) ? [...board.picked.values()] : [{ planId: drag.planId, key: drag.key }];
    if (!board.picked.has(id)) board.picked.clear();
    drag.on = true;
    drag.plans = plans;
    drag.hint = el('span', { class: 'board-ghost-hint' });
    drag.ghost = el('div', { class: 'board-ghost', 'aria-hidden': 'true' }, el('strong', { textContent: drag.items.length > 1 ? `${drag.items.length} selected` : card.name }), drag.hint);
    drag.line = el('div', { class: 'board-line', hidden: true });
    board.dialog.append(drag.ghost, drag.line);
    board.dialog.classList.add('is-dragging');
    for (const item of drag.items) cardElement(item)?.classList.add('is-held');
    drag.frame = requestAnimationFrame(scrollWhileDragging);
}

const cardElement = ({ planId, key }) => (key.startsWith('reply:') ? board.dialog.querySelector(`[data-plan="${CSS.escape(planId)}"] [data-reply="${CSS.escape(key.slice(6))}"]`)
    : board.dialog.querySelector(`[data-plan="${CSS.escape(planId)}"][data-card="${CSS.escape(key)}"]`));

function moveDrag(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    drag.nowX = event.clientX;
    drag.nowY = event.clientY;
    if (!drag.on) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_FROM) return;
        beginDrag();
        if (!drag) return;
    }
    event.preventDefault();
    aim();
}

/** Where things would go at the pointer: { target, line } with the line to show between cards, or null. */
function placeAt(x, y) {
    const over = document.elementFromPoint(x, y);
    const column = over?.closest('.board-column');
    const planId = column?.dataset.column;
    if (!planId || !drag.plans.has(planId)) return null;
    const chip = over.closest('[data-item]');
    if (chip && !over.closest('[data-card]')) return { target: { planId, item: chip.dataset.item || null }, element: chip };
    if (over.closest('.board-items-toggle')) { column.querySelector('.board-items').classList.remove('is-closed'); return null; } // opens while something is held over it
    const element = over.closest('[data-card]');
    const groupOf = each => { const group = each.closest('.board-group'); return group ? { priority: group.dataset.priority || null } : {}; };
    if (element) {
        const card = findCard(planId, element.dataset.card, drag.plans);
        if (!card || isLocked(card)) return null;
        const box = element.querySelector('.board-row').getBoundingClientRect();
        const edge = Math.min(14, box.height * 0.28);
        const onlyTasks = drag.items.every(item => item.key.startsWith('task:'));
        const before = y < box.top + edge;
        const after = y > box.bottom - edge && y <= box.bottom && !element.querySelector(':scope > .board-subs, :scope > .board-talk');
        if ((before || after) && (!card.parentTaskId || onlyTasks)) {
            const rect = element.getBoundingClientRect();
            const line = { left: rect.left, width: rect.width, top: before ? rect.top - 4 : rect.bottom + 3 };
            if (card.kind === 'chat') return { target: { planId, section: 'chats' }, line: null, section: 'chats' };
            const inside = element.parentElement.closest('[data-card]');
            const siblings = [...element.parentElement.children].filter(child => child.dataset.card);
            const next = before ? element : siblings[siblings.indexOf(element) + 1];
            return { target: { planId, section: 'tasks', parent: inside ? inside.dataset.card.slice(5) : null, before: next ? next.dataset.card.slice(5) : null, ...(!inside && groupOf(element)) }, line };
        }
        return { target: { planId, under: card.key }, element };
    }
    const section = over.closest('.board-section')?.dataset.section || (column.querySelector('[data-section="chats"]') ? 'chats' : 'tasks');
    if (section !== 'tasks') return { target: { planId, section: 'chats' }, section: 'chats' };
    // Between two tasks of a group, or above its first or below its last.
    const group = over.closest('.board-group');
    if (!group) return { target: { planId, section: 'tasks', parent: null, before: null }, section: 'tasks' };
    const rows = [...group.querySelectorAll(':scope > .board-cards > [data-card]')];
    const next = rows.find(row => { const box = row.getBoundingClientRect(); return y < box.top + box.height / 2; });
    const near = next || rows.at(-1);
    const box = near?.getBoundingClientRect();
    return { target: { planId, section: 'tasks', parent: null, before: next ? next.dataset.card.slice(5) : null, ...groupOf(group) }, line: box && { left: box.left, width: box.width, top: next ? box.top - 4 : box.bottom + 3 }, element: box ? null : group };
}

function aim() {
    const { nowX: x, nowY: y } = drag;
    drag.ghost.style.transform = `translate(${Math.min(x + 14, window.innerWidth - drag.ghost.offsetWidth - 6)}px, ${Math.min(y + 12, window.innerHeight - drag.ghost.offsetHeight - 6)}px)`;
    const place = placeAt(x, y);
    drag.op = place ? planDrop(drag.plans, drag.items, place.target) : null;
    board.dialog.querySelectorAll('.is-target').forEach(each => each.classList.remove('is-target'));
    drag.line.hidden = true;
    drag.hint.textContent = drag.op ? dropHint(drag.op) : '';
    drag.ghost.classList.toggle('is-merging', !!drag.op?.under);
    if (!drag.op) return;
    if (place.element) { place.element.classList.add('is-target'); return; }
    if (place.line) {
        drag.line.hidden = false;
        Object.assign(drag.line.style, { left: `${place.line.left}px`, width: `${place.line.width}px`, top: `${place.line.top}px` });
    } else board.dialog.querySelector(`.board-column[data-column="${CSS.escape(place.target.planId)}"] .board-section[data-section="${place.section || 'chats'}"]`)?.classList.add('is-target');
}

/** Near an edge, the list or the board moves along. */
function scrollWhileDragging() {
    if (!drag?.on) return;
    const { nowX: x, nowY: y } = drag;
    const pull = (from, to, at) => (at < from + 56 ? -Math.ceil((from + 56 - at) / 5) : at > to - 56 ? Math.ceil((at - to + 56) / 5) : 0);
    const columns = board.parts.columns;
    const wide = columns.getBoundingClientRect();
    const across = pull(wide.left, wide.right, x);
    const list = document.elementFromPoint(x, y)?.closest('.board-column')?.querySelector('.board-list');
    const tall = list?.getBoundingClientRect();
    const down = tall ? pull(tall.top, tall.bottom, y) : 0;
    const before = [columns.scrollLeft, list?.scrollTop];
    if (across) columns.scrollLeft += across;
    if (down) list.scrollTop += down;
    if (before[0] !== columns.scrollLeft || before[1] !== list?.scrollTop) aim();
    drag.frame = requestAnimationFrame(scrollWhileDragging);
}

function stopDrag() {
    if (!drag) return;
    cancelAnimationFrame(drag.frame);
    window.removeEventListener('pointermove', moveDrag);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', cancelDrag);
    drag.ghost?.remove();
    drag.line?.remove();
    const was = drag.on;
    drag = null;
    if (!board) return;
    board.dialog.classList.remove('is-dragging');
    if (was) { board.swallow = Date.now() + 60; draw(); }
}

const cancelDrag = () => stopDrag();

function endDrag(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { op } = drag;
    stopDrag();
    if (op) void drop(op);
}

// ===== Drawing =====

function talkText(text) {
    const box = el('div', { class: 'board-said' });
    for (const part of text.split(/(https?:\/\/[^\s<>"]+)/)) {
        if (!/^https?:\/\//.test(part)) { box.append(part); continue; }
        const link = el('a', { href: part, target: '_blank', rel: 'noopener' });
        if (/\.(png|jpe?g|gif|webp|avif)(\?|$)/i.test(part)) link.append(el('img', { src: part, alt: 'Photo', loading: 'lazy' }));
        else link.textContent = part;
        box.append(link);
    }
    return box;
}

function buildTalk(card, locked) {
    const id = `${card.planId} ${card.key}`;
    const list = el('ol', {});
    for (const record of card.talk) {
        const isReply = record.fields.ParentMessageID && record.id !== card.rootId && !locked && cardFor(shown().get(card.planId), `reply:${record.id}`);
        list.append(el('li', { data: isReply ? { reply: record.id } : {} },
            isReply ? button('board-grip board-grip-reply', 'Drag to move this reply', { tabIndex: -1 }, '⠿') : null,
            el('div', {}, el('strong', { textContent: record.fields.SenderName || 'Anonymous' }), ' ', el('time', { textContent: new Date(record.fields.Timestamp || record.createdTime || Date.now()).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }), talkText(messageText(record))),
            isReply ? button('board-reply-move', 'Move this reply…', { onclick: event => openMove([{ planId: card.planId, key: `reply:${record.id}` }], event.currentTarget) }, 'Move…') : null));
    }
    if (!card.talk.length) list.append(el('li', { class: 'board-quiet', textContent: 'Nothing has been said about this yet.' }));
    const input = el('textarea', { rows: 1, placeholder: 'Reply…', value: board.drafts.get(id) || '', 'aria-label': `Reply to “${card.name}”`, data: { draft: id } });
    input.addEventListener('input', () => board.drafts.set(id, input.value));
    input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !phone.matches) { event.preventDefault(); form.requestSubmit(); } });
    const form = el('form', { class: 'board-reply' }, input, el('button', { type: 'submit', class: 'board-send', textContent: 'Send', disabled: locked || board.sending.has(id) }));
    form.addEventListener('submit', event => { event.preventDefault(); void reply(card, id, input.value.trim()); });
    return el('div', { class: 'board-talk' }, list, board.user ? form : null);
}

async function reply(card, id, text) {
    if (!text || board.sending.has(id) || isLocked(card)) return;
    const mine = board;
    board.sending.add(id);
    draw();
    try {
        await sendReply(card, text, board.user);
        if (board !== mine) return;
        board.drafts.delete(id);
        const plan = await readPlan(card.planId).catch(() => null);
        if (board === mine && plan && !board.ops.length) board.plans = new Map(board.plans).set(card.planId, plan);
        say('Sent.');
    } catch (error) { say(error.message, { bad: true }, mine); }
    if (board !== mine) return;
    board.sending.delete(id);
    draw();
}

function buildCard(card, level = 0) {
    const id = `${card.planId} ${card.key}`;
    const locked = isLocked(card);
    const open = board.open.has(id);
    const picked = board.picked.has(id);
    const anyPicked = board.picked.size > 0;
    const who = people(card);
    const due = card.task && dueWords(card.task), late = due && isTaskLate(card.task);
    const said = [
        card.kind === 'chat' ? el('span', { textContent: card.senderName }) : null,
        due ? el('span', { class: late ? 'is-late' : '', textContent: `${late ? 'Overdue' : 'Due'} ${due}` }) : null,
        who.length ? el('span', { textContent: who.length > 2 ? `${who[0]} and ${who.length - 1} others` : who.join(' and ') }) : null,
        card.progress ? el('span', { textContent: `${card.progress.done} of ${card.progress.total} done` }) : null,
        card.replyCount ? el('span', { textContent: `${card.replyCount} ${card.replyCount === 1 ? 'reply' : 'replies'}` }) : null,
        card.guests ? el('span', { class: 'board-guests', textContent: 'Guests can see' }) : null].filter(Boolean);
    const main = button('board-open', `${card.name}. ${open ? 'Close' : 'Open'} the conversation`, { 'aria-expanded': String(open), title: '', onclick: event => press(event, card, id) }, el('span', { class: 'board-name', textContent: card.kind === 'chat' ? card.text || card.name : card.name }),
        said.length ? el('span', { class: 'board-meta' }, said) : null);
    const about = card.itemId && buildItemLabel(card);
    const controls = card.task || about ? el('div', { class: 'board-controls' }, card.task ? [buildMenu(card, 'status', locked), buildMenu(card, 'priority', locked)] : null, about) : null;
    const pick = el('input', { type: 'checkbox', class: 'board-pick', checked: picked, disabled: locked, 'aria-label': `Select “${card.name}”`, title: 'Select', onchange: () => togglePick(card, id) });
    const article = el('article', { class: `board-card is-${card.kind}${card.done ? ' is-done' : ''}${picked ? ' is-picked' : ''}${locked ? ' is-saving' : ''}${anyPicked ? ' can-pick' : ''}`, data: { card: card.key, plan: card.planId } },
        el('div', { class: 'board-row' },
            button('board-grip', 'Drag to move or merge', { tabIndex: -1 }, '⠿'),
            button('board-check', card.done ? `Open “${card.name}” again` : `Finish “${card.name}”`, { disabled: locked, role: 'checkbox', 'aria-checked': String(card.done), onclick: () => finish(card) }, card.done ? '✓' : ''),
            el('div', { class: 'board-main' }, main, controls), pick, button('board-move', `Move “${card.name}”…`, { title: 'Move to…', disabled: locked, onclick: event => openMove([{ planId: card.planId, key: card.key }], event.currentTarget) }, 'Move…')));
    if (open) article.append(buildTalk(card, locked));
    const subs = card.subTasks.filter(sub => !sub.done || showsDone(card.planId, 'tasks') || card.done);
    if (subs.length && level < 6) article.append(el('div', { class: 'board-subs' }, subs.map(sub => buildCard(sub, level + 1))));
    return article;
}

const showsDone = (planId, section) => viewOf(planId) !== 'open' && board.doneShown.has(`${planId} ${section}`);

/** “📎 Kayaks” on a card: opens the item. In another plan it opens there, in its own tab, so the board stays. */
function buildItemLabel(card) {
    const plan = shown().get(card.planId);
    const name = itemName(plan, card.itemId) || 'An item';
    const props = { class: 'board-about', title: `Open ${name}`, 'aria-label': `About ${name}. Open it`, data: { part: 'item' } };
    const words = [el('span', { 'aria-hidden': 'true', textContent: '📎' }), el('span', { class: 'board-about-name', textContent: name })];
    if (card.planId !== board.openId) {
        const url = new URL(planLink(card.planId));
        url.searchParams.delete('chat');
        url.searchParams.set('openItem', card.itemId);
        return el('a', { ...props, href: url.href, target: '_blank', rel: 'noopener', onclick: event => { if (Date.now() < (board.swallow || 0)) event.preventDefault(); } }, words);
    }
    return el('button', { type: 'button', ...props, onclick: () => void openItem(card.itemId) }, words);
}

async function openItem(itemId) {
    if (Date.now() < (board.swallow || 0)) return;
    const record = getRecordById(itemId);
    if (!record) { say(planText('This item is no longer in the {plan}.')); return; }
    board.dialog.close();
    await (await import('../modal.js')).showDetailModal(record);
}

/** The status or priority of a task, which is also the menu that changes it, as in the chat panel. */
function buildMenu(card, part, locked) {
    const isStatus = part === 'status';
    const now = isStatus ? (TASK_STATUSES.find(each => each.id === card.task.fields?.Status) || TASK_STATUSES[0]).id : taskPriority(card.task)?.id || null;
    const word = isStatus ? (now === 'archived' ? 'Archived' : taskStatusLabel(card.task)) : PRIORITY_ORDER.find(each => each.id === now).label;
    const says = `${isStatus ? 'Status' : 'Priority'}: ${word}. Change it for “${card.name}”`;
    return button(`board-set is-${part} is-${now || 'none'}`, says, { disabled: locked, 'aria-haspopup': 'menu', 'aria-expanded': 'false', data: { part }, onclick: event => openTaskMenu(card, part, now, event.currentTarget) },
        !isStatus && !now ? el('span', { 'aria-hidden': 'true', textContent: '⚑' }) : word, el('span', { class: 'board-caret', 'aria-hidden': 'true', textContent: '▾' }));
}

function openTaskMenu(card, part, now, control) {
    if (Date.now() < (board.swallow || 0)) return;
    const signedIn = board.user?.isAuthenticated !== false;
    const entries = (part === 'status' ? TASK_STATUSES : PRIORITY_ORDER).map(({ id, label, icon }) => ({
        icon, text: label, checked: id === now, note: part === 'status' && !signedIn && id !== now && [id, now].includes('archived') ? 'Sign in to do this' : '',
        run: () => { if (board && id !== now) setTask(card, part === 'status' ? { Status: id } : { Priority: id }, `“${card.name.slice(0, 44)}” is now: ${id === 'archived' ? 'Archived' : label}.`); }
    }));
    openStatusMenu({ control, find: () => board && cardElement(card)?.querySelector(`:scope > .board-row [data-part="${part}"]`), label: `${part === 'status' ? 'Status' : 'Priority'} of ${card.name}`,
        sections: [{ label: part === 'status' ? 'Status' : 'Priority', visibleLabel: part !== 'status', entries }] });
}

/** Change a task where it is. Shows at once, like everything here. */
function setTask(card, fields, text) {
    const mine = board;
    say(text, { busy: true });
    void enqueue({
        plans: [card.planId], keys: new Set([card.key]),
        apply: plans => {
            const plan = plans.get(card.planId);
            return plan ? new Map(plans).set(card.planId, { ...plan, tasks: plan.tasks.map(task => (task.id === card.taskId ? { ...task, fields: { ...task.fields, ...fields } } : task)) }) : plans;
        },
        async run() {
            const undo = await saveTaskFields(card, fields);
            if (board !== mine) return;
            keepUndo(text, undo);
            board.undo.at(-1).plans = [card.planId];
            say(text);
        }
    });
}

function press(event, card, id) {
    if (Date.now() < (board.swallow || 0)) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey) { togglePick(card, id); return; }
    let shownNext = null;
    if (board.open.has(id)) board.open.delete(id);
    else {
        board.open.add(id);
        shownNext = card;
        if (card.rootId && card.talk.length) readChats(card.planId, [{ id: card.rootId, at: card.talk.map(record => record.fields.Timestamp || record.createdTime || '').sort().at(-1) }]);
    }
    draw();
    if (shownNext) cardElement(shownNext)?.scrollIntoView({ block: 'nearest' });
}

function togglePick(card, id) {
    if (isLocked(card)) return;
    if (board.picked.has(id)) board.picked.delete(id);
    else board.picked.set(id, { planId: card.planId, key: card.key });
    draw();
}

function finish(card) {
    const mine = board;
    const done = !card.done;
    const text = `${done ? 'Finished' : 'Opened'} “${card.name.slice(0, 44)}”${done ? '' : ' again'}.`;
    say(text, { busy: true });
    void enqueue({
        plans: [card.planId], keys: new Set([card.key]),
        apply: plans => {
            const plan = plans.get(card.planId);
            if (!plan) return plans;
            const resolved = { ...plan.resolved };
            if (card.kind === 'chat') { if (done) resolved[card.messageId] = { at: new Date().toISOString() }; else delete resolved[card.messageId]; }
            return new Map(plans).set(card.planId, { ...plan, resolved, tasks: plan.tasks.map(task => (task.id === card.taskId ? { ...task, fields: { ...task.fields, Status: done ? 'completed' : 'pending' } } : task)) });
        },
        async run() {
            const undo = await saveDone(card, done, mine.user);
            if (board !== mine) return;
            keepUndo(text, undo);
            board.undo.at(-1).plans = [card.planId];
            say(text);
        }
    });
}

/** The plan's items with how much is open for each: to drop things on, or to see only what belongs to one. */
function buildItems(plan, name) {
    const counts = itemCounts(plan);
    if (!plan.items.length && ![...counts.keys()].some(Boolean)) return null;
    const on = itemOf(plan.id);
    const chip = (id, label) => {
        const count = counts.get(id) || 0, chosen = on === id;
        return el('button', { type: 'button', class: `board-item${id === null ? ' is-none' : ''}`, 'aria-pressed': String(chosen), 'aria-label': `${label}, ${count} open. ${chosen ? 'Show everything again' : 'Show only these'}`, title: chosen ? 'Show everything again' : label, data: { item: id || '' },
            onclick: () => { if (Date.now() < (board.swallow || 0)) return; if (chosen) board.onItem.delete(plan.id); else board.onItem.set(plan.id, id); draw(); } },
            el('span', { class: 'board-item-name', textContent: label }), count ? el('small', { textContent: count }) : null);
    };
    const closed = board.itemsClosed;
    const list = el('div', { class: 'board-item-list', role: 'group', 'aria-label': `Items in ${name}` }, plan.items.map(item => chip(item.id, item.name)), chip(null, 'No item'));
    // The one that is shown stays in sight when the rest is put away.
    return el('div', { class: `board-items${closed ? ' is-closed' : ''}${on === undefined ? '' : ' is-on'}` },
        el('button', { type: 'button', class: 'board-items-toggle', 'aria-expanded': String(!closed), title: 'Drop a chat or task on an item to link it',
            onclick: () => { board.itemsClosed = !closed; keep(ITEMS_KEY, closed ? 'open' : 'closed'); draw(); } }, 'Items ', el('small', { textContent: plan.items.length }), el('span', { class: 'board-caret', 'aria-hidden': 'true', textContent: closed ? '▸' : '▾' })), list);
}

/** One of a column's two parts. What is finished is folded away at its end, unless the column only shows what is open. */
function buildSection(plan, name, section, { view, item }) {
    const title = section === 'tasks' ? 'Tasks' : 'Chats';
    const cards = planCards(plan)[section];
    const fits = card => (item === undefined || isAbout(card, item)) && matchesSearch(card, board.search, people);
    const open = cards.filter(card => !card.done && fits(card)), done = cards.filter(card => card.done && fits(card));
    const inner = section === 'tasks' ? cards.flatMap(card => card.subTasks).filter(sub => sub.done && fits(sub)).length : 0;
    const box = el('section', { class: 'board-section', data: { section }, 'aria-label': `${title} in ${name}` }, el('h4', { textContent: title }));
    const list = each => el('div', { class: 'board-cards' }, each.map(card => buildCard(card)));
    if (section === 'tasks' && (open.length || (cards.length && !board.search && item === undefined))) {
        for (const { id, label, icon } of PRIORITY_ORDER) {
            const mine = open.filter(card => (taskPriority(card.task)?.id || null) === id);
            box.append(el('div', { class: `board-group${mine.length ? '' : ' is-empty'}`, role: 'group', 'aria-label': `${label}, ${mine.length}`, data: { priority: id || '' } },
                el('h5', {}, el('span', { 'aria-hidden': 'true', textContent: icon }), ` ${label} `, mine.length ? el('small', { textContent: mine.length }) : null), list(mine)));
        }
    } else box.append(list(open));
    if (!open.length && !(section === 'tasks' && box.querySelector('.board-group'))) {
        box.append(el('p', { class: 'board-quiet', textContent: board.search || item !== undefined ? 'Nothing found.' : cards.length ? 'All finished.' : section === 'tasks' ? 'Drop a chat here to make it a task.' : 'No chats.' }));
    }
    if (view !== 'open' && done.length + inner) {
        const key = `${plan.id} ${section}`, shows = board.doneShown.has(key);
        box.append(el('button', { type: 'button', class: 'board-done', 'aria-expanded': String(shows), textContent: `${shows ? '▾' : '▸'} ${done.length + inner} finished`, onclick: () => { if (shows) board.doneShown.delete(key); else board.doneShown.add(key); draw(); } }),
            shows && done.length ? el('div', { class: 'board-finished-cards' }, done.map(card => buildCard(card))) : '');
    }
    return box;
}

function buildColumn(planId, plans) {
    const plan = plans.get(planId);
    const name = plan?.name || board.names.get(planId) || planText('{Plan}');
    const list = el('div', { class: 'board-list', tabIndex: -1 });
    const view = viewOf(planId);
    let count = '';
    if (plan) {
        count = `${[...planCards(plan).byKey.values()].filter(card => !card.done).length} open`;
        for (const section of view === 'tasks' ? ['tasks'] : ['tasks', 'chats']) list.append(buildSection(plan, name, section, { view, item: itemOf(planId) }));
    } else if (board.problems.has(planId)) {
        list.append(el('div', { class: 'board-quiet' }, el('p', { textContent: board.problems.get(planId) }), el('button', { type: 'button', class: 'board-other', textContent: 'Try again', onclick: () => loadPlan(planId) })));
    } else list.append(el('p', { class: 'board-quiet', role: 'status', textContent: 'Loading…' }));
    const isOpen = planId === board.openId;
    const choose = el('select', { class: 'board-view', 'aria-label': `What to show of ${name}`, title: 'Choose what to show', data: { part: 'view' } });
    choose.append(...Object.entries(VIEWS).map(([value, label]) => new Option(label, value)));
    choose.value = view;
    choose.addEventListener('change', () => { board.views.set(planId, choose.value); keep(VIEWS_KEY, JSON.stringify(Object.fromEntries([...board.views].filter(([, each]) => each !== 'all').slice(-50)))); draw(); });
    return el('section', { class: `board-column${planId === board.current ? ' is-current' : ''}`, data: { column: planId }, 'aria-label': name },
        el('header', {}, el('h3', { textContent: name, title: name }), el('span', { class: 'board-count', textContent: isOpen ? [count, planText('current {plan}')].filter(Boolean).join(', ') : count }), choose,
            isOpen ? null : el('a', { class: 'board-go-to', href: planLink(planId), textContent: 'Open', title: `Open ${name}`, 'aria-label': `Open ${name}` }),
            isOpen ? null : button('board-remove', `Take ${name} off the board`, { onclick: () => removeColumn(planId) }, '×')), plan ? buildItems(plan, name) : null, list);
}

function planLink(planId) {
    const url = new URL('/', window.location.origin);
    url.searchParams.set('session', planId);
    url.searchParams.set('chat', 'all');
    return url.href;
}

/** Which control of its card or column this is, to find it again after drawing. */
const partOf = element => [element.dataset.part || element.classList[0], element.dataset.item, element.closest('.board-section')?.dataset.section].join(' ');

function draw() {
    if (!board || drag?.on) return;
    const { columns, tabs } = board.parts;
    const plans = shown();
    for (const [id, item] of board.picked) if (!findCard(item.planId, item.key, plans)) board.picked.delete(id);
    const scroll = new Map([...columns.querySelectorAll('.board-column')].map(column => [column.dataset.column, column.querySelector('.board-list').scrollTop]));
    const across = columns.scrollLeft;
    const active = document.activeElement;
    const focus = board.dialog.contains(active) && active.closest('.board-column') ? {
        draft: active.dataset.draft, at: active.dataset.draft ? [active.selectionStart, active.selectionEnd] : null,
        card: active.closest('[data-card]')?.dataset.card, plan: active.closest('.board-column').dataset.column, part: partOf(active)
    } : null;
    columns.replaceChildren(...board.columns.map(id => buildColumn(id, plans)), buildAdd());
    for (const column of columns.querySelectorAll('.board-column')) column.querySelector('.board-list').scrollTop = scroll.get(column.dataset.column) || 0;
    columns.scrollLeft = across;
    for (const input of columns.querySelectorAll('textarea')) { input.style.height = 'auto'; input.style.height = `${Math.min(120, input.scrollHeight + 2)}px`; }
    if (focus?.draft) {
        const input = columns.querySelector(`[data-draft="${CSS.escape(focus.draft)}"]`);
        input?.focus({ preventScroll: true });
        input?.setSelectionRange(...focus.at);
    } else if (focus?.card) {
        [...(cardElement({ planId: focus.plan, key: focus.card })?.querySelectorAll(':scope > .board-row :is(button, input, a)') || [])].find(each => partOf(each) === focus.part)?.focus({ preventScroll: true });
    } else if (focus) {
        [...columns.querySelector(`.board-column[data-column="${CSS.escape(focus.plan)}"]`)?.querySelectorAll('button, select') || []].find(each => !each.closest('[data-card]') && partOf(each) === focus.part)?.focus({ preventScroll: true });
    }
    tabs.replaceChildren(...board.columns.map(id => el('button', { type: 'button', role: 'tab', 'aria-selected': String(id === board.current), textContent: plans.get(id)?.name || board.names.get(id) || planText('{Plan}'), onclick: () => { board.current = id; draw(); } })),
        el('button', { type: 'button', role: 'tab', class: 'board-tab-add', 'aria-selected': String(board.current === 'add'), 'aria-label': planText('Add a {plan}'), textContent: '+', onclick: () => { board.current = 'add'; draw(); } }));
    drawBar();
}

function buildAdd() {
    const box = el('section', { class: `board-add${board.current === 'add' ? ' is-current' : ''}`, 'aria-label': planText('Add a {plan}') });
    const others = board.choices?.filter(choice => !board.columns.includes(choice.id));
    if (board.columns.length >= MOST_PLANS) box.append(el('p', { class: 'board-quiet', textContent: planText(`${MOST_PLANS} {plans} fit at once. Take one off to add another.`) }));
    else if (others?.length) {
        const select = el('select', { 'aria-label': planText('Add a {plan}') });
        fillPlanChoices(select, others, planText('+ Add a {plan}…'));
        select.addEventListener('change', () => { if (select.value) addColumn(select.value, others.find(choice => choice.id === select.value)?.name, { go: true }); });
        box.append(select, el('p', { class: 'board-quiet', textContent: planText('Put another {plan} beside this one to move things between them.') }));
    } else box.append(el('p', { class: 'board-quiet', textContent: board.choicesProblem || (board.choices ? planText('You have no other {plans} you can edit.') : planText('Loading your {plans}…')) }));
    return box;
}

function addColumn(id, name, { go = false } = {}) {
    if (board.columns.includes(id) || board.columns.length >= MOST_PLANS) return;
    board.columns.push(id);
    if (name) board.names.set(id, name);
    if (go) board.current = id;
    rememberPlans();
    void loadPlan(id);
    if (go) board.parts.columns.scrollTo({ left: board.parts.columns.scrollWidth, behavior: 'smooth' });
}

function removeColumn(id) {
    if (board.ops.some(op => op.plans.includes(id))) { say('That is still being saved. One moment.'); return; }
    board.columns = board.columns.filter(each => each !== id);
    if (board.current === id) board.current = board.openId;
    board.plans = new Map([...board.plans].filter(([each]) => each !== id));
    rememberPlans();
    draw();
}

function drawBar() {
    const { bar } = board.parts;
    const { text, bad, busy } = board.note;
    const last = board.undo.at(-1);
    bar.classList.toggle('is-bad', !!bad);
    bar.querySelector('[role="status"]').textContent = text;
    bar.querySelector('.board-busy').hidden = !busy;
    const undo = bar.querySelector('.board-undo');
    undo.hidden = !last;
    undo.disabled = board.running > 0 || board.undoing;
    undo.textContent = !last || text.startsWith(last.text) ? 'Undo' : 'Undo last change'; // it may be about something before what is said here
    undo.title = last ? `Undo: ${last.text}` : '';
    const count = board.picked.size;
    const picking = bar.querySelector('.board-picked');
    picking.hidden = !count;
    picking.querySelector('strong').textContent = `${count} selected`;
    bar.hidden = !text && !last && !count;
}

// ===== Opening and closing =====

/**
 * @param {{ user: object|null, onClose?: () => void }} options `onClose` also runs when something saved after closing
 */
export function openPlanBoard({ user, onClose } = {}) {
    if (board || !state.session.id) return;
    const dialog = el('dialog', { id: 'plan-board', class: 'plan-board', 'aria-labelledby': 'plan-board-title' });
    dialog.innerHTML = `
        <header class="board-top">
            <h2 id="plan-board-title">Organize</h2>
            <input type="search" class="board-search" placeholder="Search" aria-label="Search chats and tasks">
            <button type="button" class="board-refresh" aria-label="Read everything again" title="Read everything again">↻</button>
            <button type="button" class="board-close" aria-label="Close" title="Close">×</button>
        </header>
        <div class="board-tabs" role="tablist"></div>
        <p class="board-help">Drag a card onto another to put it under that one, between cards to move it there, or onto an item to link it.</p>
        <div class="board-columns"></div>
        <footer class="board-bar" hidden>
            <span class="board-busy" aria-hidden="true" hidden></span><span role="status"></span><button type="button" class="board-undo">Undo</button>
            <span class="board-picked" hidden><strong></strong><button type="button" data-move>Move to…</button><button type="button" data-clear>Clear</button></span>
        </footer>`;
    dialog.querySelector('.board-tabs').setAttribute('aria-label', planText('{Plans}'));
    const openId = state.session.id;
    const columns = [openId, ...savedPlans().filter(id => id !== openId)].slice(0, user?.isAuthenticated === false ? 1 : MOST_PLANS);
    board = {
        dialog, user, openId, onSaved: onClose, current: openId, columns, plans: new Map(), names: new Map(), loading: new Set(), problems: new Map(), ops: [], running: 0, queue: Promise.resolve(),
        undo: [], undoing: false, picked: new Map(), open: new Set(), drafts: new Map(), sending: new Set(), search: '', views: savedViews(), onItem: new Map(), doneShown: new Set(), itemsClosed: (() => { try { return localStorage.getItem(ITEMS_KEY) === 'closed'; } catch { return false; } })(), note: { text: '' }, choices: null, choicesProblem: '',
        parts: { columns: dialog.querySelector('.board-columns'), tabs: dialog.querySelector('.board-tabs'), bar: dialog.querySelector('.board-bar') }
    };
    const mine = board;
    const trigger = document.activeElement;
    const now = openPlanNow();
    if (now) { board.plans.set(openId, now); board.names.set(openId, now.name); }

    dialog.querySelector('.board-search').addEventListener('input', event => { board.search = event.target.value; draw(); });
    dialog.querySelector('.board-refresh').addEventListener('click', () => refresh());
    dialog.querySelector('.board-close').addEventListener('click', () => dialog.close());
    dialog.querySelector('.board-undo').addEventListener('click', undoLast);
    dialog.querySelector('[data-clear]').addEventListener('click', () => { board.picked.clear(); draw(); });
    dialog.querySelector('[data-move]').addEventListener('click', event => openMove([...board.picked.values()], event.currentTarget));
    board.parts.columns.addEventListener('pointerdown', event => {
        const grip = event.target.closest('.board-grip');
        // A finger scrolls the list, so it drags by the handle. A mouse drags the whole card, but selects what was said.
        if (grip) { event.preventDefault(); startDrag(event, grip); return; }
        if (event.pointerType !== 'touch' && !event.target.closest('.board-talk, .board-check, .board-pick, .board-move')) { const row = event.target.closest('.board-row'); if (row) startDrag(event, row); }
    });
    dialog.addEventListener('dragstart', event => event.preventDefault());
    dialog.addEventListener('keydown', event => {
        event.stopPropagation(); // the page’s own shortcuts are for what is behind
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && !/^(INPUT|TEXTAREA)$/.test(event.target.tagName)) { event.preventDefault(); void undoLast(); }
    });
    dialog.addEventListener('cancel', event => {
        if (event.target !== dialog) return;
        if (drag?.on) { event.preventDefault(); stopDrag(); } else if (board.picked.size) { event.preventDefault(); board.picked.clear(); draw(); }
    });
    const follow = event => {
        if (board !== mine || board.ops.length || (event.detail?.projectId && event.detail.projectId !== openId) || state.session.id !== openId) return;
        clearTimeout(mine.timer);
        mine.timer = setTimeout(() => {
            const plan = board === mine && !board.ops.length && !board.loading.has(openId) && openPlanNow();
            if (plan) { board.plans = new Map(board.plans).set(openId, plan); draw(); }
        }, 120);
    };
    let hiddenAt = 0;
    const returned = () => { if (document.hidden) hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > AWAY_MS) { hiddenAt = 0; void refresh(); } };
    const leaving = event => { if (mine.running) event.preventDefault(); };
    const drawn = () => draw();
    window.addEventListener('open-conversations-updated', follow);
    window.addEventListener('tasks-state-updated', follow);
    document.addEventListener('visibilitychange', returned);
    window.addEventListener('beforeunload', leaving);
    phone.addEventListener('change', drawn);
    dialog.addEventListener('close', event => {
        if (event.target !== dialog) return;
        stopDrag();
        window.removeEventListener('open-conversations-updated', follow);
        window.removeEventListener('tasks-state-updated', follow);
        document.removeEventListener('visibilitychange', returned);
        phone.removeEventListener('change', drawn);
        void mine.queue.then(() => window.removeEventListener('beforeunload', leaving));
        board = null;
        dialog.remove();
        document.body.classList.remove('plan-board-open');
        onClose?.();
        if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    });
    document.body.append(dialog);
    document.body.classList.add('plan-board-open');
    dialog.showModal();
    dialog.querySelector('.board-close').focus({ preventScroll: true });
    draw();
    void loadPlans(columns);
    if (user?.isAuthenticated === false) { board.choicesProblem = planText('Sign in to put your other {plans} beside this one.'); draw(); } else void loadChoices();
}

async function loadChoices() {
    const mine = board;
    try {
        const choices = await fetchTaskMoveDestinations(board.openId);
        if (board !== mine) return;
        board.choices = choices;
        for (const { id, name } of choices) if (!board.names.has(id)) board.names.set(id, name);
        // A remembered plan that was deleted, or can't be edited any more, leaves the board.
        const may = new Set([board.openId, ...choices.map(choice => choice.id)]);
        for (const id of board.columns.filter(each => !may.has(each))) { board.columns = board.columns.filter(each => each !== id); board.plans = new Map([...board.plans].filter(([each]) => each !== id)); rememberPlans(); }
    } catch (error) {
        if (board !== mine) return;
        board.choicesProblem = error.message || planText('Your other {plans} could not be listed.');
    }
    draw();
}

async function refresh() {
    if (!board || board.ops.length || drag?.on) return;
    const mine = board;
    say('Reading everything again…', { busy: true });
    await loadPlans(board.columns);
    say('', {}, mine);
}

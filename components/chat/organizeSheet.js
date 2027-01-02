// The Organize sheet: where something goes, whether it is a task (status, date, priority, people), and who
// sees it. The same sheet for a message being written and for chats and tasks that are already there.
// It only asks; what happens is up to `apply`. Loaded when first opened.
import { state, getRecordById } from '../../state.js';
import * as api from '../../api.js';
import { planHtml, planText } from '../../utils/planWording.js';
import { fillPlanChoices } from '../../utils/recentPlans.js';
import { loadTaskCollaborators, taskAssignmentRefs } from '../../utils/taskCollaborators.js';
import { PRIORITY_ORDER, taskPriority } from '../../utils/taskPriority.js';
import { dueOf } from '../../utils/dueTime.mjs';
import { TASK_WORDS } from '../../utils/statusWords.js';
import { chosenTaskFields, quickDates, sameValue } from '../../utils/chatOrganize.mjs';
import { placeSheet } from './placeSheet.js';
import { packageNameForKey } from '../packages/packageActions.js';

const NEW_ITEM = '+new', OTHER_PLAN = '+plan', REPLY = '+reply', KEEP = '+keep';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const excerpt = (text, most = 90) => (text.length > most ? `${text.slice(0, most).trim()}…` : text);

const chips = (name, options) => options.map(({ value, label, icon }) => `<label class="organize-chip"><input type="radio" name="${name}" value="${esc(value)}"><span>${icon ? `<span aria-hidden="true">${icon}</span> ` : ''}${esc(label)}</span></label>`).join('');

function planItems(itemId) {
    const ids = new Set([...(state.cart?.lockedItems?.keys() || []), ...(state.cart?.items?.keys() || [])]);
    if (itemId) ids.add(itemId);
    return [...ids].map(id => ({ id, name: getRecordById(id)?.fields?.Name || packageNameForKey(id) || 'Unnamed item' })).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * @param {object} options
 * @param {string} [options.text] the message being written; leave out for chats and tasks that are already there
 * @param {boolean} [options.hasPhoto] a photo goes with it, so the text may be empty
 * @param {object[]} [options.entries] the chats and tasks to organize
 * @param {string|null} [options.itemId] the item it is about
 * @param {{ sender: string }|null} [options.replyTo]
 * @param {boolean} [options.asTask] start as a task
 * @param {boolean} [options.canEdit] may make tasks and items, and move things
 * @param {{ id: string, name: string }[]} [options.people] who can be written to privately
 * @param {string|null} [options.person] start as a private message to them
 * @param {boolean} [options.hasGuests]
 * @param {(choices: object, progress: Function) => Promise<void>} options.apply throws with a message to show
 * @param {() => void} [options.addMore] pick more messages instead
 * @param {(text: string) => void} [options.onCancel] gets the text as it was left
 * @param {'who'|null} [options.focus]
 */
export function openOrganizeSheet({ text, hasPhoto = false, entries = [], itemId = null, replyTo = null, asTask = false, canEdit = true, people = [], person = null,
    hasGuests = false, apply, addMore, onCancel, focus = null, trigger = document.activeElement }) {
    if (document.getElementById('organize-sheet')) return;
    const planId = state.session.id;
    const writing = text !== undefined;
    const signedIn = !!state.session.user?.isAuthenticated;
    const tasks = entries.filter(entry => entry.kind === 'task');
    const allTasks = !writing && tasks.length === entries.length;
    const one = entries.length === 1 ? entries[0] : null;
    const kindWord = allTasks ? (one ? 'task' : 'tasks') : tasks.length ? 'messages and tasks' : one ? 'message' : 'messages';
    const touched = new Set();
    let busy = false, sent = false, plansLoaded = false;
    let chosenPeople = one?.taskId ? taskAssignmentRefs(planId, one.taskId) : [];
    let options = null; // of who can be given a task, on the plan it goes to

    const dialog = document.createElement('dialog');
    dialog.id = 'organize-sheet';
    dialog.className = 'organize-sheet';
    dialog.setAttribute('aria-labelledby', 'organize-title');
    dialog.innerHTML = planHtml(`
        <form>
            <header class="organize-head">
                <h2 id="organize-title">${writing ? (asTask ? 'Organize your task' : 'Organize your message') : one ? `Organize this ${kindWord}` : `Organize ${entries.length} ${kindWord}`}</h2>
                <button type="button" class="organize-close" data-close aria-label="Close">&times;</button>
            </header>
            <div class="organize-body">
                ${writing ? `<textarea class="organize-text" rows="2" aria-label="${asTask ? 'Task' : 'Message'}" placeholder="${asTask ? 'What needs doing?' : 'Write your message…'}"></textarea>` : '<ul class="organize-picked"></ul>'}
                ${addMore ? '<button type="button" class="organize-more" data-more><span aria-hidden="true">✓</span> Select more messages</button>' : ''}
                <fieldset class="organize-row" data-part="audience" hidden><legend>Who sees it</legend><div class="organize-chips">${chips('audience', [
        { value: 'team', label: 'The team', icon: '👥' }, ...(hasGuests && canEdit ? [{ value: 'guests', label: 'Team and guests', icon: '🎟️' }] : []), { value: 'private', label: 'One person', icon: '🔒' }])}</div>
                    <div data-part="person" hidden><label class="visually-hidden" for="organize-person">Person</label><select id="organize-person"></select><p class="organize-note"></p></div>
                </fieldset>
                <div class="organize-row" data-part="where">
                    <label for="organize-where">Where it goes</label>
                    <select id="organize-where"></select>
                    <div data-part="new-item" hidden><label class="visually-hidden" for="organize-item-name">Name of the new item</label><input type="text" id="organize-item-name" maxlength="120" placeholder="Name of the new item" autocomplete="off"><p class="organize-note">It’s added to the {plan} as an idea.</p></div>
                    <div data-part="plan" hidden><label class="visually-hidden" for="organize-plan">{Plan}</label><select id="organize-plan" disabled></select><p class="organize-note"></p></div>
                </div>
                <fieldset class="organize-row organize-task" data-part="task" hidden>
                    <legend>${allTasks ? 'Task' : `<label class="organize-switch"><input type="checkbox" name="makeTask" role="switch"><span class="organize-track" aria-hidden="true"></span><span>${writing || one ? 'Make it a task' : tasks.length ? 'Make the chats tasks too' : 'Make them tasks'}</span></label>`}</legend>
                    <div role="radiogroup" aria-label="Status"><span class="organize-label" aria-hidden="true">Status</span><div class="organize-chips">${chips('status', Object.entries(TASK_WORDS).map(([value, label]) => ({ value, label })))}</div></div>
                    <div role="group" aria-label="Due date"><span class="organize-label" aria-hidden="true">Due</span><div class="organize-chips">${quickDates().map(({ label, value }) => `<button type="button" class="organize-chip" data-date="${value}" aria-pressed="false"><span>${label}</span></button>`).join('')}<input type="date" name="due" aria-label="Due date"><input type="time" name="time" aria-label="Time it is due, Pacific time (optional)" title="Time (optional, Pacific)"></div></div>
                    <div role="radiogroup" aria-label="Priority"><span class="organize-label" aria-hidden="true">Priority</span><div class="organize-chips">${chips('priority', PRIORITY_ORDER.map(({ id, label, icon }) => ({ value: id || 'none', label, icon })))}</div></div>
                    <div role="group" aria-label="Who does it" data-part="who"><span class="organize-label" aria-hidden="true">Who</span><div class="organize-chips" data-people></div></div>
                </fieldset>
            </div>
            <footer class="organize-foot"><p class="organize-status" role="status"></p><button type="submit" class="organize-go"></button></footer>
        </form>`);
    const form = dialog.querySelector('form');
    const part = name => dialog.querySelector(`[data-part="${name}"]`);
    const find = selector => dialog.querySelector(selector);
    const field = name => form.elements[name];
    const go = find('.organize-go'), status = find('.organize-status'), where = find('#organize-where'), planSelect = find('#organize-plan'), personSelect = find('#organize-person');
    const textBox = find('.organize-text');
    const makeTask = field('makeTask');
    const pick = (name, value) => { const input = find(`input[name="${name}"][value="${CSS.escape(value)}"]`); if (input) input.checked = true; };

    if (writing) textBox.value = text;
    else {
        find('.organize-picked').append(...entries.slice(0, 3).map(entry => {
            const item = document.createElement('li');
            item.innerHTML = `<span aria-hidden="true">${entry.kind === 'task' ? '☑' : '💬'}</span> ${entry.kind === 'task' || !entry.senderName ? '' : `<b>${esc(entry.senderName)}</b> `}${esc(excerpt(entry.name))}`;
            return item;
        }));
        if (entries.length > 3) find('.organize-picked').insertAdjacentHTML('beforeend', `<li>and ${entries.length - 3} more</li>`);
    }

    // ----- Where
    const startItem = writing ? itemId || '' : sameValue(entries.map(entry => entry.itemId || '')) ?? KEEP;
    const startWhere = replyTo ? REPLY : startItem;
    const list = (label, children) => { const group = document.createElement('optgroup'); group.label = planText(label); group.append(...children); return group; };
    const items = planItems(startItem === KEEP ? null : startItem);
    where.append(...[
        replyTo && new Option(`Reply to ${replyTo.sender}`, REPLY),
        startItem === KEEP && new Option('Where each one is now', KEEP),
        new Option(planText('The whole {plan}'), ''),
        items.length && list('About an item', items.map(({ id, name }) => new Option(name, id))),
        canEdit && list('Somewhere else', [new Option('New item…', NEW_ITEM), ...(signedIn ? [new Option(planText('Another {plan}…'), OTHER_PLAN)] : [])])
    ].filter(Boolean));
    where.value = startWhere;

    // ----- Who sees it
    const canWritePrivately = writing && signedIn && people.length > 0;
    part('audience').hidden = !canWritePrivately && !(writing && hasGuests && canEdit);
    if (!canWritePrivately) find('input[value="private"]').closest('label').hidden = true;
    if (!canEdit) find('input[value="team"] + span').textContent = planText('Everyone on the {plan}');
    personSelect.append(new Option('Choose a person…', ''), ...[...people].sort((a, b) => a.name.localeCompare(b.name)).map(({ id, name }) => new Option(name, id)));
    pick('audience', person ? 'private' : 'team');
    if (person) personSelect.value = person;

    // ----- Task
    const taskRecords = tasks.map(entry => entry.task);
    const startStatus = sameValue(taskRecords.map(task => task.fields?.Status || 'pending'));
    const startPriority = taskRecords.length ? sameValue(taskRecords.map(task => taskPriority(task)?.id || 'none')) : undefined;
    part('task').hidden = !canEdit;
    if (startStatus) pick('status', startStatus);
    if (startPriority) pick('priority', startPriority);
    field('due').value = sameValue(taskRecords.map(task => String(task.fields?.DueDate || '').slice(0, 10))) || '';
    field('time').value = sameValue(taskRecords.map(task => dueOf(task).time || '')) || '';
    if (makeTask) makeTask.checked = asTask || focus === 'who';

    const audience = () => form.elements.audience.value;
    const isPrivate = () => audience() === 'private';
    const taskOn = () => canEdit && !isPrivate() && (allTasks || tasks.length > 0 || !!makeTask?.checked);
    const destination = () => (where.value === OTHER_PLAN ? planSelect.value : planId);

    function drawPeople() {
        const box = find('[data-people]');
        if (!signedIn) { box.innerHTML = '<span class="organize-note">Sign in to give tasks to people.</span>'; return; }
        if (!options && destination()) { box.innerHTML = '<span class="organize-note">Loading…</span>'; return; }
        const shown = (options || []).filter(option => option.status !== 'expired' || chosenPeople.includes(option.key));
        if (!shown.length) { box.innerHTML = `<span class="organize-note">${planHtml('No one else is on this {plan} yet.')}</span>`; return; }
        box.replaceChildren(...shown.map(option => {
            const button = document.createElement('button');
            const on = chosenPeople.includes(option.key) || (!!option.alias && chosenPeople.includes(option.alias));
            button.type = 'button';
            button.className = 'organize-chip';
            button.setAttribute('aria-pressed', String(on));
            button.innerHTML = `<span>${esc(option.label)}${option.status === 'invited' ? ' · invited' : ''}</span>`;
            button.addEventListener('click', () => {
                chosenPeople = on ? chosenPeople.filter(ref => ref !== option.key && ref !== option.alias) : [...chosenPeople, option.key];
                touch('people');
                drawPeople();
                [...box.children][shown.indexOf(option)]?.focus();
            });
            return button;
        }));
    }
    let peopleFor = null;
    async function loadPeople() {
        const plan = destination();
        if (!signedIn || !plan || peopleFor === plan) return;
        if (peopleFor) chosenPeople = []; // other people are on the other plan
        peopleFor = plan;
        options = null;
        drawPeople();
        const data = await loadTaskCollaborators(plan).catch(() => null);
        if (peopleFor !== plan || !dialog.isConnected) return;
        options = data?.options || [];
        if (!touched.has('people') && one?.taskId && plan === planId) chosenPeople = taskAssignmentRefs(planId, one.taskId);
        drawPeople();
    }

    function touch(name) {
        touched.add(name);
        if (makeTask && ['status', 'due', 'time', 'priority', 'people'].includes(name) && !tasks.length) makeTask.checked = true;
        update();
    }

    async function loadPlans() {
        if (plansLoaded) return;
        plansLoaded = true;
        planSelect.replaceChildren(new Option(planText('Loading your {plans}…'), ''));
        try {
            const plans = await api.fetchTaskMoveDestinations(planId);
            fillPlanChoices(planSelect, plans, planText(plans.length ? 'Choose a {plan}…' : 'You can’t edit any other {plan}'));
            planSelect.disabled = !plans.length;
        } catch (error) {
            plansLoaded = false;
            planSelect.replaceChildren(new Option(planText('Your {plans} didn’t load. Choose “Another {plan}” again.'), ''));
            status.textContent = error.message || '';
        }
        update();
    }

    const hasChange = () => touched.size > 0 || where.value !== startWhere || !!makeTask?.checked;
    function ready() {
        if (writing && !textBox.value.trim() && !hasPhoto) return false;
        if (writing && taskOn() && !textBox.value.trim()) return false;
        if (isPrivate()) return !!personSelect.value;
        if (where.value === NEW_ITEM && !find('#organize-item-name').value.trim()) return false;
        if (where.value === OTHER_PLAN && !planSelect.value) return false;
        return writing || hasChange();
    }

    function update() {
        const hidden = isPrivate();
        const toPlan = where.value === OTHER_PLAN;
        part('person').hidden = !hidden;
        part('where').hidden = hidden;
        part('task').hidden = !canEdit || hidden;
        part('new-item').hidden = where.value !== NEW_ITEM;
        part('plan').hidden = !toPlan;
        if (hasGuests && canEdit) find('input[value="guests"]').disabled = toPlan || where.value === REPLY;
        if (audience() === 'guests' && find('input[value="guests"]').disabled) pick('audience', 'team');
        part('task').classList.toggle('is-off', !taskOn());
        if (taskOn() && !tasks.length && !field('status').value) pick('status', 'pending');
        const due = field('due').value;
        // Several tasks with their own dates can still get the same time.
        field('time').disabled = !due && (touched.has('due') || !taskRecords.some(task => task.fields?.DueDate));
        dialog.querySelectorAll('[data-date]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.date === due)));
        const name = personSelect.selectedOptions[0]?.textContent;
        part('person').querySelector('.organize-note').textContent = !personSelect.value ? 'Only the two of you will see it.'
            : planText(`Only you and ${name} can read this. It stays in your private conversation, and shows here in the {plan}’s chat for the two of you.`);
        part('plan').querySelector('.organize-note').textContent = planText(writing ? 'The people on that {plan} will see it. It isn’t posted here.'
            : 'Replies go along, and the people on that {plan} can read them. Anyone who isn’t on it is taken off the task.');
        go.textContent = busy ? (writing ? 'Sending…' : 'Saving…') : !writing ? 'Save'
            : hidden ? (personSelect.value ? `Send to ${name} only` : 'Send privately') : taskOn() ? (asTask ? 'Add task' : 'Send as a task') : 'Send';
        go.disabled = busy || !ready();
    }

    form.addEventListener('change', event => {
        status.textContent = '';
        const { name } = event.target;
        if (name === 'status' || name === 'priority' || name === 'due' || name === 'time') touch(name);
        if (event.target === where) {
            if (where.value === NEW_ITEM) {
                const input = find('#organize-item-name');
                update();
                if (!input.value && (writing ? textBox.value : one?.text)) input.value = excerpt((writing ? textBox.value : one.text).trim().split('\n')[0], 60);
                input.select();
            }
            if (where.value === OTHER_PLAN) void loadPlans();
        }
        update();
        void loadPeople();
    });
    form.addEventListener('input', update);
    dialog.querySelectorAll('[data-date]').forEach(button => button.addEventListener('click', () => {
        field('due').value = button.getAttribute('aria-pressed') === 'true' ? '' : button.dataset.date;
        touch('due');
    }));
    find('[data-more]')?.addEventListener('click', () => { dialog.close(); addMore(); });
    find('[data-close]').addEventListener('click', () => { if (!busy) dialog.close(); });
    dialog.addEventListener('click', event => { if (event.target === dialog && !busy) dialog.close(); });
    dialog.addEventListener('keydown', event => {
        if (event.key === 'Escape') event.stopPropagation();
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); if (!go.disabled) form.requestSubmit(); }
    });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => {
        dialog.remove();
        if (!sent && writing) onCancel?.(textBox.value);
        if (trigger?.isConnected && (!document.activeElement || document.activeElement === document.body)) trigger.focus({ preventScroll: true });
    }, { once: true });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (busy || !ready()) return;
        const fields = taskOn() ? chosenTaskFields({ status: field('status').value, due: field('due').value, time: field('time').value, priority: field('priority').value }, touched) : {};
        const moved = where.value !== startWhere || (writing && where.value !== REPLY);
        const choices = {
            text: writing ? textBox.value.trim() : undefined,
            audience: audience(), personId: isPrivate() ? personSelect.value : null, personName: isPrivate() ? personSelect.selectedOptions[0].textContent : null,
            reply: where.value === REPLY,
            where: !moved || [REPLY, KEEP].includes(where.value) ? undefined : where.value === NEW_ITEM ? 'new' : where.value === OTHER_PLAN ? 'plan' : 'item',
            itemId: [NEW_ITEM, OTHER_PLAN, REPLY, KEEP].includes(where.value) ? null : where.value || null,
            itemName: find('#organize-item-name').value.trim(),
            placeName: where.value === NEW_ITEM ? find('#organize-item-name').value.trim() : where.value === OTHER_PLAN ? planSelect.selectedOptions[0]?.textContent : where.selectedOptions[0]?.textContent,
            planId: where.value === OTHER_PLAN ? planSelect.value : null,
            makeTasks: !isPrivate() && canEdit && !!makeTask?.checked, fields,
            people: taskOn() && touched.has('people') ? chosenPeople : undefined, replacePeople: !!one
        };
        busy = true;
        form.inert = true;
        status.textContent = '';
        update();
        try {
            await apply(choices, (done, total) => { if (total > 1 && done < total) status.textContent = `${done + 1} of ${total}…`; });
            sent = true;
            dialog.close();
        } catch (error) {
            busy = false;
            form.inert = false;
            status.textContent = error.message || 'That didn’t work. Please try again.';
            update();
            go.focus();
        }
    });

    document.body.append(dialog);
    placeSheet(dialog);
    dialog.showModal();
    drawPeople();
    update();
    void loadPeople();
    if (focus === 'who') part('who').scrollIntoView({ block: 'nearest' });
    if (writing && matchMedia('(hover: hover)').matches) { textBox.focus(); textBox.setSelectionRange(textBox.value.length, textBox.value.length); } else find('[data-close]').focus();
}

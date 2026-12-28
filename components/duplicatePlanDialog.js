import { rememberCurrentPlan } from '../utils/currentPlan.js';
import * as api from '../api.js';
import { state } from '../state.js';
import { CONSTANTS } from '../config.js';
import { buildPlanShareUrl } from '../utils/planShareLinks.js';
import { planHtml, planText } from '../utils/planWording.js';

const MAX_NAME = 200;
const count = (total, word) => `${total} ${word}${total === 1 ? '' : 's'}`;

function listPeople(people) {
    const names = people.slice(0, 4).map(person => (person.role === 'viewer' ? `${person.name} (view only)` : person.name));
    return people.length > 4 ? `${names.join(', ')} and ${people.length - 4} more` : names.join(', ');
}

/** Duplicate the open plan, choosing its name, what comes along and who it is shared with. */
export async function showDuplicatePlanDialog(planId, trigger = document.activeElement) {
    if (!planId || document.getElementById('duplicate-plan-dialog')) return;

    const dialog = document.createElement('dialog');
    dialog.id = 'duplicate-plan-dialog';
    dialog.className = 'link-plan-dialog';
    dialog.setAttribute('aria-labelledby', 'duplicate-plan-title');
    dialog.innerHTML = planHtml(`
        <h2 id="duplicate-plan-title">Duplicate {plan}</h2>
        <p data-intro>Makes a separate copy that you own, with the same items, notes, quantities and details. Chats, payments, RSVPs and published status start fresh.</p>
        <form>
            <div data-options>
                <label for="duplicate-plan-name">New {plan} name</label>
                <input type="text" id="duplicate-plan-name" maxlength="${MAX_NAME}" required autocomplete="off">
                <fieldset class="duplicate-plan-options" data-content disabled>
                    <legend>Bring along</legend>
                    <label><input type="checkbox" name="tasks"><span>Tasks</span><small data-tasks>Checking…</small></label>
                    <label><input type="checkbox" name="dates"><span>Date and times</span><small data-dates>Checking…</small></label>
                    <label><input type="checkbox" name="reactions"><span>Reactions and completed marks</span><small>Emoji votes on items, and which items are marked complete.</small></label>
                </fieldset>
                <fieldset class="duplicate-plan-options" data-people disabled>
                    <legend>Collaborators</legend>
                    <label><input type="checkbox" name="share"><span>Share with the same collaborators</span><small data-share>Checking…</small></label>
                    <label class="is-nested"><input type="checkbox" name="notify" disabled><span>Email them about it</span><small data-notify></small></label>
                </fieldset>
                <p data-packages hidden></p>
            </div>
            <div class="move-item-summary" data-result></div>
            <p class="link-plan-status" role="status"></p>
            <div class="link-plan-actions">
                <button type="button" data-close>Cancel</button>
                <button type="button" data-retry hidden>Retry</button>
                <a data-open hidden>Open new {plan}</a>
                <button type="submit" disabled>Duplicate {plan}</button>
            </div>
        </form>`);
    const $ = selector => dialog.querySelector(selector);
    const form = $('form');
    const nameInput = $('#duplicate-plan-name');
    const { tasks, dates, reactions, share, notify } = form.elements;
    const status = $('.link-plan-status');
    const submit = $('[type="submit"]');
    const close = $('[data-close]');
    const retry = $('[data-retry]');
    const open = $('[data-open]');
    const operationId = crypto.randomUUID();
    let preview = null;
    let saving = false;
    let done = false;

    const currentName = String(state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.EVENT_NAME) || planText('{Plan}'));
    nameInput.value = `${currentName.slice(0, MAX_NAME - 7)} (copy)`;

    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
    const closed = new Promise(resolve => dialog.addEventListener('close', () => {
        dialog.remove();
        trigger?.focus?.();
        resolve(done);
    }, { once: true }));
    document.body.append(dialog);
    dialog.showModal();
    nameInput.focus();
    nameInput.select();

    function syncOptions() {
        const canShare = Boolean(preview?.people.length);
        notify.disabled = !canShare || !share.checked;
        if (notify.disabled) notify.checked = false;
        $('[data-notify]').textContent = planText(notify.checked
            ? 'Sends one email with a link to the new {plan}. Skips anyone who turned email off.'
            : 'If this is off, they’re added quietly and the {plan} just appears in their list.');
        submit.disabled = !preview || saving || !nameInput.value.trim();
    }

    async function loadPreview() {
        retry.hidden = true;
        status.textContent = '';
        try {
            preview = await api.previewPlanDuplicate(planId);
        } catch (error) {
            status.textContent = error.message;
            retry.hidden = false;
            return;
        }
        if (!dialog.isConnected) return;
        const { people, pendingInvites, packages } = preview;
        tasks.checked = preview.tasks > 0;
        tasks.disabled = !preview.tasks;
        $('[data-tasks]').textContent = preview.tasks
            ? planText(`${count(preview.tasks, 'task')}, set back to not started. Assignees stay only if they’re on the new {plan}.`) : planText('This {plan} has no active tasks.');
        dates.checked = preview.hasDates;
        dates.disabled = !preview.hasDates;
        $('[data-dates]').textContent = preview.hasDates ? 'Includes item times and task due dates.' : planText('This {plan} has no dates yet.');
        share.disabled = !people.length;
        const pending = pendingInvites ? ` ${count(pendingInvites, 'pending invitation')} won’t carry over.` : '';
        $('[data-share]').textContent = (people.length ? `${listPeople(people)}.` : planText('Nobody else is on this {plan}.')) + pending;
        if (packages) {
            $('[data-packages]').textContent = planText(`${count(packages, 'linked package')} stay${packages === 1 ? 's' : ''} linked, not copied, so changes there show in both {plans}.`);
            $('[data-packages]').hidden = false;
        }
        $('[data-content]').disabled = $('[data-people]').disabled = false;
        syncOptions();
    }

    function showResult(result) {
        const lines = [];
        if (result.shared) lines.push(`Shared with ${count(result.shared, 'collaborator')}.`);
        if (result.emailed) lines.push(`Emailed ${count(result.emailed, 'person').replace('persons', 'people')}.`);
        if (result.emailFailed) lines.push(`${count(result.emailFailed, 'email')} could not be sent. Share the link with them instead.`);
        if (result.emailOff) lines.push(`${result.emailOff} not emailed: email is turned off, or there’s no address on file.`);
        lines.push(...result.warnings);
        $('[data-result]').replaceChildren(...lines.map(text => Object.assign(document.createElement('p'), { textContent: text })));
        $('#duplicate-plan-title').textContent = planText('{Plan} duplicated');
        $('[data-intro]').hidden = $('[data-options]').hidden = submit.hidden = true;
        status.textContent = `“${result.name}” is ready.`;
        open.href = buildPlanShareUrl(window.location.origin, result.id, new URLSearchParams(window.location.search).get('view') === 'present' ? 'present' : 'plan');
        open.addEventListener('click', () => rememberCurrentPlan(result.id));
        open.hidden = false;
        close.textContent = 'Stay here';
        open.focus();
    }

    retry.addEventListener('click', loadPreview);
    form.addEventListener('change', syncOptions);
    nameInput.addEventListener('input', syncOptions);
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const name = nameInput.value.trim();
        if (!preview || saving || done || !name) return;
        const options = { name, tasks: tasks.checked, dates: dates.checked, reactions: reactions.checked, share: share.checked, notify: notify.checked };
        saving = close.disabled = submit.disabled = nameInput.disabled = $('[data-content]').disabled = $('[data-people]').disabled = true;
        status.textContent = 'Duplicating…';
        try {
            const result = await api.duplicatePlan(planId, operationId, options);
            done = true;
            showResult(result);
        } catch (error) {
            status.textContent = error.message;
        } finally {
            saving = close.disabled = nameInput.disabled = $('[data-content]').disabled = $('[data-people]').disabled = false;
            syncOptions();
        }
    });

    void loadPreview();
    return closed;
}

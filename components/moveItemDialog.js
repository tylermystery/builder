import * as api from '../api.js';
import { planHtml, planText } from '../utils/planWording.js';
import { showToast } from '../ui.js';
import { state, getRecordById } from '../state.js';
import { buildPlanShareUrl } from '../utils/planShareLinks.js';
import { packageOfItem } from './packages/packageActions.js';
import { packageBlock } from './planItemActions.js';

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const listNames = names => names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;

/** Move a plan item, with all of its chats and tasks, to another plan the person can edit. */
export async function showMoveItemDialog(itemId, trigger = document.activeElement) {
    const sourcePlanId = state.session?.id;
    if (!itemId || !sourcePlanId || document.getElementById('move-item-dialog')) return;
    if (packageOfItem(itemId)) {
        showToast(packageBlock(itemId), 4500, 'info');
        return;
    }
    const itemName = getRecordById(itemId)?.fields?.Name || 'this item';

    const dialog = document.createElement('dialog');
    dialog.id = 'move-item-dialog';
    dialog.className = 'link-plan-dialog move-item-dialog';
    dialog.setAttribute('aria-labelledby', 'move-item-title');
    dialog.innerHTML = planHtml(`
        <p class="plan-packages-kicker">Move item</p>
        <h2 id="move-item-title">Move to another {plan}</h2>
        <p class="link-plan-description"></p>
        <p>All of its chats and tasks go with it, including resolved and done ones. It keeps its place, locked in or idea, and its reactions.</p>
        <form>
            <label for="move-item-destination">Destination {plan}</label>
            <select id="move-item-destination" required disabled><option value="">Loading your {plans}…</option></select>
            <div class="move-item-summary" role="status" aria-live="polite"></div>
            <p class="link-plan-status" role="alert"></p>
            <div class="link-plan-actions">
                <button type="button" data-close autofocus>Cancel</button>
                <button type="button" data-retry hidden>Retry</button>
                <a data-open-destination hidden>Open that {plan}</a>
                <button type="submit" disabled>Move item</button>
            </div>
        </form>`);
    dialog.querySelector('.link-plan-description').textContent = `Move “${itemName}” out of this ${planText('{plan}')}.`;
    const form = dialog.querySelector('form');
    const select = form.querySelector('select');
    const summary = form.querySelector('.move-item-summary');
    const status = form.querySelector('.link-plan-status');
    const submit = form.querySelector('[type="submit"]');
    const close = form.querySelector('[data-close]');
    const retry = form.querySelector('[data-retry]');
    const openDestination = form.querySelector('[data-open-destination]');
    let preview = null;
    let previewRequest = 0;
    let moving = false;
    let moved = false;

    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    dialog.addEventListener('cancel', event => { if (moving) event.preventDefault(); });
    const closed = new Promise(resolve => dialog.addEventListener('close', () => {
        dialog.remove();
        if (!moved) trigger?.focus?.();
        resolve(moved);
    }, { once: true }));
    document.body.append(dialog);
    dialog.showModal();

    function showSummary(data) {
        const lines = [];
        const what = [data.chats ? plural(data.chats, 'chat') : '', data.tasks ? plural(data.tasks, 'task') : ''].filter(Boolean);
        lines.push(what.length ? `Moves ${what.join(' and ')} along with the item.` : 'This item has no chats or tasks yet. Only the item moves.');
        if (data.alreadyInDestination) lines.push(planText('That {plan} already has this item, so the two are combined.'));
        if (data.invite.length) lines.push(`Invites ${listNames(data.invite)} to that ${planText('{plan}')} so their tasks stay assigned.`);
        if (data.unassign.length) lines.push(`Unassigns ${listNames(data.unassign)}: no email is on file to send an invitation.`);
        summary.replaceChildren(...lines.map(text => Object.assign(document.createElement('p'), { textContent: text })));
    }

    async function loadPlans() {
        retry.hidden = true;
        select.disabled = true;
        select.replaceChildren(new Option(planText('Loading your {plans}…'), ''));
        status.textContent = '';
        try {
            const plans = await api.fetchTaskMoveDestinations(sourcePlanId);
            if (!plans.length) {
                select.replaceChildren(new Option(planText('No other {plans}'), ''));
                status.textContent = planText('You don’t have edit access to any other {plan}.');
                return;
            }
            select.replaceChildren(new Option('Choose a destination', ''), ...plans.map(plan => new Option(plan.name, plan.id)));
            select.disabled = false;
            select.focus();
        } catch (error) {
            select.replaceChildren(new Option(planText('No {plans} loaded'), ''));
            status.textContent = error.message || planText('Unable to load your {plans}.');
            retry.hidden = false;
        }
    }

    retry.addEventListener('click', loadPlans);
    async function checkMove({ keepStatus = false } = {}) {
        preview = null;
        submit.disabled = true;
        summary.replaceChildren();
        if (!keepStatus) status.textContent = '';
        if (!select.value) return;
        const request = ++previewRequest;
        summary.textContent = 'Checking what moves…';
        try {
            const data = await api.previewItemMove(itemId, sourcePlanId, select.value);
            if (request !== previewRequest) return;
            preview = data;
            showSummary(data);
            submit.disabled = false;
        } catch (error) {
            if (request !== previewRequest) return;
            summary.replaceChildren();
            status.textContent = error.message || 'Unable to check this move.';
        }
    }
    select.addEventListener('change', () => checkMove());

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!preview || moving || moved) return;
        const destinationId = select.value;
        const destinationName = select.selectedOptions[0]?.textContent || planText('the other {plan}');
        moving = close.disabled = submit.disabled = select.disabled = true;
        status.textContent = 'Moving…';
        try {
            const result = await api.moveItemToPlan(itemId, sourcePlanId, destinationId, preview.fingerprint, itemName);
            moved = true;
            const notes = [];
            if (result.invited?.length) notes.push(`Invited ${listNames(result.invited)}.`);
            if (result.unassigned?.length) notes.push(`Unassigned ${listNames(result.unassigned)}.`);
            status.textContent = `Moved to ${destinationName}. ${notes.join(' ')}`.trim();
            summary.replaceChildren();
            openDestination.href = buildPlanShareUrl(window.location.origin, destinationId, 'present');
            openDestination.hidden = false;
            submit.hidden = true;
            close.textContent = 'Done';
            openDestination.focus();
            const { setUCPItemScope } = await import('./unifiedChatPanel.js');
            setUCPItemScope(null);
            showToast(`Moved “${itemName}” to ${destinationName}`, 3000);
        } catch (error) {
            status.textContent = error.message || 'Unable to move this item. Please try again.';
            select.disabled = false;
            submit.disabled = !preview;
            // The plans may have changed: check again before the next attempt.
            if (/changed|review/i.test(status.textContent)) void checkMove({ keepStatus: true });
        } finally {
            moving = close.disabled = false;
        }
    });

    void loadPlans();
    return closed;
}

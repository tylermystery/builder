import * as api from '../api.js';
import { planHtml, planText } from '../utils/planWording.js';
import { showToast } from '../ui.js';
import { state, getRecordById } from '../state.js';
import { fillPlanChoices } from '../utils/recentPlans.js';
import { buildPlanShareUrl } from '../utils/planShareLinks.js';
import { packageNameForKey } from './packages/packageActions.js';

function planItems(currentItemId) {
    const ids = new Set([...(state.cart?.lockedItems?.keys() || []), ...(state.cart?.items?.keys() || [])]);
    if (currentItemId) ids.add(currentItemId);
    return [...ids].map(id => ({ id, name: getRecordById(id)?.fields?.Name || packageNameForKey(id) || 'Unnamed item' }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Move an open chat to an item in this plan, or with its replies to another plan.
 * @param {{ id: string, senderName: string, content: string, componentId?: string, replyCount?: number }} message
 * @param {{ shared?: boolean, trigger?: HTMLElement }} [options] shared: it also has a community copy
 */
export function showMoveChatDialog(message, { shared = false, trigger = document.activeElement } = {}) {
    const sourcePlanId = state.session?.id;
    if (!message?.id || !sourcePlanId || document.getElementById('move-chat-dialog')) return;
    const signedIn = !!state.session.user?.isAuthenticated;

    const dialog = document.createElement('dialog');
    dialog.id = 'move-chat-dialog';
    dialog.className = 'link-plan-dialog move-chat-dialog';
    dialog.setAttribute('aria-labelledby', 'move-chat-title');
    dialog.innerHTML = planHtml(`
        <h2 id="move-chat-title">Move chat</h2>
        <p class="link-plan-description"></p>
        <form>
            <fieldset class="move-chat-where">
                <legend class="visually-hidden">Where to move it</legend>
                <label><input type="radio" name="where" value="item" checked> Item in this {plan}</label>
                <label><input type="radio" name="where" value="plan"${signedIn ? '' : ' disabled'}> Another {plan}${signedIn ? '' : ' (sign in first)'}</label>
            </fieldset>
            <div data-for="item">
                <label for="move-chat-item">{Plan} item</label>
                <select id="move-chat-item"></select>
            </div>
            <div data-for="plan" hidden>
                <label for="move-chat-plan">Destination {plan}</label>
                <select id="move-chat-plan" disabled></select>
                <p class="move-chat-note">Its replies and reactions go with it, and that {plan}’s collaborators can read them. Any item link is cleared.</p>
            </div>
            <p class="move-chat-note" data-shared hidden>The copy shared with the community stays where it is and stops following edits here.</p>
            <p class="link-plan-status" role="status"></p>
            <div class="link-plan-actions">
                <button type="button" data-close>Cancel</button>
                <button type="button" data-retry hidden>Retry</button>
                <a data-open-destination hidden>Open that {plan}</a>
                <button type="submit" disabled>Move chat</button>
            </div>
        </form>`);
    const excerpt = message.content.length > 90 ? `${message.content.slice(0, 90).trim()}…` : message.content;
    dialog.querySelector('.link-plan-description').textContent = `${message.senderName}: “${excerpt}”`;
    const form = dialog.querySelector('form');
    const find = selector => form.querySelector(selector);
    const itemSelect = find('#move-chat-item');
    const planSelect = find('#move-chat-plan');
    const status = find('.link-plan-status');
    const submit = find('[type="submit"]');
    const close = find('[data-close]');
    const retry = find('[data-retry]');
    const openDestination = find('[data-open-destination]');
    const currentItem = message.componentId || '';
    let plansLoaded = false;
    let loading = false;
    let moving = false;

    itemSelect.replaceChildren(new Option(planText('Whole {plan} (no item)'), ''), ...planItems(currentItem).map(item => new Option(item.name, item.id)));
    itemSelect.value = currentItem;

    const where = () => form.elements.where.value;
    function update() {
        const toPlan = where() === 'plan';
        find('[data-for="item"]').hidden = toPlan;
        find('[data-for="plan"]').hidden = !toPlan;
        submit.disabled = moving || (toPlan ? !planSelect.value : itemSelect.value === currentItem);
        find('[data-shared]').hidden = !shared || submit.disabled;
    }

    async function loadPlans() {
        if (loading || plansLoaded) return;
        loading = true;
        retry.hidden = true;
        status.textContent = '';
        planSelect.disabled = true;
        planSelect.replaceChildren(new Option(planText('Loading your {plans}…'), ''));
        try {
            const plans = await api.fetchTaskMoveDestinations(sourcePlanId);
            plansLoaded = true;
            fillPlanChoices(planSelect, plans, planText(plans.length ? 'Choose a {plan}…' : 'No other {plans}'));
            planSelect.disabled = !plans.length;
            if (!plans.length) status.textContent = planText('You don’t have edit access to any other {plan}.');
        } catch (error) {
            planSelect.replaceChildren(new Option(planText('No {plans} loaded'), ''));
            status.textContent = error.message || planText('Unable to load your {plans}.');
            retry.hidden = where() !== 'plan';
        } finally {
            loading = false;
            update();
        }
    }

    form.addEventListener('change', event => {
        if (event.target.name === 'where') {
            status.textContent = '';
            retry.hidden = true;
            if (where() === 'plan') void loadPlans();
        }
        update();
    });
    retry.addEventListener('click', loadPlans);
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    dialog.addEventListener('cancel', event => { if (moving) event.preventDefault(); });
    dialog.addEventListener('close', () => { dialog.remove(); if (trigger?.isConnected) trigger.focus(); }, { once: true });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (submit.disabled || moving) return;
        const toPlan = where() === 'plan';
        const select = toPlan ? planSelect : itemSelect;
        const target = select.value;
        const name = select.selectedOptions[0].textContent;
        moving = true;
        const controls = [...form.elements].filter(control => !control.disabled);
        controls.forEach(control => { control.disabled = true; });
        status.textContent = 'Moving…';
        try {
            if (toPlan) {
                await api.moveChatToPlan(message.id, sourcePlanId, target);
                status.textContent = `Moved to ${name}.`;
                openDestination.href = buildPlanShareUrl(window.location.origin, target, 'present');
                openDestination.hidden = false;
                submit.hidden = true;
                close.textContent = 'Done';
                close.disabled = false;
                moving = false;
                openDestination.focus();
                return;
            }
            await api.moveChatToItem(message.id, target || null);
            moving = false;
            dialog.close();
            showToast(target ? `Chat moved to ${name}` : planText('Chat moved to the whole {plan}'), 2500);
        } catch (error) {
            moving = false;
            controls.forEach(control => { control.disabled = false; });
            status.textContent = error.message || 'Unable to move this chat. Please try again.';
            update();
        }
    });

    document.body.append(dialog);
    dialog.showModal();
    update();
    itemSelect.focus();
}

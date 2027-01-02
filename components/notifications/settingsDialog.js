// The notification settings window: one chat, the open plan and everything, each "as set one level up" until
// chosen; and the defaults this person may set for people who haven't chosen. Saves as soon as something changes.
import { BY, CHOICES, WHEN } from '../../utils/notificationRules.mjs';
import { loadPlanNotifications, notificationsRequest } from '../../utils/notificationState.js';
import { state } from '../../state.js';
import { planText } from '../../utils/planWording.js';
import { buildDefaultControl } from './defaultControl.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const FROM = { 'plan-default': 'the {plan}’s default', 'store-default': 'the store’s default', 'platform-default': 'WTFun’s default', fallback: 'the standard setting' };

/** @param {{ planId?: string, chat?: { id: string, name: string }, trigger?: HTMLElement }} options */
export function openNotificationSettings({ planId = state.session?.id || null, chat = null, trigger = document.activeElement } = {}) {
    if (document.getElementById('notification-settings')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'notification-settings';
    dialog.className = 'notices-window';
    dialog.setAttribute('aria-labelledby', 'notices-title');
    dialog.innerHTML = `<header><h2 id="notices-title">Notifications</h2><button type="button" class="notices-x" data-close aria-label="Close">&times;</button></header>
        <div class="notices-body" aria-busy="true"><p>Loading…</p></div><p class="notices-status" role="status"></p>`;
    const body = dialog.querySelector('.notices-body'), status = dialog.querySelector('.notices-status');
    let data = null;

    const section = ({ scope, title, mine, inherited, now }) => {
        const { texts } = data.account;
        const first = scope === 'account' ? 'Not chosen' : `Same as ${inherited}`;
        // An older setting that can be kept but not chosen again.
        const kept = scope === 'account' && !mine.when && now.from === 'account' ? now.when : null;
        const shown = mine.when || (kept && CHOICES.includes(kept) ? kept : kept ? 'kept' : '');
        const option = (value, label) => `<option value="${value}"${value === shown ? ' selected' : ''}>${esc(label)}</option>`;
        return `<fieldset data-scope="${scope}"><legend>${esc(title)}</legend>
            <label>When<select data-when>${option('', first)}${kept === 'digest' ? option('kept', WHEN.digest.label) : ''}${CHOICES.map(key => option(key, WHEN[key].label)).join('')}</select></label>
            <p class="notices-about">${esc(WHEN[now.when].about)}.${!mine.when && FROM[now.from] ? ` That is ${esc(planText(FROM[now.from]))}.` : ''}</p>
            ${now.when === 'app' ? '' : texts.on ? `<label>How<select data-by><option value="">${scope === 'account' ? 'Text (you signed up for texts)' : 'Same as above'}</option>${Object.entries(BY).map(([key, label]) => `<option value="${key}"${key === mine.by ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
                ${texts.ready ? '' : '<p class="notices-about">Texts aren’t switched on yet, so you get emails until they are.</p>'}${scope === 'account' ? '<p class="notices-about"><a href="/text-updates.html">Change or remove your number</a></p>' : ''}` : scope === 'account' ? '<p class="notices-about">By email. <a href="/text-updates.html">Get chats by text</a></p>' : ''}
        </fieldset>`;
    };

    function draw() {
        const { account, plan, store, platform } = data;
        const threads = plan?.threads || {};
        const chatMine = chat ? threads[chat.id] || {} : null;
        body.innerHTML = [
            section({ scope: 'account', title: planText('All your {plans}'), mine: account.mine, now: account.now }),
            plan?.onPlan ? section({ scope: 'plan', title: planText(`This {plan}: ${plan.name || 'untitled'}`), mine: plan.mine, now: plan.now, inherited: planText(plan.now.from === 'plan-default' ? FROM['plan-default'] : 'all your {plans}') }) : '',
            plan?.onPlan && chat ? section({ scope: 'thread', title: `This chat: ${chat.name}`, mine: chatMine, now: chatMine.when ? { when: chatMine.when } : plan.now, inherited: planText('this {plan}') }) : '',
            !chat && Object.keys(threads).length ? `<p class="notices-about">You also chose differently for ${Object.keys(threads).length} chat${Object.keys(threads).length === 1 ? '' : 's'} here. Change that with 🔔 in the chat.</p>` : ''
        ].join('');
        // The closest setting first.
        body.replaceChildren(...[...body.children].filter(each => each.tagName === 'FIELDSET').reverse(), ...[...body.children].filter(each => each.tagName !== 'FIELDSET'));
        const { tasks } = account;
        if (tasks) body.insertAdjacentHTML('beforeend', `<fieldset class="notices-tasks"><legend>Your tasks</legend>
            <label class="notices-check"><input type="checkbox" data-tasks="remind"${tasks.on ? ' checked' : ''}><span>Remind me an hour before a task is due</span></label>
            <p class="notices-about">For tasks given to you that have a time. By email${tasks.text && tasks.on && account.now.by !== 'email' ? ', or by text as you chose above' : ''}.</p>
            ${tasks.consent && tasks.on && account.now.by !== 'email' ? `<label class="notices-check"><input type="checkbox" data-tasks="text"${tasks.text ? ' checked' : ''}><span>${esc(tasks.consent)}</span></label>` : ''}</fieldset>`);
        const defaults = [
            plan?.maySetDefault && buildDefaultControl({ scope: 'plan-default', planId, label: planText('On this {plan}'), value: plan.default, onSaved: saved }),
            store?.maySetDefault && buildDefaultControl({ scope: 'store-default', storeId: store.id, label: planText(`On every {plan} of ${store.name}`), value: store.default, onSaved: saved }),
            platform.maySetDefault && buildDefaultControl({ scope: 'platform-default', label: 'Everywhere on WTFun', value: platform.default, onSaved: saved })
        ].filter(Boolean);
        if (defaults.length) {
            const box = Object.assign(document.createElement('details'), { className: 'notices-defaults' });
            box.append(Object.assign(document.createElement('summary'), { textContent: 'Defaults for people who haven’t chosen' }), ...defaults);
            body.append(box);
        }
        body.removeAttribute('aria-busy');
    }

    const saved = message => { status.textContent = message; void loadPlanNotifications(); return load(); };

    async function load() {
        try {
            data = await notificationsRequest('GET', null, planId ? { plan: planId } : null);
            const open = body.querySelector('.notices-defaults')?.open;
            const focused = dialog.contains(document.activeElement) ? document.activeElement : null;
            const labelled = focused?.closest('.notice-default')?.querySelector('label').textContent;
            const at = focused?.closest('[data-scope]')?.dataset.scope, which = focused?.matches('[data-by]') ? '[data-by]' : '[data-when]';
            draw();
            if (open) body.querySelector('.notices-defaults')?.setAttribute('open', '');
            if (labelled) [...body.querySelectorAll('.notice-default')].find(box => box.querySelector('label').textContent === labelled)?.querySelector('select').focus();
            if (at) body.querySelector(`[data-scope="${at}"] ${which}`)?.focus();
        } catch (error) { if (!data) body.innerHTML = `<p>${esc(error.message)}</p>`; }
    }

    async function saveTasks(input) {
        const which = input.dataset.tasks;
        status.textContent = 'Saving…';
        input.disabled = true;
        try { await notificationsRequest('PUT', { scope: 'tasks', [which]: input.checked }); status.textContent = 'Saved.'; } catch (error) { status.textContent = error.message; }
        await load();
        body.querySelector(`[data-tasks="${which}"]`)?.focus();
    }

    body.addEventListener('change', async event => {
        if (event.target.dataset.tasks) { await saveTasks(event.target); return; }
        const box = event.target.closest('[data-scope]');
        if (!box) return;
        const when = box.querySelector('[data-when]').value, by = box.querySelector('[data-by]');
        const scope = box.dataset.scope;
        const before = scope === 'account' ? data.account.mine : scope === 'plan' ? data.plan.mine : data.plan.threads[chat.id] || {};
        if (when === 'kept' && !event.target.matches('[data-by]')) return;
        status.textContent = 'Saving…';
        body.querySelectorAll('select').forEach(select => { select.disabled = true; });
        try {
            await notificationsRequest('PUT', { scope, ...(scope !== 'account' && { plan: planId }), ...(scope === 'thread' && { thread: chat.id }),
                ...(when === 'kept' ? { keep: true } : { when: when || null }), by: (by ? by.value : before.by) || null });
            status.textContent = 'Saved.';
            void loadPlanNotifications();
        } catch (error) { status.textContent = error.message; }
        body.querySelectorAll('select').forEach(select => { select.disabled = false; });
        event.target.focus();
        await load();
    });
    dialog.addEventListener('click', event => { if (event.target === dialog || event.target.closest('[data-close]')) dialog.close(); });
    dialog.addEventListener('close', () => { dialog.remove(); if (trigger?.isConnected) trigger.focus?.({ preventScroll: true }); });
    document.body.append(dialog);
    dialog.showModal();
    void load();
}

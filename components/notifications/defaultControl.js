// The default for people who never chose when to hear about chats: for a plan, a store's plans, or everyone.
import { CHOICES, FALLBACK, WHEN } from '../../utils/notificationRules.mjs';
import { notificationsRequest } from '../../utils/notificationState.js';

const INHERIT = { 'plan-default': 'As the store or WTFun sets it', 'store-default': 'As WTFun sets it', 'platform-default': `Standard: ${WHEN[FALLBACK].label.toLowerCase()}` };
let made = 0;

/** @returns {HTMLElement} a labelled select that saves as soon as it changes */
export function buildDefaultControl({ scope, label, value, planId, storeId, disabled = false, onSaved }) {
    const box = document.createElement('div');
    box.className = 'notice-default';
    const id = `notice-default-${++made}`;
    const name = Object.assign(document.createElement('label'), { htmlFor: id, textContent: label });
    const select = Object.assign(document.createElement('select'), { id, disabled });
    select.append(new Option(INHERIT[scope], ''), ...CHOICES.map(key => new Option(WHEN[key].label, key)));
    select.value = value || '';
    const note = document.createElement('small');
    note.setAttribute('role', 'status');
    let saved = select.value;
    select.addEventListener('change', async () => {
        select.disabled = true;
        note.textContent = 'Saving…';
        try {
            await notificationsRequest('PUT', { scope, when: select.value || null, ...(planId && { plan: planId }), ...(storeId && { store: storeId }) });
            saved = select.value;
            const message = 'Saved. Anyone who chose for themselves keeps their choice.';
            select.disabled = false;
            select.focus();
            note.textContent = message;
            await onSaved?.(message); // draws this again
            return;
        } catch (error) {
            select.value = saved;
            note.textContent = error.message;
        }
        select.disabled = false;
        select.focus();
    });
    box.append(name, select, note);
    return box;
}

/** The same for a store's or the platform's settings page, which reads the value itself. */
export function mountDefaultControl(container, { scope, storeId }) {
    const label = scope === 'store-default' ? 'For people on this store’s plans who haven’t chosen when to hear about chats' : 'For everyone who hasn’t chosen when to hear about chats';
    container.textContent = 'Loading…';
    notificationsRequest('GET', null, storeId ? { store: storeId } : null).then(({ store, platform }) => {
        const found = scope === 'store-default' ? store : platform;
        container.replaceChildren(buildDefaultControl({ scope, storeId, label, value: found?.default, disabled: !found?.maySetDefault }));
    }, error => { container.textContent = error.message; });
}

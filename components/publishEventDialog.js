// Publish the open plan as an event, choose which stores list it, or change that later.
import { state } from '../state.js';
import { escapeHtml, generateSlug, getShopUrlParam } from '../utils.js';
import { isListed, publishEvent, readEventListing } from '../utils/publishedEvent.js';
import { getStoreTaxonomy } from '../utils/storeTaxonomy.mjs';
import { planHtml } from '../utils/planWording.js';
import { element } from './packages/packageView.js';

const storeName = id => state.stores.all.find(store => store.id === id)?.fields.Name || 'Another store';
const nameList = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });
export const storeNames = ids => nameList.format(ids.map(storeName));

/**
 * The stores to offer: every one this person publishes for, plus any the event is already
 * in, which they can see but not change. The plan's own store comes first.
 */
export function listingStores(stores, userId, planStoreIds = [], listedIds = []) {
    const mine = stores.filter(store => (store.fields?.PublishPermission || []).includes(userId)).map(store => store.id);
    const rank = id => (planStoreIds.includes(id) ? 0 : 1);
    return [...new Set([...mine, ...listedIds])].sort((a, b) => rank(a) - rank(b)).map(id => ({ id, locked: !mine.includes(id) }));
}

/** Links and emails take their branding from the first store, so the order already saved is kept. */
export const orderStores = (chosen, listedIds) => [...listedIds.filter(id => chosen.includes(id)), ...chosen.filter(id => !listedIds.includes(id))];

/** Resolves to the listing when it was published or updated, otherwise null. */
export async function showPublishEventDialog() {
    if (document.getElementById('publish-event-dialog')) return null;
    const planId = state.session.id;
    const trigger = document.activeElement;
    const dialog = element('dialog', '', 'link-plan-dialog publish-package-dialog publish-event-dialog');
    dialog.id = 'publish-event-dialog';
    dialog.setAttribute('aria-labelledby', 'publish-event-title');
    dialog.innerHTML = planHtml(`
        <p class="plan-packages-kicker">Event</p>
        <h2 id="publish-event-title">Publish this event</h2>
        <form>
            <fieldset disabled>
                <div role="group" aria-labelledby="publish-event-stores">
                    <p id="publish-event-stores" class="publish-group-label">Stores that list it</p>
                    <div data-stores></div>
                </div>
                <label for="publish-event-category">Category</label>
                <input id="publish-event-category" name="category" type="text" maxlength="200" list="publish-event-categories" autocomplete="off" aria-describedby="publish-event-category-note">
                <datalist id="publish-event-categories"></datalist>
                <p id="publish-event-category-note" class="publish-note">The row it appears in when people browse. It is the same in every store.</p>
                <p class="publish-note">The name, description, date and time come from your {plan}. It is one event everywhere, so all RSVPs stay together.</p>
            </fieldset>
            <p class="link-plan-status" role="status">Loading…</p>
            <div class="link-plan-actions">
                <button type="button" data-photos hidden>Photos &amp; page settings</button>
                <button type="button" data-close>Cancel</button>
                <button type="submit" disabled>Publish</button>
            </div>
        </form>`);
    const form = dialog.querySelector('form');
    const fields = form.querySelector('fieldset');
    const list = form.querySelector('[data-stores]');
    const status = form.querySelector('.link-plan-status');
    const submit = form.querySelector('[type="submit"]');
    const cancel = form.querySelector('[data-close]');
    let listing = null;
    let listedIds = [];
    let live = false;
    let result = null;
    let busy = true;

    const chosen = () => [...list.querySelectorAll('input:checked')].map(input => input.value);
    const check = () => {
        const none = !chosen().length;
        submit.disabled = busy || (none && !live);
        if (busy) return;
        status.textContent = !none ? '' : live
            ? 'It will not show in any store’s catalog or search. Its link and RSVPs keep working.' : 'Choose at least one store.';
    };
    const setBusy = value => { busy = value; fields.disabled = submit.disabled = cancel.disabled = value; };

    const openPhotos = async record => {
        const { showPageSettingsDialog } = await import('./pageSettingsDialog.js');
        if (await showPageSettingsDialog(record)) result ||= record;
    };
    form.querySelector('[data-photos]').addEventListener('click', () => openPhotos(listing));
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    dialog.addEventListener('cancel', event => { if (busy && fields.dataset.saving) event.preventDefault(); });
    list.addEventListener('change', check);
    const closed = new Promise(resolve => dialog.addEventListener('close', () => {
        dialog.remove();
        trigger?.focus?.();
        resolve(result);
    }, { once: true }));

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (busy) return;
        const stores = orderStores(chosen(), listedIds);
        setBusy(true);
        fields.dataset.saving = 'true';
        status.textContent = live ? 'Updating…' : 'Publishing…';
        try {
            if (planId !== state.session.id) throw new Error('Another plan was opened.');
            result = await publishEvent({ listingId: listing?.id, stores, categories: form.elements.category.value.trim() || 'Events' });
            showDone(result.fields.Stores || []);
        } catch (error) {
            console.error('Could not publish the event:', error);
            setBusy(false);
            check();
            status.textContent = `The event could not be ${live ? 'updated' : 'published'}. Please try again.`;
        }
        delete fields.dataset.saving;
    });

    function showDone(stores) {
        const done = element('div', '', 'publish-event-done');
        const note = element('p', stores.length ? `People can now find it in ${storeNames(stores)}.` : 'It is no longer in any store. Its link and RSVPs keep working.');
        note.setAttribute('role', 'status');
        done.append(note, ...stores.map(id => {
            const link = element('a', `View in ${storeName(id)}`);
            link.href = `/item/${generateSlug(result.fields.Name, result.id)}?${getShopUrlParam(id, state.stores.all)}&full=1`;
            link.target = '_blank';
            link.rel = 'noopener';
            return link;
        }));
        const actions = element('div', '', 'link-plan-actions');
        const close = element('button', 'Done');
        close.type = 'button';
        close.addEventListener('click', () => dialog.close());
        const photos = element('button', 'Add photos');
        photos.type = 'button';
        photos.addEventListener('click', () => openPhotos(state.records.all.find(record => record.id === result.id) || result));
        actions.append(photos, close);
        dialog.querySelector('h2').textContent = live ? 'Event updated' : 'Event published';
        form.replaceWith(done, actions);
        busy = false;
        close.focus();
    }

    document.body.append(dialog);
    dialog.showModal();

    readEventListing(planId).then(found => {
        listing = found;
        live = isListed(found);
        listedIds = found?.fields.Stores || [];
        const planStores = state.session.storeIds?.length ? state.session.storeIds : [state.session.storeId].filter(Boolean);
        const options = listingStores(state.stores.all, state.session.user.id, planStores, listedIds);
        // Not in any store yet: suggest the plan's own, or the one that is open.
        const mine = options.filter(option => !option.locked).map(option => option.id);
        const home = planStores.filter(id => mine.includes(id));
        const start = listedIds.length ? listedIds : home.length ? home : mine.filter(id => id === state.ui.activeShopId);
        list.innerHTML = options.map(({ id, locked }) => `<label class="publish-choice"><input type="checkbox" value="${escapeHtml(id)}"${start.includes(id) ? ' checked' : ''}${locked ? ' disabled' : ''}>
            <span><strong>${escapeHtml(storeName(id))}</strong>${locked ? '<small>Only this store’s publishers can remove it.</small>'
        : planStores.includes(id) ? planHtml('<small>This {plan}’s store</small>') : ''}</span></label>`).join('');
        const active = state.stores.all.find(store => store.id === (home[0] || state.ui.activeShopId));
        const { categories } = getStoreTaxonomy(active, state.records.all);
        form.querySelector('datalist').append(...[...new Set(['Events', ...categories])].map(name => Object.assign(document.createElement('option'), { value: name })));
        form.elements.category.value = found?.fields.Categories || 'Events';
        if (live) {
            dialog.querySelector('h2').textContent = 'Published event';
            submit.textContent = 'Update';
            form.querySelector('[data-photos]').hidden = false;
        }
        setBusy(false);
        check();
        if (live && !listedIds.length) status.textContent = 'This event is not in any store yet, so people cannot find it by searching.';
        (list.querySelector('input:not(:disabled)') || form.elements.category).focus();
    }).catch(error => {
        console.error('Could not open the publish dialog:', error);
        status.textContent = 'This event could not be loaded. Close this and try again.';
    });
    return closed;
}

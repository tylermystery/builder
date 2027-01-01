// "Page settings", for an item's publishers: a published event's photos, and how the item shows
// its price and similar offerings (utils/itemDisplay.mjs). Opened from the item window's ☰ menu,
// its similar offerings, and the dialog that publishes an event.
import * as api from '../api.js';
import { state, invalidateRecordsIndex } from '../state.js';
import { canEditCatalogFromPage } from '../utils/catalogOrigin.mjs';
import { applyCloudinaryTransform } from '../utils/imageOptimizer.js';
import { resizeImageForUpload } from '../utils/imageResizer.js';
import { PRICE_CHOICES, SIMILAR_CHOICES, displayChoice, displayStore, loadItemDisplay, storeDisplay } from '../utils/itemDisplay.mjs';
import { uploadItemPhoto } from './modal.js';
import { element } from './packages/packageView.js';

const MOST_PHOTOS = 24;
const LARGEST_FILE = 20 * 1024 * 1024; // made smaller before it is sent

const button = (text, label, className, action) => {
    const node = element('button', text, className);
    node.type = 'button';
    if (label) node.setAttribute('aria-label', label);
    node.addEventListener('click', action);
    return node;
};

/** The photos being arranged: kept ones, and new ones (data URLs) that are uploaded when saving. */
function photoArranger(place, { onMessage }) {
    const photos = [];
    let dragged = null;
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*', multiple: true, id: 'page-settings-photos', className: 'page-photo-input' });
    const add = element('label', 'Add photos', 'page-photo-add');
    add.htmlFor = input.id;
    const grid = element('div', '', 'item-edit-photos-preview page-photo-grid');
    const note = element('p', '', 'publish-note');
    place.append(input, add, note, grid);

    const move = (from, to, focus) => {
        if (from < 0 || to < 0 || to >= photos.length || from === to) return;
        photos.splice(to, 0, ...photos.splice(from, 1));
        draw();
        const controls = grid.children[to];
        (controls.querySelector(`[data-move="${focus}"]:not(:disabled)`) || controls.querySelector('[data-move]:not(:disabled)'))?.focus();
    };
    function draw() {
        note.textContent = photos.length
            ? 'The first photo is the main one: it opens the event’s full page and is on its card and shared links. The rest follow in a row people can scroll. Drag them, or use the arrows, to change the order.'
            : 'The first photo opens the event’s full page and is on its card and shared links. Any others follow in a row people can scroll. Wide photos work best.';
        grid.replaceChildren(...photos.map((url, index) => {
            const name = `photo ${index + 1}`;
            const tile = element('div', '', `photo-preview-item${index ? '' : ' is-cover'}`);
            tile.draggable = photos.length > 1;
            tile.addEventListener('dragstart', event => { dragged = url; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', ''); tile.classList.add('is-dragged'); });
            tile.addEventListener('dragend', () => { dragged = null; tile.classList.remove('is-dragged'); });
            tile.addEventListener('dragover', event => { if (dragged && dragged !== url) { event.preventDefault(); tile.classList.add('is-target'); } });
            tile.addEventListener('dragleave', () => tile.classList.remove('is-target'));
            tile.addEventListener('drop', event => { if (dragged) { event.preventDefault(); event.stopPropagation(); move(photos.indexOf(dragged), index); } });
            const image = Object.assign(document.createElement('img'), { src: url.startsWith('data:') ? url : applyCloudinaryTransform(url, 'w_300,h_300,c_fill,f_auto,q_auto'), alt: index ? `Photo ${index + 1}` : 'Main photo', draggable: false });
            const controls = element('div', '', 'photo-controls');
            const earlier = button('←', `Move ${name} earlier`, '', () => move(index, index - 1, 'earlier'));
            earlier.dataset.move = 'earlier';
            earlier.disabled = index === 0;
            const later = button('→', `Move ${name} later`, '', () => move(index, index + 1, 'later'));
            later.dataset.move = 'later';
            later.disabled = index === photos.length - 1;
            controls.append(earlier, button('Remove', `Remove ${name}`, '', () => {
                photos.splice(index, 1);
                draw();
                (grid.children[Math.min(index, photos.length - 1)]?.querySelector('button:not(:disabled)') || input).focus();
            }), later);
            tile.append(image, index ? button('Make main', `Make ${name} the main photo`, 'photo-cover-btn', () => move(index, 0, 'later')) : element('span', 'Main photo', 'photo-cover-badge'), controls);
            return tile;
        }));
    }
    const take = async files => {
        const problems = [];
        for (const file of files) {
            if (!file.type.startsWith('image/')) { problems.push(`${file.name} isn’t a photo.`); continue; }
            if (file.size > LARGEST_FILE) { problems.push(`${file.name} is over 20 MB.`); continue; }
            if (photos.length >= MOST_PHOTOS) { problems.push(`An event can have up to ${MOST_PHOTOS} photos.`); break; }
            try {
                const url = await resizeImageForUpload(file);
                if (!photos.includes(url)) photos.push(url);
            } catch {
                problems.push(`${file.name} can’t be opened here. Try a JPEG or PNG.`);
            }
        }
        draw();
        onMessage(problems.join(' '));
    };
    input.addEventListener('change', () => { const files = [...input.files]; input.value = ''; void take(files); });
    place.addEventListener('dragover', event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); place.classList.add('is-target'); } });
    place.addEventListener('dragleave', event => { if (!place.contains(event.relatedTarget)) place.classList.remove('is-target'); });
    place.addEventListener('drop', event => {
        place.classList.remove('is-target');
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        void take([...event.dataTransfer.files]);
    });
    draw();
    return { photos, draw };
}

/** Resolves to true when something was saved. */
export async function showPageSettingsDialog(record) {
    if (document.getElementById('page-settings-dialog')) return false;
    const isEvent = record.fields['Item Type'] === 'Event';
    const trigger = document.activeElement;
    const dialog = element('dialog', '', 'link-plan-dialog publish-package-dialog page-settings-dialog');
    dialog.id = 'page-settings-dialog';
    dialog.setAttribute('aria-labelledby', 'page-settings-title');
    dialog.innerHTML = `
        <p class="plan-packages-kicker">${isEvent ? 'Event' : 'Item'}</p>
        <h2 id="page-settings-title">${isEvent ? 'Photos & page settings' : 'Page settings'}</h2>
        <form>
            <fieldset disabled>
                ${isEvent ? '<div role="group" aria-labelledby="page-settings-photo-label" data-photos><p id="page-settings-photo-label" class="publish-group-label">Photos</p></div>' : ''}
                <label for="page-settings-price">When there are several prices</label>
                <select id="page-settings-price" name="price" data-display></select>
                <label for="page-settings-similar">Similar offerings</label>
                <select id="page-settings-similar" name="similar" data-display></select>
                <p class="publish-note" data-display-note></p>
            </fieldset>
            <p class="link-plan-status" role="status">Loading…</p>
            <div class="link-plan-actions">
                <button type="button" data-close>Cancel</button>
                <button type="submit" disabled>Save</button>
            </div>
        </form>`;
    const form = dialog.querySelector('form');
    const fields = form.querySelector('fieldset');
    const status = form.querySelector('.link-plan-status');
    const submit = form.querySelector('[type="submit"]');
    const cancel = form.querySelector('[data-close]');
    const say = text => { status.textContent = text; };
    const arranger = isEvent ? photoArranger(form.querySelector('[data-photos]'), { onMessage: say }) : null;
    let photosBefore = '';
    let displayBefore = '';
    let changed = false;
    const displayNow = () => ({ price: form.elements.price.value, similar: form.elements.similar.value });
    const setBusy = busy => { fields.disabled = submit.disabled = cancel.disabled = busy; };

    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    dialog.addEventListener('cancel', event => { if (form.dataset.saving) event.preventDefault(); });
    const closed = new Promise(resolve => dialog.addEventListener('close', () => {
        dialog.remove();
        trigger?.focus?.();
        resolve(changed);
    }, { once: true }));

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (submit.disabled) return;
        setBusy(true);
        form.dataset.saving = 'true';
        try {
            if (arranger && arranger.photos.join('\n') !== photosBefore) {
                const { photos } = arranger;
                const waiting = photos.filter(url => url.startsWith('data:')).length;
                let sent = 0;
                for (let index = 0; index < photos.length; index += 1) {
                    if (!photos[index].startsWith('data:')) continue;
                    say(`Uploading photo ${sent += 1} of ${waiting}…`);
                    photos[index] = await uploadItemPhoto(photos[index], record.id); // kept, so trying again only sends the rest
                }
                say('Saving…');
                showPhotos(record, await api.setEventPhotos(record.id, photos));
                photosBefore = photos.join('\n');
                changed = true;
            }
            if (JSON.stringify(displayNow()) !== displayBefore) {
                say('Saving…');
                await api.saveItemDisplay(record.id, displayNow());
                changed = true;
            }
            if (changed && !document.body.classList.contains('presentation-active')) void window.applyFiltersAndSort?.(window.imageCache);
            dialog.close();
        } catch (error) {
            console.error('Could not save the page settings:', error);
            setBusy(false);
            say(error.message);
        }
        delete form.dataset.saving;
    });

    document.body.append(dialog);
    dialog.showModal();

    Promise.all([loadItemDisplay(), arranger && api.readEventPhotos(record.id)]).then(([, photos]) => {
        const usual = storeDisplay(displayStore(record, state.stores.all, state.ui.activeShopId));
        const choice = displayChoice(record.id);
        for (const [part, choices] of [['price', PRICE_CHOICES], ['similar', SIMILAR_CHOICES]]) {
            const select = form.elements[part];
            select.append(new Option(`Store default: ${choices[usual[part]]}`, ''), ...Object.entries(choices).map(([value, label]) => new Option(label, value)));
            select.value = choice[part] || '';
        }
        displayBefore = JSON.stringify(displayNow());
        if (arranger) {
            arranger.photos.push(...photos);
            arranger.draw();
            photosBefore = photos.join('\n');
        }
        setBusy(false);
        say('');
        if (canEditCatalogFromPage()) form.querySelector('[data-display-note]').textContent = 'Store defaults are in Store settings, under Catalog.';
        else {
            form.querySelectorAll('[data-display]').forEach(select => { select.disabled = true; });
            form.querySelector('[data-display-note]').textContent = 'This is a preview: these two can only be changed on the live site.';
        }
    }).catch(error => {
        console.error('Could not open the page settings:', error);
        say('These settings could not be loaded. Close this and try again.');
        cancel.disabled = false;
    });
    return closed;
}

/** Put the saved photos on the event on this screen, without a reload. */
function showPhotos(record, photos) {
    for (const entry of new Set([record, ...state.records.all.filter(({ id }) => id === record.id)])) api.showEventPhotos(entry, photos);
    window.imageCache?.delete(record.id);
    window.itemImagesCache?.delete(record.id);
    invalidateRecordsIndex();
}

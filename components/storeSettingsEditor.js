// Store details editor for the store dashboard. Lets a store's publishers edit
// the store settings that used to be changed by hand in Airtable, through
// /api/store-settings. Fields come from utils/storeSettingsFields.mjs.
import { SECTIONS, STORE_FIELDS, FIELD_BY_KEY, sameValue, cleanTaxonomyName, MAX_TAXONOMY_NAME } from '../utils/storeSettingsFields.mjs';
import { calendarLinkProblem } from '../utils/calendarUrl.mjs';
import { buildStoreStatuses, cleanStatusName, statusConfigFromList } from '../utils/storeStatuses.mjs';
import { describeStyle } from '../utils/storeStyle.mjs';
import { buildStyleControl } from './storeStyleEditor.js';

const ENDPOINT = '/api/store-settings';
const MAX_LOGO_SIDE = 1000;

const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key in node && typeof value !== 'string') node[key] = value;
        else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child) node.append(child);
    return node;
};

async function request(method, payload) {
    const token = localStorage.getItem('jwt');
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    let url = ENDPOINT;
    let body;
    if (method === 'GET') url += `?${new URLSearchParams(payload)}`;
    else { headers['Content-Type'] = 'application/json'; body = JSON.stringify(payload); }
    let response;
    try {
        response = await fetch(url, { method, headers, body });
    } catch {
        throw Object.assign(new Error('Could not connect. Check your connection and try again.'), { status: 0 });
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error(data?.error || `Request failed (HTTP ${response.status}).`), { status: response.status, data });
    return data;
}

const describe = (entry, value, groupings) => {
    // Changes recorded before Pillars / Categories became names hold record ids.
    if (!entry) return Array.isArray(value) ? value.map(id => groupings.get(id) || id).join(', ') || '(none)' : String(value ?? '');
    if (entry.type === 'checkbox') return value ? 'On' : 'Off';
    if (entry.type === 'storeStyle') return describeStyle(value);
    if (entry.type === 'statusList') {
        if (!Array.isArray(value) || !value.length) return '(standard statuses)';
        return value.map(s => `${s.name}${s.available ? ' (available)' : ''}${s.hidden ? ' (hidden)' : ''}`).join(', ');
    }
    if (entry.type === 'categoryNesting') {
        if (!Array.isArray(value) || !value.length) return '(none)';
        return value.map(({ name, parent }) => (parent ? `${name} in ${parent}` : `${name} at top level`)).join(', ');
    }
    if (Array.isArray(value)) {
        if (!value.length) return '(none)';
        if (entry.type === 'groupings') return value.map(id => groupings.get(id) || id).join(', ');
        return value.join(', ');
    }
    if (value === '' || value === null || value === undefined) return '(empty)';
    if (entry.choiceLabels?.[value]) return entry.choiceLabels[value];
    const text = String(value);
    return text.length > 90 ? `${text.slice(0, 90)}…` : text;
};

// Downscale large images in the browser so uploads stay small. PNG keeps
// transparency; GIFs are sent as-is.
async function prepareImage(file) {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error('Choose a PNG, JPEG, WebP or GIF image.');
    const original = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Could not read that file.'));
        reader.readAsDataURL(file);
    });
    if (file.type === 'image/gif') return original;
    const image = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('That file isn’t a readable image.'));
        img.src = original;
    });
    const scale = Math.min(1, MAX_LOGO_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    if (scale === 1 && original.length < 3_000_000) return original;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
}

async function findLogoUrl(tag) {
    if (!tag) return null;
    try {
        const response = await fetch('/.netlify/functions/cloudinary', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expression: `tags:"${tag.replace(/"/g, '')}"` }),
        });
        const data = response.ok ? await response.json() : null;
        return data?.resources?.[0]?.secure_url || null;
    } catch {
        return null;
    }
}

export function mountStoreSettings(container, { storeId, onNameChange } = {}) {
    if (!container || !storeId) return;
    const state = { baseline: {}, groupings: new Map(), groupingList: [], usedStatuses: [], usedCategories: [], usedTags: [], canEdit: false, inputs: new Map(), saving: false };

    const status = el('p', { class: 'status-msg', role: 'status', 'aria-live': 'polite' });
    const setStatus = (text, tone = '') => { status.textContent = text; status.className = `status-msg${tone ? ` ${tone}` : ''}`; };
    container.replaceChildren(el('p', { class: 'status-msg', text: 'Loading store details…' }));

    const readInput = key => {
        const entry = FIELD_BY_KEY.get(key);
        const control = state.inputs.get(key);
        if (!control) return baselineValue(entry);
        if (entry.type === 'checkbox') return control.checked;
        // Read-only copies still let styles be tried; nothing tried there counts as an edit.
        if (entry.type === 'storeStyle') return state.canEdit ? control._getStyle() : baselineValue(entry);
        if (entry.type === 'statusList') return statusConfigFromList(control._statuses || []);
        if (entry.type === 'taxonomyNames') return [...(control._names || [])];
        if (entry.type === 'multiselect' || entry.type === 'groupings') {
            return [...control.querySelectorAll('input[type=checkbox]')].filter(box => box.checked).map(box => box.value);
        }
        return control.value.trim();
    };
    const writeInput = (key, value) => {
        const entry = FIELD_BY_KEY.get(key);
        const control = state.inputs.get(key);
        if (!control) return;
        if (entry.type === 'checkbox') control.checked = !!value;
        else if (entry.type === 'storeStyle') control._setStyle(value);
        else if (entry.type === 'taxonomyNames') {
            control._names = Array.isArray(value) ? [...value] : [];
            control._render();
        } else if (entry.type === 'statusList') {
            control._statuses = buildStoreStatuses({ configured: Array.isArray(value) ? value : [], used: state.usedStatuses });
            control._render();
        } else if (entry.type === 'multiselect' || entry.type === 'groupings') {
            const set = new Set(Array.isArray(value) ? value : []);
            for (const box of control.querySelectorAll('input[type=checkbox]')) box.checked = set.has(box.value);
        } else {
            if (entry.type === 'select' && value && ![...control.options].some(o => o.value === value)) control.append(el('option', { value, text: value }));
            control.value = value ?? '';
        }
    };
    const emptyValue = entry => (entry.type === 'checkbox' ? false : ['multiselect', 'groupings', 'statusList', 'taxonomyNames', 'categoryNesting'].includes(entry.type) ? [] : '');
    const baselineValue = entry => state.baseline[entry.key] ?? emptyValue(entry);
    const pendingChanges = () => Object.fromEntries(STORE_FIELDS
        .map(entry => [entry.key, readInput(entry.key), baselineValue(entry)])
        .filter(([, value, base]) => !sameValue(value, base))
        .map(([key, value]) => [key, value]));

    const saveBar = el('div', { class: 'settings-savebar' });
    const saveButton = el('button', { type: 'button', class: 'btn-primary', text: 'Save changes', disabled: true });
    const discardButton = el('button', { type: 'button', class: 'btn-secondary', text: 'Discard', disabled: true });
    const changeCount = el('span', { class: 'settings-count' });
    saveBar.append(changeCount, discardButton, saveButton);

    const refreshDirty = () => {
        const changes = pendingChanges();
        const count = Object.keys(changes).length;
        for (const [key, control] of state.inputs) control.closest('.settings-field')?.classList.toggle('is-dirty', Object.hasOwn(changes, key));
        changeCount.textContent = count ? `${count} unsaved change${count === 1 ? '' : 's'}` : 'All changes saved';
        saveButton.disabled = !count || state.saving || !state.canEdit;
        discardButton.disabled = !count || state.saving;
        saveBar.classList.toggle('has-changes', count > 0);
    };

    const fieldErrors = new Map();
    const showErrors = (errors = {}) => {
        for (const node of fieldErrors.values()) node.textContent = '';
        for (const [key, message] of Object.entries(errors)) if (fieldErrors.has(key)) fieldErrors.get(key).textContent = message;
        const first = Object.keys(errors).find(key => state.inputs.has(key));
        if (first) state.inputs.get(first).closest('details')?.setAttribute('open', '');
    };

    function buildControl(entry) {
        const id = `store-setting-${entry.key.replace(/[^A-Za-z0-9]+/g, '-')}`;
        let control;
        if (entry.type === 'textarea') control = el('textarea', { id, rows: entry.max > 3000 ? 6 : 3, maxlength: entry.max });
        else if (entry.type === 'checkbox') control = el('input', { id, type: 'checkbox' });
        else if (entry.type === 'storeStyle') control = buildStyleControl({ id, storeId });
        else if (entry.type === 'statusList') control = buildStatusList(id, entry);
        else if (entry.type === 'taxonomyNames') control = buildTaxonomyPicker(id, entry);
        else if (entry.type === 'select') {
            control = el('select', { id }, entry.choices.map(choice => el('option', { value: choice, text: entry.choiceLabels?.[choice] || choice })));
        } else if (entry.type === 'multiselect' || entry.type === 'groupings') {
            const choices = entry.type === 'multiselect'
                ? entry.choices.map(choice => ({ id: choice, name: choice }))
                : state.groupingList;
            control = el('div', { id, class: 'settings-checks', role: 'group', 'aria-label': entry.label },
                choices.length ? choices.map(choice => el('label', { class: 'settings-check' },
                    el('input', { type: 'checkbox', value: choice.id }), el('span', { text: choice.name })))
                    : el('span', { class: 'status-msg', text: 'This store has no category items yet. Add “Grouping” items to the store to choose from.' }));
        } else {
            control = el('input', { id, type: entry.type === 'url' ? 'url' : entry.type === 'email' ? 'email' : 'text', maxlength: entry.max, required: entry.required });
            if (entry.suggestions) {
                const listId = `${id}-list`;
                control.setAttribute('list', listId);
                control._datalist = el('datalist', { id: listId }, entry.suggestions.map(value => el('option', { value })));
            }
        }
        control.disabled = !state.canEdit;
        if (entry.type !== 'storeStyle') for (const box of control.querySelectorAll?.('input') || []) box.disabled = !state.canEdit;
        control.addEventListener(entry.type === 'checkbox' || control.tagName === 'DIV' || control.tagName === 'SELECT' ? 'change' : 'input', refreshDirty);
        state.inputs.set(entry.key, control);
        const error = el('p', { class: 'settings-error', role: 'alert' });
        fieldErrors.set(entry.key, error);
        const help = entry.help ? el('p', { class: 'settings-help', text: entry.help }) : null;
        if (entry.type === 'checkbox') {
            return el('div', { class: 'settings-field settings-field--checkbox' }, el('label', { for: id }, control, el('span', { text: entry.label })), help, error);
        }
        const wide = ['textarea', 'multiselect', 'groupings', 'statusList', 'taxonomyNames', 'storeStyle'].includes(entry.type);
        return el('div', { class: `settings-field${wide ? ' settings-field--wide' : ''}` },
            entry.type === 'storeStyle' ? null : ['multiselect', 'groupings', 'statusList', 'taxonomyNames'].includes(entry.type) ? el('span', { class: 'settings-label', text: entry.label }) : el('label', { class: 'settings-label', for: id, text: entry.label }),
            control, control._datalist, help, error);
    }

    // Pillars / Categories: the chosen names as removable chips, an input that
    // suggests every category and tag the store uses (typing a new name adds it as
    // a new category), and the full list to pick from.
    const taxonomyPickers = [];
    function taxonomySuggestions() {
        const categories = new Map();
        const add = (map, name) => { const clean = cleanTaxonomyName(name); if (clean && !map.has(clean.toLowerCase())) map.set(clean.toLowerCase(), clean); };
        for (const name of state.usedCategories) add(categories, name);
        for (const grouping of state.groupingList) add(categories, grouping.name);
        const tags = new Map();
        for (const name of state.usedTags) if (!categories.has(String(name).toLowerCase())) add(tags, name);
        // A new name chosen for either list is a store category in its own right
        // (a tag picked as a pillar stays a tag).
        for (const picker of taxonomyPickers) for (const name of picker._names || []) if (!tags.has(name.toLowerCase())) add(categories, name);
        const sorted = map => [...map.values()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
        return { categories: sorted(categories), tags: sorted(tags) };
    }
    function buildTaxonomyPicker(id, entry) {
        const control = el('div', { id, class: 'settings-taxonomy', role: 'group', 'aria-label': entry.label });
        control._names = [];
        taxonomyPickers.push(control);
        const chips = el('div', { class: 'settings-taxonomy-chips' });
        const listId = `${id}-suggestions`;
        const datalist = el('datalist', { id: listId });
        const input = el('input', { type: 'text', list: listId, maxlength: MAX_TAXONOMY_NAME * 4, placeholder: 'Type a category or tag, or a new name', 'aria-label': `Add to ${entry.label.toLowerCase()}` });
        const addButton = el('button', { type: 'button', class: 'btn-secondary', text: 'Add' });
        const error = el('p', { class: 'settings-error', role: 'alert' });
        const browse = el('details', { class: 'settings-taxonomy-browse' }, el('summary', { text: 'Browse the store’s categories and tags' }));
        const browseBody = el('div');
        browse.append(browseBody);
        const changed = () => {
            for (const picker of taxonomyPickers) picker._render();
            control.dispatchEvent(new Event('change'));
        };
        const has = name => control._names.some(n => n.toLowerCase() === name.toLowerCase());
        const addNames = text => {
            error.textContent = '';
            // Commas separate names, as in the item category fields.
            const parts = String(text).split(',').map(part => part.trim()).filter(Boolean);
            const bad = parts.find(part => !cleanTaxonomyName(part));
            if (bad) { error.textContent = `Names can be up to ${MAX_TAXONOMY_NAME} characters.`; return; }
            const { categories, tags } = taxonomySuggestions();
            const known = new Map([...categories, ...tags].map(name => [name.toLowerCase(), name]));
            let added = 0;
            for (const part of parts) {
                const name = known.get(part.toLowerCase()) || cleanTaxonomyName(part);
                if (!has(name)) { control._names.push(name); added++; }
            }
            if (added) { input.value = ''; changed(); }
            else if (parts.length) error.textContent = 'Already in the list.';
        };
        addButton.addEventListener('click', () => addNames(input.value));
        input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addNames(input.value); } });
        // Picking a suggestion from the browser's list adds it straight away.
        input.addEventListener('change', () => {
            const value = input.value.trim();
            if (value && [...datalist.options].some(o => o.value.toLowerCase() === value.toLowerCase())) addNames(value);
        });
        control._render = () => {
            chips.replaceChildren(...(control._names.length ? control._names.map((name, index) => {
                const remove = el('button', { type: 'button', class: 'settings-chip-remove', text: '×', 'aria-label': `Remove ${name}`, disabled: !state.canEdit });
                remove.addEventListener('click', () => { control._names.splice(index, 1); changed(); });
                return el('span', { class: 'settings-chip' }, el('span', { text: name }), remove);
            }) : [el('span', { class: 'status-msg', text: 'None chosen yet.' })]));
            const { categories, tags } = taxonomySuggestions();
            datalist.replaceChildren(...categories.map(value => el('option', { value, label: 'Category' })), ...tags.map(value => el('option', { value, label: 'Tag' })));
            const group = (title, names) => names.length ? el('div', { class: 'settings-taxonomy-group' },
                el('span', { class: 'settings-help', text: title }),
                el('div', { class: 'settings-checks' }, names.map(name => {
                    const box = el('input', { type: 'checkbox', checked: has(name), disabled: !state.canEdit });
                    box.addEventListener('change', () => {
                        if (box.checked) { if (!has(name)) control._names.push(name); }
                        else control._names = control._names.filter(n => n.toLowerCase() !== name.toLowerCase());
                        changed();
                    });
                    return el('label', { class: 'settings-check' }, box, el('span', { text: name }));
                }))) : null;
            browseBody.replaceChildren(...[group('Categories', categories), group('Tags', tags)].filter(Boolean));
            if (!categories.length && !tags.length) browseBody.replaceChildren(el('p', { class: 'status-msg', text: 'This store’s items have no categories or tags yet. Type a name above to add one.' }));
        };
        if (!state.canEdit) { input.disabled = true; addButton.disabled = true; }
        control.append(chips, el('div', { class: 'settings-taxonomy-add' }, input, addButton), datalist, error, browse);
        return control;
    }

    // Availability statuses: one row per status (standard, in use by the store's
    // items, or added), with "counts as available" and "show in the Status
    // filter" switches, plus a row to add a new status.
    function buildStatusList(id, entry) {
        const control = el('div', { id, class: 'settings-status-list', role: 'group', 'aria-label': entry.label });
        control._statuses = [];
        const changed = () => { control._render(); control.dispatchEvent(new Event('change')); };
        const addInput = el('input', { type: 'text', maxlength: 40, placeholder: 'New status, e.g. Returning Soon', 'aria-label': 'New status name' });
        const addAvailable = el('input', { type: 'checkbox' });
        const addButton = el('button', { type: 'button', class: 'btn-secondary', text: 'Add status' });
        const addError = el('p', { class: 'settings-error', role: 'alert' });
        const add = () => {
            const name = cleanStatusName(addInput.value);
            addError.textContent = '';
            if (!name) { addError.textContent = 'Use a name of up to 40 characters (not “Public Idea” or “Show All”).'; return; }
            if (control._statuses.some(s => s.name.toLowerCase() === name.toLowerCase())) { addError.textContent = `“${name}” is already in the list.`; return; }
            control._statuses.push({ name, available: addAvailable.checked, hidden: false, configurable: true, canHide: true, inUse: false, listed: false, added: true });
            addInput.value = '';
            addAvailable.checked = false;
            changed();
        };
        addButton.addEventListener('click', add);
        addInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
        const rows = el('div', { class: 'settings-status-rows' });
        control._render = () => {
            rows.replaceChildren(
                el('div', { class: 'settings-status-row settings-status-head' },
                    el('span', { text: 'Status' }), el('span', { text: 'Counts as available' }), el('span', { text: 'In Status filter' }), el('span')),
                ...control._statuses.map((status, index) => {
                    const available = el('input', { type: 'checkbox', checked: status.available, disabled: !state.canEdit || !status.configurable,
                        'aria-label': `${status.name} counts as available`, title: status.configurable ? '' : 'Fixed for standard statuses' });
                    available.addEventListener('change', () => { status.available = available.checked; changed(); });
                    const shown = el('input', { type: 'checkbox', checked: !status.hidden, disabled: !state.canEdit || !status.canHide,
                        'aria-label': `Show ${status.name} in the Status filter`, title: status.canHide ? '' : 'Available is always shown' });
                    shown.addEventListener('change', () => { status.hidden = !shown.checked; changed(); });
                    const removable = !status.standard && !status.inUse;
                    const remove = removable && state.canEdit
                        ? el('button', { type: 'button', class: 'settings-status-remove', text: 'Remove', 'aria-label': `Remove ${status.name}` })
                        : null;
                    remove?.addEventListener('click', () => { control._statuses.splice(index, 1); changed(); });
                    const tag = status.standard ? 'standard' : status.inUse ? 'in use' : 'added';
                    return el('div', { class: 'settings-status-row' },
                        el('span', { class: 'settings-status-name' }, el('strong', { text: status.name }), el('small', { text: ` ${tag}` })),
                        el('label', {}, available), el('label', {}, shown), remove || el('span'));
                }));
        };
        const addRow = el('div', { class: 'settings-status-add' }, addInput,
            el('label', { class: 'settings-check' }, addAvailable, el('span', { text: 'Counts as available' })), addButton);
        if (!state.canEdit) { addInput.disabled = true; addAvailable.disabled = true; addButton.disabled = true; }
        control.append(rows, addRow, addError);
        return control;
    }

    function buildLogoTools() {
        const preview = el('div', { class: 'logo-preview' }, el('span', { class: 'status-msg', text: 'No logo yet' }));
        const fileInput = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true });
        const uploadButton = el('button', { type: 'button', class: 'btn-primary', text: 'Upload new logo', disabled: !state.canEdit });
        const logoStatus = el('p', { class: 'status-msg', role: 'status', 'aria-live': 'polite' });
        const showPreview = async tag => {
            const url = await findLogoUrl(tag);
            preview.replaceChildren(url ? el('img', { src: url, alt: 'Current store logo' }) : el('span', { class: 'status-msg', text: tag ? 'Logo image not found for this tag' : 'No logo yet' }));
        };
        uploadButton.addEventListener('click', () => {
            if (Object.hasOwn(pendingChanges(), 'LogoTag')) { logoStatus.textContent = 'Save or discard your logo tag edit first.'; return; }
            fileInput.click();
        });
        fileInput.addEventListener('change', async () => {
            const file = fileInput.files?.[0];
            fileInput.value = '';
            if (!file) return;
            uploadButton.disabled = true;
            logoStatus.className = 'status-msg';
            logoStatus.textContent = 'Uploading…';
            try {
                const imageData = await prepareImage(file);
                const result = await request('POST', { action: 'upload-logo', storeId, imageData });
                applySaved(result, ['LogoTag']);
                preview.replaceChildren(el('img', { src: result.logoUrl, alt: 'New store logo' }));
                logoStatus.className = 'status-msg success';
                logoStatus.textContent = 'Logo updated. It can take a minute to appear in the app.';
            } catch (error) {
                logoStatus.className = 'status-msg error';
                logoStatus.textContent = error.message;
            } finally {
                uploadButton.disabled = !state.canEdit;
            }
        });
        showPreview(state.baseline.LogoTag);
        return el('div', { class: 'logo-tools' }, preview, el('div', {}, uploadButton, fileInput,
            el('p', { class: 'settings-help', text: 'PNG with a transparent background works best. Uploading saves right away.' }), logoStatus));
    }

    const historyList = el('ol', { class: 'settings-history' });
    function renderHistory(history) {
        if (history === null || history === undefined) {
            historyList.replaceChildren(el('li', { class: 'status-msg', text: state.canEdit ? 'History is unavailable right now.' : 'Change history is kept on the live site.' }));
            return;
        }
        if (!history.length) { historyList.replaceChildren(el('li', { class: 'status-msg', text: 'No changes from the dashboard yet.' })); return; }
        historyList.replaceChildren(...history.map(change => {
            const entry = FIELD_BY_KEY.get(change.key);
            const restore = entry && entry.key !== 'LogoTag' && state.inputs.has(entry.key) && state.canEdit
                ? el('button', { type: 'button', class: 'btn-link', text: 'Use previous value' })
                : null;
            restore?.addEventListener('click', () => {
                writeInput(change.key, change.previous);
                refreshDirty();
                const control = state.inputs.get(change.key);
                control?.closest('details')?.setAttribute('open', '');
                control?.focus?.();
                setStatus(`Previous “${change.label}” value restored in the form. Save to apply it.`);
            });
            const when = new Date(change.at);
            return el('li', {},
                el('div', { class: 'history-head' },
                    el('strong', { text: change.label }),
                    el('span', { class: 'status-msg', text: ` · ${change.by} · ${Number.isNaN(when.getTime()) ? '' : when.toLocaleString()}` })),
                el('div', { class: 'history-diff' },
                    el('span', { class: 'history-old', text: describe(entry, change.previous, state.groupings) }),
                    el('span', { 'aria-hidden': 'true', text: ' → ' }),
                    el('span', { class: 'history-new', text: describe(entry, change.value, state.groupings) })),
                restore);
        }));
    }

    function applySaved(result, keys = null) {
        // Keep unsaved edits to other fields; reset saved ones to the server value.
        const unsaved = pendingChanges();
        state.baseline = result.values;
        for (const entry of STORE_FIELDS) {
            if (!keys || keys.includes(entry.key) || !Object.hasOwn(unsaved, entry.key)) writeInput(entry.key, result.values[entry.key]);
        }
        if (result.history !== undefined && result.history !== null) renderHistory(result.history);
        if (result.name) onNameChange?.(result.name);
        refreshDirty();
    }

    saveButton.addEventListener('click', async () => {
        const changes = pendingChanges();
        if (!Object.keys(changes).length) return;
        if (Object.hasOwn(changes, 'Name') && !confirm('Renaming the store changes the address of its public /shops/ page, so old links to that page stop working. Continue?')) return;
        state.saving = true;
        refreshDirty();
        showErrors();
        setStatus('Saving…');
        try {
            const baseline = Object.fromEntries(Object.keys(changes).map(key => [key, baselineValue(FIELD_BY_KEY.get(key))]));
            const result = await request('PATCH', { storeId, changes, baseline });
            applySaved(result, Object.keys(changes));
            const notes = [];
            if (result.skipped?.length) notes.push(`Not saved: ${result.skipped.map(s => s.label).join(', ')} — add the “${[...new Set(result.skipped.map(s => s.column))].join('”, “')}” column to the Stores table in Airtable to use ${result.skipped.length === 1 ? 'it' : 'them'}.`);
            if (result.historySaved === false) notes.push('Saved, but the change history could not be recorded.');
            if (changes.iCal && result.values?.iCal) {
                const problem = await calendarLinkProblem(result.values.iCal);
                if (problem) notes.push(`Saved, but the store calendar isn’t working: ${problem}`);
            }
            setStatus(notes.length ? notes.join(' ') : 'Saved. Changes show in the app on the next page load.', notes.length ? 'error' : 'success');
        } catch (error) {
            if (error.status === 400 && error.data?.errors) showErrors(error.data.errors);
            if (error.status === 409 && error.data?.values) {
                // Show the latest values for the conflicting fields; keep the rest.
                const conflictKeys = (error.data.conflicts || []).map(c => c.key);
                const unsaved = pendingChanges();
                state.baseline = error.data.values;
                for (const entry of STORE_FIELDS) if (conflictKeys.includes(entry.key) || !Object.hasOwn(unsaved, entry.key)) writeInput(entry.key, error.data.values[entry.key]);
                setStatus(`${error.message} (${(error.data.conflicts || []).map(c => c.label).join(', ')})`, 'error');
            } else {
                setStatus(error.message, 'error');
            }
        } finally {
            state.saving = false;
            refreshDirty();
        }
    });
    discardButton.addEventListener('click', () => {
        for (const entry of STORE_FIELDS) writeInput(entry.key, state.baseline[entry.key]);
        showErrors();
        setStatus('');
        refreshDirty();
    });
    window.addEventListener('beforeunload', event => {
        if (Object.keys(pendingChanges()).length) { event.preventDefault(); event.returnValue = ''; }
    });

    (async () => {
        let data;
        try {
            data = await request('GET', { storeId });
        } catch (error) {
            const message = error.status === 401
                ? 'Sign in on the main app with a publisher account for this store, then reload this page to edit store details.'
                : error.status === 403 ? 'Only this store’s publishers can edit its details.' : error.message;
            container.replaceChildren(el('p', { class: 'status-msg', text: message }));
            return;
        }
        state.baseline = data.values;
        state.canEdit = data.canEdit === true;
        state.groupingList = data.groupings || [];
        state.usedStatuses = Array.isArray(data.usedStatuses) ? data.usedStatuses : [];
        state.usedCategories = Array.isArray(data.usedCategories) ? data.usedCategories : [];
        state.usedTags = Array.isArray(data.usedTags) ? data.usedTags : [];
        state.groupings = new Map(state.groupingList.map(g => [g.id, g.name]));

        const sections = SECTIONS.map((section, index) => {
            const entries = STORE_FIELDS.filter(entry => entry.section === section.id);
            const fields = el('div', { class: 'settings-grid' }, entries.map(buildControl));
            return el('details', { class: 'settings-section', open: index === 0 },
                el('summary', {}, el('span', { text: section.title }), el('small', { text: section.note })),
                fields);
        });
        container.replaceChildren(...[
            state.canEdit ? null : el('p', { class: 'settings-notice', text: 'Store details can only be changed on the live site. This copy of the site shows them read-only.' }),
            ...sections,
            saveBar,
            status,
            el('details', { class: 'settings-section' },
                el('summary', {}, el('span', { text: 'Recent changes' }), el('small', { text: 'Edits made from this dashboard, newest first.' })),
                historyList),
        ].filter(Boolean));
        for (const entry of STORE_FIELDS) writeInput(entry.key, state.baseline[entry.key]);
        // Logo upload lives at the top of the Logo section.
        const branding = sections[SECTIONS.findIndex(s => s.id === 'branding')];
        branding.querySelector('.settings-grid').before(buildLogoTools());
        renderHistory(data.history);
        refreshDirty();
    })();
}

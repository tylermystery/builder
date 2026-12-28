// "Organize items" on the store dashboard: add or remove a category or tag on many
// items at once (/api/organize-items), and nest categories inside each other (saved
// with the store's other settings through /api/store-settings).
import { cleanLabel, cleanTaxonomyName, MAX_TAXONOMY_NAME } from '../utils/storeSettingsFields.mjs';
import { buildCategoryTree, buildNesting, categoryAncestors, categoryBranchKeys, taxonomyKey } from '../utils/storeTaxonomy.mjs';

const BATCH = 40;
const NESTING_KEY = 'catalog.nesting';
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const byName = (a, b) => a.toLowerCase().localeCompare(b.toLowerCase());

function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key in node && typeof value !== 'string') node[key] = value;
        else node.setAttribute(key, value === true ? '' : value);
    }
    node.append(...children.flat().filter(Boolean));
    return node;
}

async function request(url, method = 'GET', payload) {
    const token = localStorage.getItem('jwt');
    let response;
    try {
        response = await fetch(url, {
            method,
            headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(payload ? { 'Content-Type': 'application/json' } : {}) },
            body: payload && JSON.stringify(payload),
        });
    } catch {
        throw new Error('Could not connect. Check your connection and try again.');
    }
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw Object.assign(new Error(data?.errors?.[NESTING_KEY] || data?.error || `Request failed (HTTP ${response.status}).`), { data });
    return data;
}

export async function mountStoreOrganizer(container, { storeId } = {}) {
    if (!container || !storeId) return;
    const load = () => request(`/api/organize-items?${new URLSearchParams({ storeId })}`);
    container.replaceChildren(el('p', { class: 'status-msg', text: 'Loading items…' }));
    let data;
    try {
        data = await load();
    } catch (error) {
        const retry = el('button', { type: 'button', class: 'btn-secondary', text: 'Try again' });
        retry.addEventListener('click', () => mountStoreOrganizer(container, { storeId }));
        container.replaceChildren(el('p', { class: 'status-msg error', text: error.message }), retry);
        return;
    }

    const { canEdit } = data;
    let { items, groupings, nesting: saved } = data;
    const selected = new Set();
    let busy = false;
    let lastChange = [];

    // --- What the store has -----------------------------------------------------------
    const nestingNow = () => buildNesting(groupings, saved);
    function labels(kind) {
        const known = new Map();
        const add = name => { if (name?.trim() && !known.has(taxonomyKey(name))) known.set(taxonomyKey(name), name.trim()); };
        if (kind === 'categories') groupings.forEach(grouping => add(grouping.name));
        items.forEach(item => item[kind].forEach(add));
        if (kind === 'categories') for (const { name, parents } of nestingNow().values()) [name, ...parents].forEach(add);
        return [...known.values()].sort(byName);
    }
    const tree = () => buildCategoryTree(labels('categories'), nestingNow());
    const indented = ({ name, depth }) => `${'\u00a0\u00a0\u00a0'.repeat(depth)}${name}`;

    // --- Choosing items -----------------------------------------------------------------
    const search = el('input', { type: 'search', placeholder: 'Search items', 'aria-label': 'Search items' });
    const filter = el('select', { 'aria-label': 'Show items in' });
    const selectAll = el('input', { type: 'checkbox', disabled: !canEdit });
    const counts = el('span', { class: 'organizer-count', 'aria-live': 'polite' });
    const list = el('ul', { class: 'organizer-list', 'aria-label': 'Store items' });

    function renderFilter() {
        const value = filter.value;
        const option = (kind, name, text) => el('option', { value: `${kind}:${taxonomyKey(name)}`, text });
        filter.replaceChildren(
            el('option', { value: '', text: 'All items' }),
            el('option', { value: 'none', text: 'Items without a category' }),
            el('optgroup', { label: 'Categories' }, tree().map(node => option('categories', node.name, indented(node)))),
            el('optgroup', { label: 'Tags' }, labels('tags').map(name => option('tags', name, name))));
        filter.value = value;
        if (filter.selectedIndex < 0) filter.value = '';
    }

    function shownItems() {
        const words = search.value.trim().toLowerCase();
        const value = filter.value;
        const kind = value.slice(0, value.indexOf(':'));
        const name = value.slice(value.indexOf(':') + 1);
        // A category lists what shoppers find in it, nested categories included.
        const keys = kind === 'categories' ? categoryBranchKeys(name, nestingNow()) : new Set([name]);
        return items.filter(item => (!words || item.name.toLowerCase().includes(words)) &&
            (!value || (value === 'none' ? !item.categories.length : item[kind].some(label => keys.has(taxonomyKey(label))))));
    }

    function renderCounts(shown = shownItems()) {
        const chosen = shown.filter(item => selected.has(item.key)).length;
        const hidden = selected.size - chosen;
        counts.textContent = `${plural(shown.length, 'item')} shown, ${selected.size} selected${hidden ? ` (${hidden} not shown)` : ''}`;
        selectAll.checked = shown.length > 0 && chosen === shown.length;
        selectAll.indeterminate = chosen > 0 && chosen < shown.length;
        for (const button of [addButton, removeButton]) button.disabled = !canEdit || busy || !selected.size;
        clearButton.hidden = !selected.size;
    }

    function renderItems() {
        const shown = shownItems();
        list.replaceChildren(...(shown.length ? shown.map(item => {
            const box = el('input', { type: 'checkbox', checked: selected.has(item.key), disabled: !canEdit });
            box.addEventListener('change', () => {
                if (box.checked) selected.add(item.key); else selected.delete(item.key);
                renderCounts();
            });
            const chips = [
                ...item.categories.map(name => el('span', { class: 'settings-chip', text: name })),
                ...item.tags.map(name => el('span', { class: 'settings-chip organizer-tag', text: name })),
            ];
            return el('li', {}, el('label', { class: 'organizer-item' }, box,
                el('span', { class: 'organizer-name' }, el('span', { text: item.name }),
                    el('small', { text: [item.type, item.status].filter(Boolean).join(' · ') })),
                el('span', { class: 'organizer-chips' }, chips.length ? chips : el('small', { text: 'No categories or tags' }))));
        }) : [el('li', { class: 'status-msg organizer-empty', text: items.length ? 'No items match.' : 'This store has no items yet.' })]));
        renderCounts(shown);
    }

    search.addEventListener('input', renderItems);
    filter.addEventListener('change', renderItems);
    selectAll.addEventListener('change', () => {
        for (const item of shownItems()) if (selectAll.checked) selected.add(item.key); else selected.delete(item.key);
        renderItems();
    });

    // --- Changing them --------------------------------------------------------------------
    const kind = el('select', { 'aria-label': 'What to change', disabled: !canEdit },
        el('option', { value: 'categories', text: 'Category' }), el('option', { value: 'tags', text: 'Tag' }));
    const nameList = el('datalist', { id: 'organizer-names' });
    const name = el('input', { type: 'text', list: 'organizer-names', autocomplete: 'off', 'aria-label': 'Category or tag name', disabled: !canEdit });
    const addButton = el('button', { type: 'button', class: 'btn-primary', text: 'Add to selected' });
    const removeButton = el('button', { type: 'button', class: 'btn-secondary', text: 'Remove from selected' });
    const clearButton = el('button', { type: 'button', class: 'btn-link', text: 'Clear selection', hidden: true });
    const undoButton = el('button', { type: 'button', class: 'btn-link', text: 'Undo', hidden: true });
    const status = el('span', { role: 'status', 'aria-live': 'polite' });
    const statusRow = el('p', { class: 'status-msg' }, status, ' ', undoButton);
    const say = (text, tone = '') => { status.textContent = text; statusRow.className = `status-msg ${tone}`; };

    function renderNames() {
        nameList.replaceChildren(...labels(kind.value).map(value => el('option', { value })));
        name.placeholder = kind.value === 'tags' ? 'Choose a tag or type a new one' : 'Choose a category or type a new one';
    }
    kind.addEventListener('change', renderNames);
    clearButton.addEventListener('click', () => { selected.clear(); renderItems(); });

    function setBusy(value) {
        busy = value;
        undoButton.disabled = value;
        renderCounts();
        renderTree();
    }

    async function change(action) {
        const typed = cleanLabel(name.value);
        if (!typed) { say('Choose or type a name first.', 'error'); name.focus(); return; }
        const field = kind.value;
        const word = field === 'tags' ? 'tag' : 'category';
        const known = labels(field).find(label => taxonomyKey(label) === taxonomyKey(typed));
        const label = known || cleanTaxonomyName(typed);
        if (!label) { say(`Names can be up to ${MAX_TAXONOMY_NAME} characters.`, 'error'); return; }
        if (action === 'remove' && !known) { say(`This store has no ${word} called “${typed}”.`, 'error'); return; }
        const keys = [...selected];
        const totals = { changed: [], unchanged: 0, missing: 0 };
        let failure = null;
        undoButton.hidden = true;
        setBusy(true);
        try {
            for (let i = 0; i < keys.length; i += BATCH) {
                say(`Saving ${Math.min(i + BATCH, keys.length)} of ${keys.length}…`);
                const result = await request('/api/organize-items', 'POST', { storeId, items: keys.slice(i, i + BATCH), [action]: { [field]: [label] } });
                totals.changed.push(...result.changed);
                totals.unchanged += result.unchanged.length;
                totals.missing += result.missing.length;
            }
        } catch (error) {
            failure = error;
        }
        const after = new Map(totals.changed.map(item => [item.key, item]));
        items = items.map(item => (after.has(item.key) ? { ...item, categories: after.get(item.key).categories, tags: after.get(item.key).tags } : item));
        lastChange = totals.changed;
        undoButton.hidden = !lastChange.length;
        refresh();
        setBusy(false);
        const uncategorized = field === 'categories' && action === 'remove' ? totals.changed.filter(item => !item.categories.length).length : 0;
        const parts = [
            `${action === 'add' ? 'Added' : 'Removed'} “${label}” ${action === 'add' ? 'to' : 'from'} ${plural(totals.changed.length, 'item')}.`,
            totals.unchanged && `${plural(totals.unchanged, 'item')} ${action === 'add' ? 'already had it' : 'didn’t have it'}.`,
            uncategorized && `${plural(uncategorized, 'item')} now ${uncategorized === 1 ? 'has' : 'have'} no category.`,
            totals.missing && `${plural(totals.missing, 'item')} could not be found in this store any more.`,
            failure && `Stopped before the rest were changed: ${failure.message}`,
        ];
        say(parts.filter(Boolean).join(' '), failure || totals.missing ? 'error' : 'success');
    }
    addButton.addEventListener('click', () => change('add'));
    removeButton.addEventListener('click', () => change('remove'));

    undoButton.addEventListener('click', async () => {
        const undo = lastChange.map(({ publicItemId, variationId, previousVariationId }) => ({ publicItemId, variationId, previousVariationId }));
        let restored = 0;
        setBusy(true);
        say('Undoing…');
        try {
            // Undone entries leave the list, so trying again continues where it stopped.
            for (let i = 0; i < undo.length; i += BATCH) {
                const batch = undo.slice(i, i + BATCH);
                restored += (await request('/api/organize-items', 'POST', { storeId, undo: batch })).restored;
                lastChange = lastChange.slice(batch.length);
            }
            ({ items, groupings, nesting: saved } = await load());
            const skipped = undo.length - restored;
            say(`Undone for ${plural(restored, 'item')}.${skipped ? ` ${plural(skipped, 'item')} had been changed again since, so ${skipped === 1 ? 'it was' : 'they were'} left alone.` : ''}`, 'success');
        } catch (error) {
            say(error.message, 'error');
        }
        undoButton.hidden = !lastChange.length;
        refresh();
        setBusy(false);
    });

    // --- Nesting categories -----------------------------------------------------------------
    const treeList = el('ul', { class: 'organizer-tree' });
    const newName = el('input', { type: 'text', maxlength: MAX_TAXONOMY_NAME, placeholder: 'New category', 'aria-label': 'New category name', disabled: !canEdit });
    const newParent = el('select', { 'aria-label': 'Put the new category inside', disabled: !canEdit });
    const newButton = el('button', { type: 'button', class: 'btn-secondary', text: 'Add category' });
    const treeStatus = el('p', { class: 'status-msg', role: 'status', 'aria-live': 'polite' });
    const sayTree = (text, tone = '') => { treeStatus.textContent = text; treeStatus.className = `status-msg ${tone}`; };
    const parentOptions = (nodes, without = new Set()) => [
        el('option', { value: '', text: 'Top level' }),
        ...nodes.filter(node => !without.has(taxonomyKey(node.name))).map(node => el('option', { value: node.name, text: indented(node) })),
    ];

    async function saveNesting(next, message) {
        setBusy(true);
        sayTree('Saving…');
        try {
            const baseline = [...saved].sort((a, b) => byName(a.name, b.name));
            const result = await request('/api/store-settings', 'PATCH', { storeId, changes: { [NESTING_KEY]: next }, baseline: { [NESTING_KEY]: baseline } });
            if (result.skipped?.length) throw new Error('This store has no “Store Details json” column in Airtable to save nesting in.');
            saved = result.values[NESTING_KEY];
            sayTree(message, 'success');
            return true;
        } catch (error) {
            // Someone else changed it: show theirs.
            if (error.data?.values?.[NESTING_KEY]) saved = error.data.values[NESTING_KEY];
            sayTree(error.message, 'error');
            return false;
        } finally {
            refresh();
            setBusy(false);
        }
    }
    const place = (category, parent) => [...saved.filter(entry => taxonomyKey(entry.name) !== taxonomyKey(category)), { name: category, parent }];

    function renderTree() {
        const nesting = nestingNow();
        const nodes = tree();
        // Only a category that exists purely in this list can be taken off it.
        const used = new Set([...groupings.map(grouping => grouping.name), ...items.flatMap(item => item.categories)].map(taxonomyKey));
        treeList.replaceChildren(...nodes.map(node => {
            const key = taxonomyKey(node.name);
            const branch = categoryBranchKeys(node.name, nesting);
            const own = items.filter(item => item.categories.some(label => taxonomyKey(label) === key)).length;
            const total = items.filter(item => item.categories.some(label => branch.has(taxonomyKey(label)))).length;
            const parents = nesting.get(key)?.parents || [];
            const select = el('select', { 'aria-label': `Put ${node.name} inside`, disabled: !canEdit || busy }, parentOptions(nodes, branch));
            select.value = categoryAncestors(node.name, nesting).at(-1) || '';
            select.addEventListener('change', () => saveNesting(place(node.name, select.value),
                select.value ? `“${node.name}” is now inside “${select.value}”.` : `“${node.name}” is now at the top level.`));
            const drop = canEdit && !used.has(key) && branch.size === 1
                ? el('button', { type: 'button', class: 'btn-link', text: 'Remove', 'aria-label': `Remove ${node.name}`, disabled: busy }) : null;
            drop?.addEventListener('click', () => saveNesting(saved.filter(entry => taxonomyKey(entry.name) !== key), `Removed “${node.name}”.`));
            return el('li', { style: `--depth: ${Math.min(node.depth, 6)}` },
                el('span', { class: 'organizer-name' }, el('span', { text: node.name }),
                    el('small', { text: [plural(own, 'item'), total > own && `${total} with nested`, parents.length > 1 && `also in ${parents.slice(1).join(', ')}`].filter(Boolean).join(' · ') })),
                drop, select);
        }));
        if (!nodes.length) treeList.replaceChildren(el('li', { class: 'status-msg', text: 'No categories yet. Add one below.' }));
        const parent = newParent.value;
        newParent.replaceChildren(...parentOptions(nodes));
        newParent.value = parent;
        if (newParent.selectedIndex < 0) newParent.value = '';
        newButton.disabled = !canEdit || busy;
    }

    async function addCategory() {
        const category = cleanTaxonomyName(newName.value);
        if (!category) { sayTree(`Type a name of up to ${MAX_TAXONOMY_NAME} characters.`, 'error'); return; }
        if (labels('categories').some(label => taxonomyKey(label) === taxonomyKey(category))) { sayTree(`“${category}” is already in the list.`, 'error'); return; }
        const parent = newParent.value;
        if (await saveNesting(place(category, parent), `Added “${category}”${parent ? ` inside “${parent}”` : ''}. Shoppers see it once it has items.`)) newName.value = '';
    }
    newButton.addEventListener('click', addCategory);
    newName.addEventListener('keydown', event => { if (event.key === 'Enter' && !newButton.disabled) addCategory(); });

    function refresh() {
        renderFilter();
        renderNames();
        renderItems();
        renderTree();
    }

    container.replaceChildren(...[
        canEdit ? null : el('p', { class: 'settings-notice', text: 'Items can only be organized on the live site. This copy of the site shows them read-only.' }),
        el('div', { class: 'organizer-row' }, search, filter),
        el('div', { class: 'organizer-row organizer-select' }, el('label', { class: 'settings-check' }, selectAll, el('span', { text: 'Select all shown' })), counts, clearButton),
        list,
        el('div', { class: 'organizer-row organizer-actions' }, kind, name, nameList, addButton, removeButton),
        statusRow,
        el('details', { class: 'settings-section' },
            el('summary', {}, el('span', { text: 'Nested categories' }), el('small', { text: 'Opening a category shows shoppers everything nested in it.' })),
            el('div', { class: 'organizer-nesting' }, treeList, el('div', { class: 'organizer-row' }, newName, newParent, newButton), treeStatus)),
    ].filter(Boolean));
    refresh();
}

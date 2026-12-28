function splitLabels(value) {
    const labels = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
    return labels.filter(label => typeof label === 'string').map(label => label.trim()).filter(Boolean);
}

export function taxonomyKey(label) {
    return label.trim().toLowerCase().replace(/\s+/g, ' ');
}

function uniqueLabels(labels) {
    const byKey = new Map();
    for (const label of labels) {
        const key = taxonomyKey(label);
        if (!byKey.has(key)) byKey.set(key, label);
    }
    return [...byKey.values()];
}

// The store's Pillars / Categories names saved in its settings (Store Details
// json → catalog.pillars / catalog.categories). Each is null when the store has
// not saved that list yet, in which case the older linked column still applies.
export function getStoreTaxonomySettings(store) {
    let details = store?.fields?.['Store Details json'];
    if (typeof details === 'string') {
        try { details = JSON.parse(details); } catch { details = null; }
    }
    const read = key => {
        const list = details && typeof details === 'object' ? details.catalog?.[key] : undefined;
        return Array.isArray(list) ? uniqueLabels(list.filter(name => typeof name === 'string' && name.trim()).map(name => name.trim())) : null;
    };
    return { pillars: read('pillars'), categories: read('categories') };
}

/** The nesting a store's publishers saved: [{ name, parent }], parent '' = top level. */
export function getSavedNesting(store) {
    let details = store?.fields?.['Store Details json'];
    if (typeof details === 'string') {
        try { details = JSON.parse(details); } catch { details = null; }
    }
    const list = details && typeof details === 'object' ? details.catalog?.nesting : null;
    return (Array.isArray(list) ? list : []).filter(entry => typeof entry?.name === 'string' && entry.name.trim() && typeof entry.parent === 'string');
}

/**
 * Which categories sit inside which others, as Map(key -> { name, parents, saved }).
 * `groupings` are the store's category records ({ name, parents }), whose own
 * Categories column is how nesting was set before it could be saved in the store's
 * settings. A saved entry replaces what that one category's record says.
 */
export function buildNesting(groupings, saved = []) {
    const nesting = new Map();
    const add = (name, parents, isSaved) => {
        const key = taxonomyKey(name);
        const clean = uniqueLabels(parents.filter(parent => parent.trim() && taxonomyKey(parent) !== key));
        if (clean.length || isSaved) nesting.set(key, { name: name.trim(), parents: clean, saved: isSaved });
    };
    for (const { name, parents } of groupings) if (name) add(name, parents, false);
    for (const { name, parent } of saved) add(name, [parent], true);
    return nesting;
}

/** buildNesting() for a store, from the records loaded in the browser. */
export function getStoreNesting(store, records) {
    if (!store) return new Map();
    const groupings = [...new Set([...getLinkedStoreCategoryRecords(store, records), ...getStoreCatalogRecords(store.id, records)])]
        .filter(record => record.fields?.['Item Type'] === 'Grouping' && typeof record.fields.Name === 'string')
        .map(record => ({ name: record.fields.Name, parents: splitLabels(record.fields.Categories).filter(label => !/^rec[A-Za-z0-9]{14}$/.test(label)) }));
    return buildNesting(groupings, getSavedNesting(store));
}

/** Names of the categories directly inside `name`. */
export function childCategories(name, nesting) {
    const key = taxonomyKey(name);
    return [...nesting.values()].filter(entry => entry.parents.some(parent => taxonomyKey(parent) === key)).map(entry => entry.name);
}

/** Keys of a category and everything nested in it, at any depth. */
export function categoryBranchKeys(name, nesting) {
    const keys = new Set([taxonomyKey(name)]);
    // A Set visits entries added while it is being iterated, and never repeats one.
    for (const key of keys) for (const child of childCategories(key, nesting)) keys.add(taxonomyKey(child));
    return keys;
}

/** The categories a category sits inside, outermost first (following its first parent). */
export function categoryAncestors(name, nesting) {
    const path = [];
    const seen = new Set([taxonomyKey(name)]);
    let parent = nesting.get(taxonomyKey(name))?.parents[0];
    while (parent && !seen.has(taxonomyKey(parent))) {
        seen.add(taxonomyKey(parent));
        path.unshift(nesting.get(taxonomyKey(parent))?.name || parent);
        parent = nesting.get(taxonomyKey(parent))?.parents[0];
    }
    return path;
}

/**
 * `names` as a tree in display order: [{ name, depth }]. Each name brings the whole
 * branch it belongs to; without nesting the list is returned as it is.
 */
export function buildCategoryTree(names, nesting) {
    const labels = new Map(names.map(name => [taxonomyKey(name), name]));
    const order = new Map([...labels.keys()].map((key, index) => [key, index]));
    const rank = name => order.get(taxonomyKey(name)) ?? Infinity;
    const seen = new Set();
    const tree = [];
    const visit = (name, depth) => {
        const key = taxonomyKey(name);
        if (seen.has(key)) return;
        seen.add(key);
        tree.push({ name: labels.get(key) || name, depth });
        childCategories(name, nesting)
            .sort((a, b) => (rank(a) === rank(b) ? a.localeCompare(b) : rank(a) - rank(b)))
            .forEach(child => visit(child, depth + 1));
    };
    for (const name of names) visit(categoryAncestors(name, nesting)[0] || name, 0);
    return tree;
}

export function getLinkedStoreCategoryRecords(store, records) {
    return splitLabels(store?.fields?.Items)
        .filter(id => id.startsWith('rec'))
        .map(id => records.find(record => record.id === id))
        .filter(Boolean);
}

export function getStoreSearchPlaceholder(categoryRecords) {
    return storeSearchPlaceholderFor(uniqueLabels(categoryRecords.flatMap(record => splitLabels([record.fields?.Name]))));
}

export function storeSearchPlaceholderFor(names) {
    const first = names.slice(0, 2);
    return first.length ? `Search ${first.join(' or ')}` : 'Search this store';
}

/**
 * The category names the store shows shoppers: in the filter panel and the
 * search box's hint. Pillars come first, then the store's categories. Categories
 * saved in the store's settings take over from the category records linked to
 * the store; until they are saved, those linked records are used, as before.
 */
export function getStoreCategoryNames(store, records) {
    const settings = getStoreTaxonomySettings(store);
    const categories = settings.categories
        ?? getLinkedStoreCategoryRecords(store, records).flatMap(record => splitLabels([record.fields?.Name]));
    return uniqueLabels([...(settings.pillars || []), ...categories]);
}

/** The filter panel's categories, with nested ones after their parent. */
export function getStoreCategoryTree(store, records) {
    return buildCategoryTree(getStoreCategoryNames(store, records), getStoreNesting(store, records));
}

export function getStoreCatalogRecords(storeId, records) {
    return records.filter(record => !record.planSourceId && record.fields?.Stores?.includes(storeId));
}

export function isLocalManualItem(record) {
    return record.id?.startsWith('manual-');
}

export function getBrowsingCategories(record) {
    const manualCategories = isLocalManualItem(record) ? record._categorization?.baseCategories : undefined;
    return splitLabels(manualCategories ?? record.fields?.Categories);
}

export function getBrowsingSubcategories(record) {
    const manualTags = isLocalManualItem(record) ? record._categorization?.tags : undefined;
    return splitLabels(manualTags ?? record.fields?.Subcategories);
}

export function getStoreTaxonomy(store, records) {
    if (!store) return { categories: [], tags: [] };
    const linked = getLinkedStoreCategoryRecords(store, records);
    const catalog = getStoreCatalogRecords(store.id, records)
        .filter(record => !/^(?:manual|ai|solution)-/.test(record.id));

    const tags = uniqueLabels([...linked, ...catalog].flatMap(record => splitLabels(record.fields?.Subcategories)));
    // Names a publisher added to the store's Pillars or Categories are categories
    // items can be put in, unless the name is one of the store's tags.
    const tagKeys = new Set(tags.map(taxonomyKey));
    const settings = getStoreTaxonomySettings(store);
    const nested = getSavedNesting(store).flatMap(entry => [entry.name, entry.parent]).filter(name => name.trim());
    const configured = [...(settings.categories || []), ...(settings.pillars || []), ...nested]
        .filter(name => !tagKeys.has(taxonomyKey(name)));

    return {
        categories: uniqueLabels([
            ...linked.flatMap(record => splitLabels([record.fields?.Name])),
            ...catalog.filter(record => record.fields['Item Type'] === 'Grouping')
                .flatMap(record => splitLabels([record.fields.Name])),
            ...catalog.flatMap(record => splitLabels(record.fields.Categories)),
            ...configured
        ]),
        tags
    };
}

export function getItemTaxonomySelection(record, categories, tags) {
    const mapSelection = (value, options) => {
        const byKey = new Map(options.map(label => [taxonomyKey(label), label]));
        return new Set(uniqueLabels(splitLabels(value)).map(label => byKey.get(taxonomyKey(label)) ?? label));
    };

    return {
        selectedCategories: mapSelection(record._categorization?.baseCategories ?? record.fields?.Categories, categories),
        selectedTags: mapSelection(record._categorization?.tags ?? record.fields?.Subcategories, tags)
    };
}

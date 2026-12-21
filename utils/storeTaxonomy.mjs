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
    const configured = [...(settings.categories || []), ...(settings.pillars || [])]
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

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

export function getLinkedStoreCategoryRecords(store, records) {
    return splitLabels(store?.fields?.Items)
        .filter(id => id.startsWith('rec'))
        .map(id => records.find(record => record.id === id))
        .filter(Boolean);
}

export function getStoreSearchPlaceholder(categoryRecords) {
    const pillars = uniqueLabels(categoryRecords.flatMap(record => splitLabels([record.fields?.Name]))).slice(0, 2);
    return pillars.length ? `Search ${pillars.join(' or ')}` : 'Search this store';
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

    return {
        categories: uniqueLabels([
            ...linked.flatMap(record => splitLabels([record.fields?.Name])),
            ...catalog.filter(record => record.fields['Item Type'] === 'Grouping')
                .flatMap(record => splitLabels([record.fields.Name])),
            ...catalog.flatMap(record => splitLabels(record.fields.Categories))
        ]),
        tags: uniqueLabels([...linked, ...catalog].flatMap(record => splitLabels(record.fields?.Subcategories)))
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

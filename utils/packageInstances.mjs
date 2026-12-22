// A new instance of a package: its items are ordinary confirmed plan items that each carry
// the same `packageInstance` tag, so prices, dates and options keep working and the tag is
// saved with the plan. Plans show the tagged items as one package.
export const PACKAGE_KEY_PREFIX = 'package-instance-';

const entriesOf = items => items instanceof Map ? [...items] : Object.entries(items || {});
export const packageKey = instanceId => `${PACKAGE_KEY_PREFIX}${instanceId}`;

/** Every new instance in the plan: Map of instance id -> { id, key, packageId, name, discount, size, itemIds, intact }. */
export function listPackageInstances(items) {
    const instances = new Map();
    for (const [itemId, info] of entriesOf(items)) {
        const tag = info?.packageInstance;
        if (!tag?.id) continue;
        if (!instances.has(tag.id)) {
            instances.set(tag.id, {
                id: tag.id, key: packageKey(tag.id), packageId: tag.packageId || null, name: tag.name || 'Package',
                discount: Math.min(100, Math.max(0, Number(tag.discount) || 0)), size: Number(tag.size) || 0, itemIds: []
            });
        }
        instances.get(tag.id).itemIds.push(itemId);
    }
    for (const instance of instances.values()) instance.intact = instance.itemIds.length === instance.size;
    return instances;
}

/**
 * A lookup of each item's package discount (percent). The discount is for the whole bundle,
 * so it stops applying if any of the package's items are missing from the plan.
 */
export function packageDiscounts(items, legacyDiscount = () => 0) {
    const instances = listPackageInstances(items);
    return info => {
        if (info?.packageInstance?.id) {
            const instance = instances.get(info.packageInstance.id);
            return instance?.intact ? instance.discount : 0;
        }
        return info?.packageId ? legacyDiscount(info.packageId) : 0;
    };
}

export const applyDiscount = (price, discount) => discount > 0 ? price * (1 - discount / 100) : price;

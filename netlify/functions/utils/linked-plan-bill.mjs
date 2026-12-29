// The plans paid together with a plan, for code that records payments made outside of checkout.
import { readPlanBill, requestAirtable } from './plan-packages.mjs';
import { readLiveShopItems, readShopItems } from './package-catalog-items.mjs';
import { sharedPackageLinks } from './shared-package-links.mjs';
import { catalogAccess } from './published-catalog.mjs';

/** `{ rows: [{ id, name, totalCents, dueCents }] }` with the plan itself first, or null when it is paid on its own. */
export async function readSyncedPlanBill(planId, pool, url) {
    await sharedPackageLinks.sync(pool); // links made in other releases
    const readShop = catalogAccess(new URL(url), process.env.NETLIFY_DEV) === 'read-only' ? readLiveShopItems : readShopItems;
    return readPlanBill(planId, pool, requestAirtable, readShop);
}

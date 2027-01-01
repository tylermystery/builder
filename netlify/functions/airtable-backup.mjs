// Backs up the catalog every 6 hours (netlify.toml). Scheduled functions have no address, so
// visitors read the copy from catalog-backup.mjs.
import { catalogBackup } from './utils/catalog-backup.mjs';

export default async () => {
    try {
        const { itemCount, storeCount } = await catalogBackup().save();
        console.log(`[airtable-backup] Saved ${itemCount} items and ${storeCount} stores`);
    } catch (error) {
        console.error('[airtable-backup] Backup failed:', error?.message || error);
        throw error;
    }
};

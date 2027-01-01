// /api/catalog-backup: the catalog as it was last backed up, for when Airtable is down.
//
//   GET             Everyone: { items, stores, backupTimestamp, backupAge }.
//   GET ?summary=1  Everyone: { backup: { timestamp, itemCount, storeCount } | null }.
//   POST { storeId } That store's publishers: back up now.
import { loadStoreForPublisher } from './store-settings.mjs';
import { catalogBackup } from './utils/catalog-backup.mjs';
import { requestUser } from './utils/wtf-directory.mjs';

const json = (status, data, headers = { 'Cache-Control': 'no-store' }) => Response.json(data, { status, headers });

export function createCatalogBackupHandler({ backup = catalogBackup(), authenticate = requestUser, loadStore = loadStoreForPublisher } = {}) {
    return async function handler(request) {
        try {
            if (request.method === 'POST') {
                const user = authenticate(request);
                if (!user) return json(401, { error: 'Sign in as a store publisher to back up the catalog.' });
                const { storeId } = await request.json().catch(() => null) || {};
                await loadStore(storeId, user);
                return json(200, { backup: await backup.save({ force: true }) });
            }
            if (request.method !== 'GET') return json(405, { error: 'Method not allowed.' });
            if (new URL(request.url).searchParams.has('summary')) return json(200, { backup: await backup.summary() });
            const saved = await backup.read();
            if (!saved) return json(404, { error: 'The catalog has not been backed up yet.' });
            return json(200, { items: saved.items, stores: saved.stores, backupTimestamp: saved.timestamp, backupAge: Date.now() - saved.timestamp },
                { 'Cache-Control': 'public, max-age=0, must-revalidate', 'Netlify-CDN-Cache-Control': 'public, max-age=60' });
        } catch (error) {
            if (error?.status) return json(error.status, { error: error.message });
            console.error('[catalog-backup]', { name: error?.name, message: error?.message });
            return json(503, { error: 'The backup is unavailable right now. Try again shortly.' });
        }
    };
}

export default createCatalogBackupHandler();
export const config = { path: '/api/catalog-backup' };

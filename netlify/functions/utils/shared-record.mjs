// One JSON record in Netlify Blobs, which every release of the site shares (each release has its own
// copy of the database). Changes are saved only over the version they were made from, and made again
// when someone else saved in between, so none is lost.
import { getStore } from 'netlify-blobs-conditional';

const TRIES = 8;

/** The record and its version. Local development's stand-in gives no version when reading, only when listing. */
async function readVersion(store, key) {
    const found = await store.getWithMetadata(key, { type: 'json' });
    if (!found || found.etag) return found;
    // Listed first, then read again: if it changes in between, saving over this version fails, as it should.
    const etag = (await store.list({ prefix: key })).blobs.find(blob => blob.key === key)?.etag;
    if (!etag) throw new Error('This record has no version to save over');
    return { ...await store.getWithMetadata(key, { type: 'json' }), etag };
}

export function sharedRecords(name, open = () => getStore({ name, consistency: 'strong' })) {
    return {
        read: key => open().get(key, { type: 'json' }),
        /** `change(record)` gets the latest record, or null, and returns the new one, or undefined to leave it. It may run more than once. */
        async change(key, change) {
            const store = open();
            for (let attempt = 0; attempt < TRIES; attempt += 1) {
                const found = await readVersion(store, key);
                const next = await change(found?.data ?? null);
                if (next === undefined) return found?.data ?? null;
                const { modified } = await store.setJSON(key, next, found ? { onlyIfMatch: found.etag } : { onlyIfNew: true });
                if (modified) return next;
                await new Promise(resolve => { setTimeout(resolve, 20 + Math.random() * 60 * (attempt + 1)); });
            }
            throw new Error(`Too many changes at once to ${name}`);
        },
        remove: key => open().delete(key),
    };
}

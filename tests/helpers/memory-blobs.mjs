/** A Netlify Blobs store in memory, with the conditional writes the app relies on. */
export function memoryBlobs() {
    const entries = new Map();
    let version = 0;
    const pause = () => new Promise(resolve => { setImmediate(resolve); });
    const store = {
        async get(key) { await pause(); return entries.has(key) ? JSON.parse(entries.get(key).text) : null; },
        async getWithMetadata(key) { await pause(); const found = entries.get(key); return found ? { data: JSON.parse(found.text), etag: found.etag, metadata: {} } : null; },
        async setJSON(key, value, { onlyIfMatch, onlyIfNew } = {}) {
            await pause();
            const found = entries.get(key);
            if ((onlyIfNew && found) || (onlyIfMatch && found?.etag !== onlyIfMatch)) return { modified: false };
            entries.set(key, { text: JSON.stringify(value), etag: `"${++version}"` });
            return { modified: true, etag: `"${version}"` };
        },
        async list({ prefix = '' } = {}) { await pause(); return { blobs: [...entries].filter(([key]) => key.startsWith(prefix)).map(([key, { etag }]) => ({ key, etag })) }; },
        async delete(key) { entries.delete(key); },
    };
    return Object.assign(() => store, { entries });
}

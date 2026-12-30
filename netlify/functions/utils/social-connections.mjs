// A store's linked social accounts. The key is encrypted, never leaves the server, and is kept in
// Netlify Blobs so it's there in every release.
//
// Buffer is the only way to link accounts so far. Another one (the networks' own APIs) needs the same
// four functions here; the rest of the app only knows these.
import { getStore } from 'netlify-blobs-conditional';
import { bufferAccounts, bufferCancel, bufferSend, bufferStatus } from './buffer-posting.mjs';
import { decryptSecret, encryptSecret } from './secret-box.mjs';

export const PROVIDERS = { buffer: { accounts: bufferAccounts, send: bufferSend, status: bufferStatus, cancel: bufferCancel } };
const openStore = () => getStore({ name: 'social-connections', consistency: 'strong' });

export function createConnections({ store = openStore, providers = PROVIDERS, encrypt = encryptSecret, decrypt = decryptSecret } = {}) {
    const read = storeId => store().get(storeId, { type: 'json' });

    function keyOf(saved) {
        try {
            return decrypt(saved.secret);
        } catch {
            throw Object.assign(new Error('The saved key can’t be read any more. Unlink your accounts, then link them again.'), { status: 409 });
        }
    }

    /** Keeps the account chosen for each network while it's still there; otherwise the best match. */
    const choose = (accounts, before = {}) => Object.fromEntries(['linkedin', 'instagram', 'facebook'].flatMap(platform => {
        const mine = accounts.filter(account => account.platform === platform);
        const picked = mine.find(({ id }) => id === before[platform]) || mine[0];
        return picked ? [[platform, picked.id]] : [];
    }));

    return {
        /** What the dashboard may see: never the key. */
        async view(storeId) {
            const saved = await read(storeId);
            return saved && { provider: saved.provider, chosen: saved.chosen, accounts: saved.accounts.map(({ id, platform, name, type, url, problem }) => ({ id, platform, name, type, url, problem })) };
        },
        async link(storeId, provider, key, userId) {
            const accounts = await providers[provider].accounts(key);
            if (!accounts.length) throw Object.assign(new Error('That key works, but no LinkedIn, Instagram or Facebook account is linked in Buffer yet. Link them there, then try again.'), { status: 400 });
            await store().setJSON(storeId, { provider, secret: encrypt(key), accounts, chosen: choose(accounts), linkedAt: new Date().toISOString(), linkedBy: userId });
        },
        /** Reads the accounts again, after something was changed in Buffer. */
        async recheck(storeId) {
            const saved = await read(storeId);
            if (!saved) return;
            const accounts = await providers[saved.provider].accounts(keyOf(saved));
            await store().setJSON(storeId, { ...saved, accounts, chosen: choose(accounts, saved.chosen) });
        },
        async pick(storeId, platform, accountId) {
            const saved = await read(storeId);
            if (!saved?.accounts.some(account => account.id === accountId && account.platform === platform)) throw Object.assign(new Error('That account isn’t linked.'), { status: 400 });
            await store().setJSON(storeId, { ...saved, chosen: { ...saved.chosen, [platform]: accountId } });
        },
        unlink: storeId => store().delete(storeId),
        /** The linked accounts with what can be done through them, for the server only. */
        async open(storeId) {
            const saved = await read(storeId);
            if (!saved) return null;
            const key = keyOf(saved);
            const provider = providers[saved.provider];
            return {
                provider: saved.provider,
                accountFor: platform => saved.accounts.find(({ id }) => id === saved.chosen[platform]) || null,
                has: accountId => saved.accounts.some(({ id }) => id === accountId),
                send: post => provider.send(key, post),
                status: id => provider.status(key, id),
                cancel: id => provider.cancel(key, id),
            };
        },
    };
}

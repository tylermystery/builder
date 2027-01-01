// /api/item-photos: the order of a catalog item's photos, and which ones are hidden (utils/itemPhotos.mjs).
//
//   GET                                                      Everyone: every item's choice.
//   POST { storeId, itemId, order, hidden, base, lead, added? }  Publishers of a store that offers the item.
//     `added`: addresses of photos made for the item, such as collages. Left out, they stay as they are.
//
// A choice applies in every shop that offers the item. They are kept in Netlify Blobs, which every
// release and preview reads, so one can only be saved from the live site (or `netlify dev`).
import { getStore } from 'netlify-blobs-conditional';
import { originalPhoto, photoKey } from '../../utils/itemPhotos.mjs';
import { airtable, loadStoreForPublisher } from './store-settings.mjs';
import { catalogAccess } from './utils/published-catalog.mjs';
import { isRecordId, requestUser } from './utils/wtf-directory.mjs';

const KEY = 'choices';
const MAX_PHOTOS = 300;
const MAX_ADDED = 24;
const ATTEMPTS = 5;
const NO_STORE = { 'Cache-Control': 'no-store' };
const openStore = () => getStore({ name: 'item-photos', consistency: 'strong' });
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

/** Every item's choice as it was saved, for the server. */
export const readPhotoChoices = async (store = openStore()) => (await store.get(KEY, { type: 'json' })) || {};

/** The photo to use where only one fits: null to pick as usual, as long as it isn't `hidden`. */
export async function leadPhoto(itemId, store) {
    try {
        const choice = (await readPhotoChoices(store))[itemId];
        return { url: choice?.lead || null, hidden: new Set(choice?.hidden || []) };
    } catch (error) {
        console.warn('[item-photos] Choices could not be read.', { name: error?.name });
        return { url: null, hidden: new Set() };
    }
}

function keys(value, name) {
    if (!Array.isArray(value) || value.length > MAX_PHOTOS || !value.every(key => typeof key === 'string' && key && key.length <= 400)) fail(400, `The photo ${name} isn’t valid.`);
    return [...new Set(value)];
}

/** Only a photo from our own library has an address that lasts. */
const lasting = (url, key) => (typeof url === 'string' && url.length <= 600 && process.env.CLOUDINARY_CLOUD_NAME
    && url.startsWith(`https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/`) && photoKey(url) === key ? originalPhoto(url) : null);

function addedPhotos(value) {
    if (!Array.isArray(value) || value.length > MAX_ADDED) fail(400, `An item can have up to ${MAX_ADDED} added photos.`);
    const photos = value.map(url => lasting(url, photoKey(url)));
    if (photos.some(url => !url)) fail(400, 'That photo can’t be used.');
    return [...new Set(photos)];
}

export function createItemPhotosHandler({ store = openStore, authenticate = requestUser, loadStore = loadStoreForPublisher, loadItem = id => airtable(`tblUA4uuS8IYlhKpD/${id}`), access = url => catalogAccess(url, process.env.NETLIFY_DEV) } = {}) {
    async function save(request, url) {
        if (access(url) === 'read-only') fail(403, 'Photos can only be arranged on the live site.');
        const user = authenticate(request);
        if (!user) fail(401, 'Sign in to arrange photos.');
        const data = await request.json().catch(() => null);
        if (!data || !isRecordId(data.storeId) || !isRecordId(data.itemId)) fail(400, 'Choose an item in the store catalog.');
        const order = keys(data.order, 'order');
        const hidden = keys(data.hidden, 'list').filter(key => order.includes(key));
        const first = order.find(key => !hidden.includes(key));
        if (!first) fail(400, 'Keep at least one photo showing.');
        const base = keys(data.base, 'list');
        const added = data.added === undefined ? null : addedPhotos(data.added);
        await loadStore(data.storeId, user);
        const item = await loadItem(data.itemId);
        if (!(item?.fields?.Stores || []).includes(data.storeId)) fail(403, 'This store doesn’t offer that item.');

        for (let turn = 0; turn < ATTEMPTS; turn += 1) {
            const found = await store().getWithMetadata(KEY, { type: 'json' });
            const all = found?.data || {};
            // What plans' covers refer to never changes once it's known.
            const choice = { order, hidden, base: all[data.itemId]?.base || base, lead: lasting(data.lead, first), added: added || all[data.itemId]?.added || [], updatedAt: new Date().toISOString(), updatedBy: user.userId };
            const { modified } = await store().setJSON(KEY, { ...all, [data.itemId]: choice }, found ? { onlyIfMatch: found.etag } : { onlyIfNew: true });
            if (modified) return Response.json({ choice: shown(choice) }, { headers: NO_STORE });
        }
        return fail(503, 'Someone else is saving photos. Try again.');
    }

    const shown = ({ order, hidden, base, added }) => ({ order, hidden, base, ...(added?.length && { added }) });

    return async function itemPhotos(request) {
        const url = new URL(request.url);
        try {
            if (request.method === 'POST') return await save(request, url);
            if (request.method !== 'GET') return Response.json({ error: 'Method not allowed.' }, { status: 405, headers: NO_STORE });
            const all = await readPhotoChoices(store());
            return Response.json({ choices: Object.fromEntries(Object.entries(all).map(([id, choice]) => [id, shown(choice)])) }, {
                // Short, so a photo that was just hidden is gone for everyone within moments.
                headers: { 'Cache-Control': 'public, max-age=0, must-revalidate', 'Netlify-CDN-Cache-Control': 'public, max-age=20' },
            });
        } catch (error) {
            if (error?.status) return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE });
            console.error('[item-photos]', { name: error?.name, message: error?.message });
            return Response.json({ error: 'Photos could not be saved or loaded. Try again shortly.' }, { status: 503, headers: NO_STORE });
        }
    };
}

export default createItemPhotosHandler();
export const config = { path: '/api/item-photos' };

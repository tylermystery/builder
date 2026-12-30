// /api/profile-photos: the picture each signed-in person chose for their account.
//
//   GET    /api/profile-photos?ids=a,b   Everyone: { photos: { id: address or null } }.
//   GET    /api/profile-photos/<id>      Everyone: the picture itself.
//   PUT    /api/profile-photos           Signed in: saves the request body as your own picture.
//   DELETE /api/profile-photos           Signed in: removes your own picture.
//
// Pictures are kept in Netlify Blobs under the account's id. Like the rest of an account
// (name, email updates), they are shared by the live site and its previews.
import { randomBytes } from 'node:crypto';
import { getStore } from 'netlify-blobs-conditional';
import { isRecordId, requestUser } from './utils/wtf-directory.mjs';

const MAX_BYTES = 1024 * 1024; // the browser sends a small square, well under this
const MAX_IDS = 50;
const NO_STORE = { 'Cache-Control': 'no-store' };
const openStore = () => getStore({ name: 'profile-photos', consistency: 'strong' });
const reply = (status, data) => Response.json(data, { status, headers: NO_STORE });

/** The picture's type from its first bytes (never from what the sender says), or null. */
export function imageType(bytes) {
    const text = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes[0] === 0x89 && text(1, 4) === 'PNG') return 'image/png';
    if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
    return null;
}

// The address changes with the picture, so browsers can keep each one.
const address = (id, version) => `/api/profile-photos/${id}?v=${encodeURIComponent(version)}`;

/** Each account's picture address, or null when it has none. Throws if they can't be read. */
export async function profilePhotoUrls(ids, store = openStore()) {
    const people = [...new Set(ids)].filter(isRecordId);
    return Object.fromEntries(await Promise.all(people.map(async id => {
        const found = await store.getMetadata(id);
        return [id, found ? address(id, found.metadata.version) : null];
    })));
}

export function createProfilePhotosHandler({ store = openStore, authenticate = requestUser } = {}) {
    async function read(url) {
        const id = url.pathname.replace(/\/+$/, '').split('/')[3];
        if (!id) {
            const ids = (url.searchParams.get('ids') || '').split(',').filter(Boolean);
            if (ids.length > MAX_IDS) return reply(400, { error: 'Too many people at once.' });
            return reply(200, { photos: await profilePhotoUrls(ids, store()) });
        }
        const data = isRecordId(id) ? await store().get(id, { type: 'arrayBuffer' }) : null;
        const type = data && imageType(new Uint8Array(data));
        if (!type) return reply(404, { error: 'No picture.' });
        return new Response(data, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff' } });
    }

    async function save(request, id) {
        const tooBig = () => reply(413, { error: 'That picture is too large. Try a smaller one.' });
        if (Number(request.headers.get('content-length')) > MAX_BYTES) return tooBig();
        const data = await request.arrayBuffer();
        if (data.byteLength > MAX_BYTES) return tooBig();
        if (!imageType(new Uint8Array(data))) return reply(400, { error: 'Choose a JPEG, PNG or WebP picture.' });
        const version = randomBytes(6).toString('hex');
        await store().set(id, data, { metadata: { version } });
        return reply(200, { photo: address(id, version) });
    }

    return async function profilePhotos(request) {
        try {
            if (request.method === 'GET') return await read(new URL(request.url));
            if (!['PUT', 'DELETE'].includes(request.method)) return reply(405, { error: 'Method not allowed.' });
            const user = authenticate(request);
            if (!user) return reply(401, { error: 'Please sign out and sign in again.' });
            if (request.method === 'PUT') return await save(request, user.userId);
            await store().delete(user.userId);
            return reply(200, { photo: null });
        } catch (error) {
            console.error('[profile-photos]', { method: request.method, name: error?.name, message: error?.message });
            return reply(503, { error: 'Your picture could not be saved or loaded. Try again shortly.' });
        }
    };
}

export default createProfilePhotosHandler();
export const config = { path: ['/api/profile-photos', '/api/profile-photos/:id'] };

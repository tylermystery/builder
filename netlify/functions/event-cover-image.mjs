// The photos of a published event: the first is its main photo, the rest follow it in order.
//
//   GET                         Everyone: { photos: { [eventId]: [url] } }, read once when the app starts.
//   POST { eventId, photos }    Publishers of the event's stores: all of its photos, in order. None takes them away.
//   POST { eventId, imageUrl }  The same people: a scene from the Visual Scene Builder (components/itinerary.js)
//                               becomes the main photo, in place of the last scene; other photos stay.
//
// All of them are one JSON record in Netlify Blobs, which every release of the site shares. An event
// with one photo is stored as its address alone, as it was before there could be several.
import { canPublish } from './airtable-data.mjs';
import { airtable } from './store-settings.mjs';
import { ITEMS_TABLE } from './utils/airtable-query.mjs';
import { sharedRecords } from './utils/shared-record.mjs';
import { isRecordId, requestUser } from './utils/wtf-directory.mjs';

const KEY = 'covers';
export const MOST_PHOTOS = 24;
const open = () => sharedRecords('event-cover-images');
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const listed = saved => [saved || []].flat();

/** Only photos from our own library, where they were uploaded. */
const ownPhoto = url => typeof url === 'string' && url.length <= 600 && Boolean(process.env.CLOUDINARY_CLOUD_NAME)
    && url.startsWith(`https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/`);
/** The Scene Builder uploads as "scene-<event>", which cloudinary-upload puts in the file's name. */
const isScene = url => /_scene-rec[A-Za-z0-9]{14}_\d+/.test(url);

/** An event's main photo for the server, or ''. */
export async function eventMainPhoto(eventId, records = open()) {
    try {
        return listed((await records.read(KEY))?.[eventId])[0] || '';
    } catch (error) {
        console.warn('[event-cover-image] The photo could not be read.', { name: error?.name });
        return '';
    }
}

export function createEventCoverHandler({ records = open(), authenticate = requestUser, loadItem = id => airtable(`${ITEMS_TABLE}/${id}`), mayPublish = canPublish } = {}) {
    return async function eventCover(request) {
        try {
            if (request.method === 'GET') {
                return json(200, { photos: Object.fromEntries(Object.entries(await records.read(KEY) || {}).map(([id, saved]) => [id, listed(saved)])) });
            }
            if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
            const user = authenticate(request);
            if (!user) return json(401, { error: 'Sign in to change the event’s photos.' });
            const { eventId, imageUrl, photos } = await request.json().catch(() => null) || {};
            if (!isRecordId(eventId)) return json(400, { error: 'Choose a published event.' });
            if (photos !== undefined && (!Array.isArray(photos) || photos.length > MOST_PHOTOS)) return json(400, { error: `An event can have up to ${MOST_PHOTOS} photos.` });
            if (!(photos || [imageUrl]).every(ownPhoto)) return json(400, { error: 'That photo can’t be used.' });
            const event = await loadItem(eventId);
            if (event?.fields?.['Item Type'] !== 'Event') return json(400, { error: 'Choose a published event.' });
            if (!await mayPublish(user.userId, event)) return json(403, { error: 'Only this event’s publishers can change its photos.' });
            const saved = await records.change(KEY, all => {
                const { [eventId]: before, ...others } = all || {};
                const next = photos ? [...new Set(photos)] : [imageUrl, ...listed(before).filter(url => url !== imageUrl && !isScene(url))].slice(0, MOST_PHOTOS);
                return next.length ? { ...others, [eventId]: next.length > 1 ? next : next[0] } : others;
            });
            return json(200, { photos: listed(saved?.[eventId]) });
        } catch (error) {
            if (error?.status === 404) return json(404, { error: 'This event is no longer available.' });
            console.error('[event-cover-image]', { name: error?.name, message: error?.message });
            return json(503, { error: 'Event photos are unavailable right now. Try again shortly.' });
        }
    };
}

export default createEventCoverHandler();

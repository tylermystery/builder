// The main photo of a published event, made in the Visual Scene Builder (components/itinerary.js).
//
//   GET                         Everyone: { covers: { [eventId]: imageUrl } }, read once when the app starts.
//   POST { eventId, imageUrl }  Publishers of the event's stores.
//
// All of them are one JSON record in Netlify Blobs, which every release of the site shares.
import { canPublish } from './airtable-data.mjs';
import { airtable } from './store-settings.mjs';
import { ITEMS_TABLE } from './utils/airtable-query.mjs';
import { sharedRecords } from './utils/shared-record.mjs';
import { isRecordId, requestUser } from './utils/wtf-directory.mjs';

const KEY = 'covers';
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

/** Only photos from our own library, where the scene was uploaded. */
const ownPhoto = url => typeof url === 'string' && url.length <= 600 && Boolean(process.env.CLOUDINARY_CLOUD_NAME)
    && url.startsWith(`https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/`);

export function createEventCoverHandler({ records = sharedRecords('event-cover-images'), authenticate = requestUser, loadItem = id => airtable(`${ITEMS_TABLE}/${id}`), mayPublish = canPublish } = {}) {
    return async function eventCover(request) {
        try {
            if (request.method === 'GET') return json(200, { covers: await records.read(KEY) || {} });
            if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
            const user = authenticate(request);
            if (!user) return json(401, { error: 'Sign in to change the event’s main photo.' });
            const { eventId, imageUrl } = await request.json().catch(() => null) || {};
            if (!isRecordId(eventId)) return json(400, { error: 'Choose a published event.' });
            if (!ownPhoto(imageUrl)) return json(400, { error: 'That photo can’t be used.' });
            const event = await loadItem(eventId);
            if (event?.fields?.['Item Type'] !== 'Event') return json(400, { error: 'Choose a published event.' });
            if (!await mayPublish(user.userId, event)) return json(403, { error: 'Only this event’s publishers can change its main photo.' });
            await records.change(KEY, covers => ({ ...covers, [eventId]: imageUrl }));
            return json(200, { success: true });
        } catch (error) {
            if (error?.status === 404) return json(404, { error: 'This event is no longer available.' });
            console.error('[event-cover-image]', { name: error?.name, message: error?.message });
            return json(503, { error: 'Event photos are unavailable right now. Try again shortly.' });
        }
    };
}

export default createEventCoverHandler();

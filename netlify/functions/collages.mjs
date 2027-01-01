// /api/collages: collages as they can be edited again (utils/collage.mjs). The finished picture is an
// ordinary photo in our library; where it shows is saved with the item's or event's other photos.
//
//   GET ?item=ID | ?plan=ID                            { collages: [{ id, doc, image, updatedAt }] }, newest first
//   POST { item | plan, collage: { id?, doc, image } } Saves a new one, or over the one with that id.
//   DELETE { item | plan, id }                         Forgets it. Its picture stays where it is used.
//
// An item's (a package's, an event's) are for its publishers; a plan's are for its owners and editors,
// signed in. Kept in Netlify Blobs, one record each, which every release and preview shares. So like the
// photos they go with, an item's can only be saved on the live site; an event's can be from a preview too.
import { cleanCollage } from '../../utils/collage.mjs';
import { canPublish } from './airtable-data.mjs';
import { airtable } from './store-settings.mjs';
import { ITEMS_TABLE } from './utils/airtable-query.mjs';
import { readPlan, readPlanRole } from './utils/plan-guests.mjs';
import { catalogAccess } from './utils/published-catalog.mjs';
import { sharedRecords } from './utils/shared-record.mjs';
import { isRecordId, requestUser } from './utils/wtf-directory.mjs';

export const MOST_COLLAGES = 20;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const ownPhoto = url => typeof url === 'string' && url.length <= 600 && Boolean(process.env.CLOUDINARY_CLOUD_NAME)
    && url.startsWith(`https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/`);

export function createCollagesHandler({
    records = sharedRecords('collages'), authenticate = requestUser, loadItem = id => airtable(`${ITEMS_TABLE}/${id}`), mayPublish = canPublish,
    loadPlan = readPlan, planRole = (user, plan) => readPlanRole({ id: user.userId, isOwner: user.isOwner }, plan), access = url => catalogAccess(url, process.env.NETLIFY_DEV), newId = () => crypto.randomUUID()
} = {}) {
    /** The record for what the collages are of, once this person may change it. */
    async function subjectKey(user, { item, plan }, { saving, url }) {
        if (isRecordId(item) && !plan) {
            const record = await loadItem(item);
            if (!record || !await mayPublish(user.userId, record)) fail(403, 'Only this item’s publishers can make collages for it.');
            if (saving && record.fields?.['Item Type'] !== 'Event' && access(url) === 'read-only') fail(403, 'This can only be saved on the live site.');
            return `item/${item}`;
        }
        if (!isRecordId(plan) || item) fail(400, 'Choose an item or a plan.');
        const record = await loadPlan(plan);
        if (!record) fail(404, 'This plan is no longer available.');
        if (!['owner', 'editor', 'open'].includes(await planRole(user, record))) fail(403, 'Only people who can edit this plan can make collages for it.');
        return `plan/${plan}`;
    }

    return async function collages(request) {
        try {
            const url = new URL(request.url);
            if (!['GET', 'POST', 'DELETE'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
            const user = authenticate(request);
            if (!user) fail(401, 'Sign in to keep collages.');
            const body = request.method === 'GET' ? Object.fromEntries(url.searchParams) : await request.json().catch(() => null) || {};
            const key = await subjectKey(user, body, { saving: request.method !== 'GET', url });
            if (request.method === 'GET') return json(200, { collages: (await records.read(key))?.collages || [] });
            if (request.method === 'DELETE') {
                await records.change(key, saved => ({ collages: (saved?.collages || []).filter(({ id }) => id !== body.id) }));
                return json(200, { success: true });
            }
            const { id, doc, image } = body.collage || {};
            const clean = cleanCollage(doc, ownPhoto);
            if (!clean || !ownPhoto(image)) fail(400, 'That collage can’t be saved.');
            const collage = { id: typeof id === 'string' && /^[\w-]{1,40}$/.test(id) ? id : newId(), doc: clean, image, updatedAt: new Date().toISOString(), updatedBy: user.userId };
            await records.change(key, saved => {
                const others = (saved?.collages || []).filter(entry => entry.id !== collage.id);
                if (others.length >= MOST_COLLAGES) fail(400, `There can be up to ${MOST_COLLAGES} collages. Delete one first.`);
                return { collages: [collage, ...others] };
            });
            return json(200, { collage });
        } catch (error) {
            if (error?.status === 404) return json(404, { error: 'This is no longer available.' });
            if ([400, 401, 403].includes(error?.status)) return json(error.status, { error: error.message });
            console.error('[collages]', { name: error?.name, message: error?.message });
            return json(503, { error: 'Collages are unavailable right now. Try again shortly.' });
        }
    };
}

export default createCollagesHandler();
export const config = { path: '/api/collages' };

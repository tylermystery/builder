// /api/airtable-data/<table>[/<record>]: the browser's only route to Airtable, so
// the access key stays on the server. Plan, task, message and permission changes
// go through /api/plan-write; this handles reads and the few catalog item edits.
//
//   GET   list or single record (rules in utils/airtable-query.mjs)
//   POST  form-encoded: the same read, for filters too long for a URL
//   POST  { fields } on items: publish a plan as an event
//   PATCH { fields } on an item: RSVP, options, publish update, or link to its plan
import invites from './utils/plan-email-invites.mjs';
import shared from './utils/airtable-public.js';
import { ITEMS_TABLE, planAirtableRead } from './utils/airtable-query.mjs';
import { readHistoryAccess } from './plan-write.mjs';

const { getActor, isRecordId } = invites;
const { publicItem } = shared;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const refuse = (status, error) => Object.assign(new Error(error), { status, expose: true });
const ids = value => (Array.isArray(value) ? value.filter(isRecordId) : []);

const RSVP_FIELDS = ['RSVPs', 'RSVPMaybe', 'RSVPNo'];
const EVENT_FIELDS = ['Name', 'Description', 'Item Type', 'Status', 'LinkedSession', 'Date', 'Start_time', 'End_time', 'Duration', 'Time', 'Location Details'];
const MAX_BODY = 200_000;
const MAX_PAGES = 60;

async function upstream(path, options = {}) {
    const { AIRTABLE_PAT, BASE_ID } = process.env;
    if (!AIRTABLE_PAT || !BASE_ID) throw refuse(503, 'Data is unavailable right now');
    const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${path}`, {
        ...options,
        headers: { Authorization: `Bearer ${AIRTABLE_PAT}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
        signal: AbortSignal.timeout(10000)
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body) {
        console.warn('[airtable-data] Airtable refused a request', { table: path.split(/[/?]/)[0], method: options.method || 'GET', status: response.status, type: body?.error?.type });
        const status = response.ok ? 502 : response.status;
        // A rejected server key is our problem, not a reason to tell visitors to sign in.
        throw refuse([401, 403].includes(status) ? 502 : status, body?.error?.message || 'The data service could not complete this request');
    }
    return body;
}

async function read(table, record, params, who) {
    const plan = planAirtableRead(table, record, params, who);
    if (plan.error) return json(plan.status, { error: plan.error });
    if (record) return json(200, plan.clean(await upstream(plan.path)));
    if (!plan.planId) {
        const page = await upstream(plan.path);
        return json(200, { records: page.records.map(plan.clean), ...(page.offset ? { offset: page.offset } : {}) });
    }
    const records = [];
    let offset;
    for (let pages = 0; pages < MAX_PAGES; pages++) {
        const page = await upstream(`${plan.path}${offset ? `&offset=${encodeURIComponent(offset)}` : ''}`);
        records.push(...page.records.filter(row => ids(row.fields?.ProjectId).includes(plan.planId)));
        offset = page.offset;
        if (!offset) return json(200, { records });
    }
    throw refuse(503, 'Too many records to search');
}

const readSession = async id => {
    try { return await upstream(`Sessions/${id}`); }
    catch (error) { if (error.status === 404) return null; throw error; }
};

// Publishers of the item's store may edit it. Published events carry no store of
// their own, so those follow the plan they came from.
async function canPublish(userId, item, planIds = []) {
    let storeIds = ids(item?.fields?.Stores);
    if (!storeIds.length) {
        const plans = await Promise.all([...new Set([...ids(item?.fields?.LinkedSession), ...planIds])].map(readSession));
        storeIds = plans.flatMap(plan => ids(plan?.fields?.Stores));
    }
    const { records } = await upstream(`Stores?${new URLSearchParams([['fields[]', 'PublishPermission']])}`);
    return records.some(store => (!storeIds.length || storeIds.includes(store.id)) && ids(store.fields?.PublishPermission).includes(userId));
}

async function requireEditor(actor, planId, readAccess) {
    if (!isRecordId(planId)) throw refuse(400, 'Invalid plan');
    const access = await readAccess(actor, planId);
    if (!access?.editor) throw refuse(403, 'You do not have permission to publish this plan');
    return access.plan;
}

const itemWrite = (itemId, fields) => upstream(`${ITEMS_TABLE}${itemId ? `/${itemId}` : ''}`, { method: itemId ? 'PATCH' : 'POST', body: JSON.stringify({ fields }) });

async function writeItem(itemId, fields, actor, readAccess) {
    const keys = fields && typeof fields === 'object' && !Array.isArray(fields) ? Object.keys(fields) : [];
    const only = allowed => keys.length > 0 && keys.every(key => allowed.includes(key));
    const isEvent = only(EVENT_FIELDS) && fields['Item Type'] === 'Event' && fields.Status === 'Available' &&
        fields.LinkedSession?.length === 1;

    if (!itemId) {
        if (!isEvent) throw refuse(400, 'Unsupported change');
        const [planId] = fields.LinkedSession;
        await requireEditor(actor, planId, readAccess);
        if (!await canPublish(actor.id, null, [planId])) throw refuse(403, 'Only this store’s publishers can publish events');
        return itemWrite(null, fields);
    }

    const item = await upstream(`${ITEMS_TABLE}/${itemId}`);
    if (only(RSVP_FIELDS)) {
        // Only the signed-in person's own answer moves; everyone else's stays as stored.
        const answers = RSVP_FIELDS.filter(key => ids(fields[key]).includes(actor.id));
        if (answers.length > 1) throw refuse(400, 'Choose one RSVP answer');
        return itemWrite(itemId, Object.fromEntries(RSVP_FIELDS.map(key => {
            const others = ids(item.fields?.[key]).filter(id => id !== actor.id);
            return [key, answers.includes(key) ? [...others, actor.id] : others];
        })));
    }
    if (only(['Options'])) {
        if (typeof fields.Options !== 'string') throw refuse(400, 'Unsupported change');
        if (!await canPublish(actor.id, item)) throw refuse(403, 'Only this store’s publishers can edit item options');
        return itemWrite(itemId, fields);
    }
    if (isEvent || (only(['LinkedSession']) && fields.LinkedSession?.length === 1)) {
        const [planId] = fields.LinkedSession;
        const plan = await requireEditor(actor, planId, readAccess);
        const linked = ids(plan.fields?.LinkedItem).includes(itemId) || ids(item.fields?.LinkedSession).includes(planId);
        if (!linked) throw refuse(403, 'This event belongs to another plan');
        if (!await canPublish(actor.id, item, [planId])) throw refuse(403, 'Only this store’s publishers can update events');
        return itemWrite(itemId, fields);
    }
    throw refuse(400, 'Unsupported change');
}

export async function handleAirtableData(request, { readAccess = readHistoryAccess } = {}) {
    const url = new URL(request.url);
    const [table, record = null, extra] = url.pathname.replace(/^\/api\/airtable-data\/?/, '').split('/').map(part => {
        try { return decodeURIComponent(part); } catch { return ''; }
    });
    if (!table || extra !== undefined) return json(404, { error: 'Unknown data' });
    const actor = getActor(request);
    const guest = request.headers.get('x-plan-guest');
    const who = { userId: actor?.id || null, guestId: guest && !isRecordId(guest) ? guest : null };
    try {
        if (request.method === 'GET') return await read(table, record, url.searchParams, who);
        if (!['POST', 'PATCH'].includes(request.method)) return json(405, { error: 'Method not allowed' });
        const text = await request.text();
        if (text.length > MAX_BODY) return json(413, { error: 'Request is too large' });
        if (request.method === 'POST' && (request.headers.get('content-type') || '').startsWith('application/x-www-form-urlencoded')) {
            return await read(table, record, new URLSearchParams(text), who);
        }
        if (table !== ITEMS_TABLE || (request.method === 'PATCH') !== isRecordId(record)) return json(400, { error: 'Unsupported change' });
        if (!actor) return json(401, { error: 'Sign in again to save changes' });
        let body = null;
        try { body = JSON.parse(text); } catch { /* handled as an unsupported change */ }
        return json(200, publicItem(await writeItem(record, body?.fields, actor, readAccess)));
    } catch (error) {
        if (error.expose) return json(error.status, { error: error.message });
        console.error('[airtable-data] Request failed', { table, method: request.method, name: error.name });
        return json(error.name === 'TimeoutError' ? 504 : 502, { error: 'The data service could not be reached' });
    }
}

export default request => handleAirtableData(request);

export const config = { path: '/api/airtable-data/*' };

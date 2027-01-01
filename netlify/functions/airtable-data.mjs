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
import { guestCanSeeMessage, readPlan, readPlanRole, readSharedIds } from './utils/plan-guests.mjs';
import { hasGuestSettings, planRecordForGuest } from '../../utils/guestPageData.mjs';
import { readHistoryAccess } from './plan-write.mjs';

const { getActor, isRecordId } = invites;
const { publicItem } = shared;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const refuse = (status, error) => Object.assign(new Error(error), { status, expose: true });
const ids = value => (Array.isArray(value) ? value.filter(isRecordId) : []);

const RSVP_FIELDS = ['RSVPs', 'RSVPMaybe', 'RSVPNo'];
const EVENT_FIELDS = ['Name', 'Description', 'Item Type', 'Status', 'LinkedSession', 'Date', 'Start_time', 'End_time', 'Duration', 'Time', 'Location Details', 'Stores', 'Categories'];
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

// Roles are kept for a few seconds, because opening a plan makes several of these reads.
const ROLE_MS = 3000;
const roles = new Map();

function recentRole(who, planId, access) {
    const key = `${who.actor?.id || ''}:${planId}`;
    const known = roles.get(key);
    if (known && known.until > Date.now()) return known.role;
    if (roles.size > 500) roles.clear();
    const role = access.role(who.actor, planId);
    roles.set(key, { role, until: Date.now() + ROLE_MS });
    role.catch(() => roles.delete(key));
    return role;
}

/** Leave out the private chats and tasks of plans where this visitor is a guest. */
async function onlyVisible(table, records, who, access) {
    const planOf = row => ids(row.fields?.[table === 'Messages' ? 'SessionID' : 'ProjectId']);
    const planIds = [...new Set(records.flatMap(planOf))];
    const shared = new Map(await Promise.all(planIds.map(async id => [id,
        await recentRole(who, id, access) === 'guest' ? await access.shared(id) : null])));
    if (![...shared.values()].some(Boolean)) return records;
    // A conversation is judged by its first message, which may not be among these records.
    const known = new Map(records.map(row => [row.id, row]));
    let missing = table === 'Messages' ? records : [];
    while (missing.length) {
        const wanted = [...new Set(missing.map(row => row.fields?.ParentMessageID))]
            .filter(id => isRecordId(id) && !known.has(id) && ![...shared.values()].some(list => list?.has(id)));
        for (const id of wanted) known.set(id, null);
        missing = [];
        for (let start = 0; start < wanted.length; start += 50) {
            const query = new URLSearchParams({ filterByFormula: `OR(${wanted.slice(start, start + 50).map(id => `RECORD_ID()='${id}'`).join(',')})` });
            missing.push(...(await upstream(`Messages?${query}`)).records);
        }
        for (const row of missing) known.set(row.id, row);
    }
    const find = id => known.get(id) || null;
    const visible = await Promise.all(records.map(async row => {
        for (const planId of planOf(row)) {
            const list = shared.get(planId);
            if (!list) return true;
            if (table === 'Tasks' ? list.has(row.id) : await guestCanSeeMessage(row, { shared: list, selfId: who.userId || who.guestId, find })) return true;
        }
        return false;
    }));
    return records.filter((_, index) => visible[index]);
}

/** Plans as this visitor may see them: guests get what the plan's guest settings show them. */
function visiblePlans(records, who, access) {
    return Promise.all(records.map(async row => (hasGuestSettings(row) && await recentRole(who, row.id, access) === 'guest' ? planRecordForGuest(row) : row)));
}

async function read(table, record, params, who, access) {
    const plan = planAirtableRead(table, record, params, who);
    if (plan.error) return json(plan.status, { error: plan.error });
    const restricted = (table === 'Messages' && !plan.own) || table === 'Tasks';
    if (restricted && plan.planHint) recentRole(who, plan.planHint, access).catch(() => { /* reported when it is needed */ });
    if (record) {
        let row = await upstream(plan.path);
        if (table === 'Sessions') [row] = await visiblePlans([row], who, access);
        if (restricted && !(await onlyVisible(table, [row], who, access)).length) return json(403, { error: 'This is private to the plan’s collaborators' });
        return json(200, plan.clean(row));
    }
    if (!plan.planId) {
        const page = await upstream(plan.path);
        const records = restricted ? await onlyVisible(table, page.records, who, access)
            : table === 'Sessions' ? await visiblePlans(page.records, who, access) : page.records;
        return json(200, { records: records.map(plan.clean), ...(page.offset ? { offset: page.offset } : {}) });
    }
    const records = [];
    let offset;
    for (let pages = 0; pages < MAX_PAGES; pages++) {
        const page = await upstream(`${plan.path}${offset ? `&offset=${encodeURIComponent(offset)}` : ''}`);
        records.push(...page.records.filter(row => ids(row.fields?.ProjectId).includes(plan.planId)));
        offset = page.offset;
        if (!offset) return json(200, { records: restricted ? await onlyVisible(table, records, who, access) : records });
    }
    throw refuse(503, 'Too many records to search');
}

const readSession = async id => {
    try { return await upstream(`Sessions/${id}`); }
    catch (error) { if (error.status === 404) return null; throw error; }
};

const publisherStores = async () => (await upstream(`Stores?${new URLSearchParams([['fields[]', 'PublishPermission']])}`)).records;
const publishes = (store, userId) => ids(store?.fields?.PublishPermission).includes(userId);

// Publishers of the item's store may edit it. An event also follows the plan it came
// from (`planIds`): it may be listed in other stores, or in none.
export async function canPublish(userId, item, planIds = []) {
    let storeIds = ids(item?.fields?.Stores);
    if (!storeIds.length || planIds.length) {
        const plans = await Promise.all([...new Set([...ids(item?.fields?.LinkedSession), ...planIds])].map(readSession));
        storeIds = [...storeIds, ...plans.flatMap(plan => ids(plan?.fields?.Stores))];
    }
    return (await publisherStores()).some(store => (!storeIds.length || storeIds.includes(store.id)) && publishes(store, userId));
}

/** An event is added to, or taken out of, only the stores this person publishes for. */
async function checkListing(userId, fields, current = []) {
    if (Object.hasOwn(fields, 'Categories') && (typeof fields.Categories !== 'string' || fields.Categories.length > 500)) throw refuse(400, 'Unsupported category');
    if (!Object.hasOwn(fields, 'Stores')) return;
    const wanted = ids(fields.Stores);
    if (!Array.isArray(fields.Stores) || wanted.length !== fields.Stores.length || new Set(wanted).size !== wanted.length) throw refuse(400, 'Unsupported stores');
    const changed = [...wanted.filter(id => !current.includes(id)), ...current.filter(id => !wanted.includes(id))];
    if (!changed.length) return;
    const stores = new Map((await publisherStores()).map(store => [store.id, store]));
    if (!changed.every(id => publishes(stores.get(id), userId))) throw refuse(403, 'You can only add or remove an event in stores you publish for');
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
        const plan = await requireEditor(actor, planId, readAccess);
        if (!await canPublish(actor.id, null, [planId])) throw refuse(403, 'Only this store’s publishers can publish events');
        // Without a store an event is in no catalog or search, so it starts in its plan's own.
        const listed = { Categories: 'Events', ...fields };
        if (!Object.hasOwn(fields, 'Stores')) {
            const own = ids(plan?.fields?.Stores);
            listed.Stores = (await publisherStores()).filter(store => own.includes(store.id) && publishes(store, actor.id)).map(store => store.id);
        }
        await checkListing(actor.id, listed);
        return itemWrite(null, listed);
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
        await checkListing(actor.id, fields, ids(item.fields?.Stores));
        return itemWrite(itemId, fields);
    }
    throw refuse(400, 'Unsupported change');
}

const planAccess = {
    role: async (actor, planId) => {
        const plan = await readPlan(planId);
        return plan ? readPlanRole(actor, plan) : 'guest';
    },
    shared: readSharedIds
};

export async function handleAirtableData(request, { readAccess = readHistoryAccess, access = planAccess } = {}) {
    const url = new URL(request.url);
    const [table, record = null, extra] = url.pathname.replace(/^\/api\/airtable-data\/?/, '').split('/').map(part => {
        try { return decodeURIComponent(part); } catch { return ''; }
    });
    if (!table || extra !== undefined) return json(404, { error: 'Unknown data' });
    const actor = getActor(request);
    const guest = request.headers.get('x-plan-guest');
    const who = { actor, userId: actor?.id || null, guestId: guest && !isRecordId(guest) ? guest : null };
    try {
        if (request.method === 'GET') return await read(table, record, url.searchParams, who, access);
        if (!['POST', 'PATCH'].includes(request.method)) return json(405, { error: 'Method not allowed' });
        const text = await request.text();
        if (text.length > MAX_BODY) return json(413, { error: 'Request is too large' });
        if (request.method === 'POST' && (request.headers.get('content-type') || '').startsWith('application/x-www-form-urlencoded')) {
            return await read(table, record, new URLSearchParams(text), who, access);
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

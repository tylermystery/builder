import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { getDatabase } from '@netlify/database';
import invites from './utils/plan-email-invites.mjs';
import { readTaskPlanAccess } from './utils/task-plan-access.mjs';
import { appendPlanRecords, buildPlanChanges, linkedPlans, planTables, projectRecord, recordId, uuid } from './utils/plan-replay.mjs';
import { sharedPlanPeople } from './utils/shared-plan-people.mjs';
import { applyTaskItemLink, readTaskItemLinks, saveTaskItemLink } from './utils/task-item-links.mjs';
import { applyTaskDueTime, readTaskDueTimes, saveTaskDueTime } from './utils/task-due-times.mjs';
import { countSavedTasks } from './utils/garden-store.mjs';
import { addGuests, guestCanSeeMessage, hasEditorInvite, isOpenPlan, isStorePublisher, readPlanRole, readSharedIds, setShared } from './utils/plan-guests.mjs';
import { guestRoleOf, planRecordForGuest } from '../../utils/guestPageData.mjs';
import { isDueTime } from '../../utils/dueTime.mjs';
import { planOnlyTaskItemId } from '../../utils/taskItemIds.mjs';

const { getActor, getPlanTeam } = invites;
const taskPriorities = ['low', 'medium', 'high'];
const noCache = { 'Cache-Control': 'no-store' };
const json = (status, data) => Response.json(data, { status, headers: noCache });
const validId = (value) => typeof value === 'string' && recordId.test(value);
const rowsOf = (result) => result?.records || (result?.id ? [result] : []);
const validFields = (table, fields) => fields && typeof fields === 'object' && !Array.isArray(fields) &&
    Object.keys(fields).every(key => planTables[table].includes(key) && key !== 'Agora_Token') &&
    (table !== 'Tasks' || fields.DueTime == null || isDueTime(fields.DueTime));
const planData = (plan) => {
    try { return JSON.parse(plan?.fields?.['Items with Variations'] || '{}') || {}; } catch { return {}; }
};

function logWriteFailure(stage, method, table, error, status = error?.status) {
    const code = error?.code || error?.cause?.code;
    const knownCodes = ['42P01', '42703', '42501', '23505', '40001', '40P01', '57014', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'];
    console.warn('[plan-write] Storage operation failed', {
        stage, method, table,
        upstreamStatus: Number.isInteger(status) && status >= 400 && status <= 599 ? status : undefined,
        code: knownCodes.includes(code) ? code : error?.name === 'TimeoutError' ? 'TIMEOUT' : undefined
    });
}

export async function readHistoryAccess(actor, planId, { pool } = {}) {
    const { plan, storeId, permissions } = await readTaskPlanAccess({ userId: actor.id, isOwner: actor.isOwner }, planId, { pool });
    if (!plan) return null;
    const { members, creatorId, owners = [] } = getPlanTeam(plan);
    const roles = permissions.filter(row => row.fields?.ProjectId?.includes(planId)).map(row => String(row.fields.Role || '').toLowerCase());
    const left = Array.isArray(planData(plan).leftCollaborators) && planData(plan).leftCollaborators.includes(actor.id);
    const owner = !left && (creatorId === actor.id || owners.includes(actor.id) || (storeId && plan.fields?.Stores?.includes(storeId)) || roles.includes('owner'));
    const member = !left && (owner || members.includes(actor.id) || roles.some(role => ['editor', 'viewer'].includes(role)));
    return { plan, owner, member, explicit: !left && roles.some(role => ['editor', 'viewer'].includes(role)),
        editor: member && (owner || !roles.length || roles.every(role => role === 'editor')) };
}

async function upstream(path, options = {}) {
    return fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}`, {
        ...options,
        headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(8000)
    });
}

async function read(path) {
    const response = await upstream(path);
    if (!response.ok) throw Object.assign(new Error('Could not read source record'), { status: response.status });
    return response.json();
}

async function listLinked(table, planId) {
    const field = table === 'Messages' ? '{SessionID_Rollup}' : 'ARRAYJOIN({ProjectId})';
    const query = new URLSearchParams({ filterByFormula: `FIND('${planId}', ${field})` });
    const records = [];
    while (true) {
        let page;
        try { page = await read(`${table}?${query}`); }
        catch (error) {
            if (table !== 'Messages' || error.status !== 422 || !query.has('filterByFormula')) throw error;
            query.delete('filterByFormula');
            query.delete('offset');
            records.length = 0;
            continue;
        }
        records.push(...page.records.filter(record => linkedPlans(table, record).includes(planId)));
        if (!page.offset) return records;
        query.set('offset', page.offset);
    }
}

export async function ensureBaseline(client, planId, plan) {
    const result = await client.query("SELECT 1 FROM plan_replay_events WHERE plan_id = $1 AND kind = 'baseline'", [planId]);
    if (result.rows.length) return;
    const tables = ['Tasks', 'Messages', 'Collaborator_Permissions'];
    const related = await Promise.all(tables.map(table => listLinked(table, planId)));
    const records = [{ table: 'Sessions', id: planId, after: projectRecord('Sessions', plan, planId) }];
    const taskIds = related[0].map(row => row.id);
    const [itemLinks, dueTimes] = [await readTaskItemLinks(client, taskIds), await readTaskDueTimes(client, taskIds)];
    related.forEach((rows, index) => rows.forEach(row => records.push({ table: tables[index], id: row.id,
        after: projectRecord(tables[index], index === 0 ? applyTaskDueTime(applyTaskItemLink(row, itemLinks.get(row.id)), dueTimes.get(row.id)) : row, planId) })));
    const native = await Promise.all([
        client.query('SELECT task_id AS id FROM task_archives WHERE task_id = ANY($1::text[])', [taskIds]),
        client.query('SELECT task_id AS id, assignees FROM task_collaborator_assignments WHERE plan_id = $1', [planId]),
        client.query('SELECT id, child_plan_id, status, counts FROM plan_package_links WHERE parent_plan_id = $1', [planId]),
        client.query('SELECT id, role, inviter_id, sent_at, expires_at, joined_user_id FROM plan_email_invites WHERE session_id = $1', [planId])
    ]);
    for (const [index, table] of ['TaskArchives', 'TaskAssignments', 'PlanPackages', 'PlanInvites'].entries()) {
        for (const row of native[index].rows) records.push({ table, id: row.id, after: { id: row.id, fields: row } });
    }
    await client.query(`INSERT INTO plan_replay_events (plan_id, kind, changes, records)
        VALUES ($1, 'baseline', $2, $3) ON CONFLICT DO NOTHING`, [planId,
        JSON.stringify([{ type: 'details', text: 'Captured the starting state for this plan' }]), JSON.stringify(records)]);
}

export async function withPlanHistory(pool, plan, action) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 320))', [plan.id]);
        await ensureBaseline(client, plan.id, await read(`Sessions/${plan.id}`));
        const result = await action(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

export async function journalSentInvite(actor, details) {
    const pool = getDatabase().pool;
    const plan = details.session;
    if (!plan || plan.id !== details.sessionId) return;
    await withPlanHistory(pool, plan, async client => {
        const select = `SELECT id, role, inviter_id, sent_at, expires_at, joined_user_id FROM plan_email_invites WHERE session_id = $1 AND email = $2`;
        const params = [plan.id, details.email.trim().toLowerCase()];
        const before = (await client.query(select, params)).rows[0];
        await invites.recordSentInvite(actor, details, client);
        const after = (await client.query(select, params)).rows[0];
        if (!after || (before && String(before.sent_at) === String(after.sent_at) && before.role === after.role)) return;
        await appendPlanRecords(client, plan.id, actor || { name: 'Anonymous' }, [{ type: 'group', text: `Sent a plan invitation (${after.role})` }],
            [{ table: 'PlanInvites', id: after.id, before: before ? { id: before.id, fields: before } : null, after: { id: after.id, fields: after } }]);
    });
}

export async function journalLiveActivity(planId, type, { content, timestamp }) {
    if (!validId(planId) || !['reaction', 'message'].includes(type)) return;
    const pool = getDatabase().pool;
    await withPlanHistory(pool, { id: planId }, async client => {
        const id = randomUUID();
        const table = type === 'reaction' ? 'LiveReactions' : 'LiveChat';
        const text = type === 'reaction' ? `Reacted ${content} in the live stream` : 'Posted a live chat message';
        await appendPlanRecords(client, planId, { name: 'Anonymous viewer' }, [{ type: 'chat', text }],
            [{ table, id, before: null, after: { id, fields: { content, timestamp } } }]);
    });
}

export async function journalTaskMove({ source, destination, task, messageIds, actor, beforeAssignments, afterAssignments, move }) {
    const pool = getDatabase().pool;
    const client = await pool.connect();
    const planIds = [source.id, destination.id].sort();
    const operationId = randomUUID();
    let moved;
    try {
        await client.query('BEGIN');
        for (const id of planIds) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 320))', [id]);
        const latestTask = await read(`Tasks/${task.id}`);
        if (linkedPlans('Tasks', latestTask).length !== 1 || !linkedPlans('Tasks', latestTask).includes(source.id)) return null;
        for (const id of planIds) await ensureBaseline(client, id, await read(`Sessions/${id}`));
        const previousMessages = await Promise.all(messageIds.map(id => read(`Messages/${id}`)));
        if (previousMessages.some(message => !linkedPlans('Messages', message).includes(source.id))) return null;
        await pool.query(`INSERT INTO plan_replay_operations (id, fingerprint, plan_ids, outcome) VALUES ($1, $2, $3, 'pending')`,
            [operationId, 'task-move', planIds]);
        moved = await move();
        if (!moved) return null;
        const itemLinks = await readTaskItemLinks(client, [task.id]);
        if (itemLinks.has(task.id)) await saveTaskItemLink(client, task.id, null);
        const dueTime = (await readTaskDueTimes(client, [task.id])).get(task.id);
        moved = applyTaskDueTime(moved, dueTime);
        const currentMessages = await Promise.all(messageIds.map(id => read(`Messages/${id}`)));
        const pairs = previousMessages.map((previous, index) => ({ previous, current: currentMessages[index] }));
        const archive = (await client.query('SELECT 1 FROM task_archives WHERE task_id = $1', [task.id])).rows.length > 0;
        for (const id of planIds) {
            const outgoing = id === source.id;
            const { records } = buildPlanChanges('Tasks', [{ previous: applyTaskDueTime(applyTaskItemLink(latestTask, itemLinks.get(task.id)), dueTime), current: moved }], id);
            records.push(...buildPlanChanges('Messages', pairs, id).records);
            const assignment = refs => refs.length ? { id: task.id, fields: { id: task.id, assignees: refs } } : null;
            if (outgoing ? beforeAssignments.length : afterAssignments.length) records.push({ table: 'TaskAssignments', id: task.id,
                before: outgoing ? assignment(beforeAssignments) : null, after: outgoing ? null : assignment(afterAssignments) });
            if (archive) {
                const record = { id: task.id, fields: { id: task.id } };
                records.push({ table: 'TaskArchives', id: task.id, before: outgoing ? record : null, after: outgoing ? null : record });
            }
            await appendPlanRecords(client, id, actor, [{ type: 'task', text: `Moved task “${String(moved.fields?.Name || 'Untitled').slice(0, 100)}” ${outgoing ? 'out of' : 'into'} this plan` }], records, operationId);
        }
        await client.query("UPDATE plan_replay_operations SET outcome = 'committed' WHERE id = $1", [operationId]);
        await client.query('COMMIT');
        return moved;
    } catch (error) {
        if (moved) return moved;
        throw error;
    } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
    }
}

function actorOnlyReaction(before, after, actorId) {
    try {
        const parse = value => new Set(Object.entries(JSON.parse(value || '{}')).flatMap(([emoji, actors]) => {
            if (!Array.isArray(actors) || actors.some(actor => typeof actor !== 'string')) throw new Error();
            return actors.filter(actor => actor !== actorId).map(actor => JSON.stringify([emoji, actor]));
        }));
        const old = parse(before);
        const next = parse(after);
        return old.size === next.size && [...old].every(value => next.has(value));
    } catch { return false; }
}

function allowed(table, method, previous, fields, access, actor, signedName, inviteRole) {
    const current = previous?.fields || {};
    const anonymousPlan = access && !getPlanTeam(access.plan).members.length && !getPlanTeam(access.plan).creatorId;
    if (table === 'Sessions' && method === 'POST') {
        const proposed = planData({ fields });
        const collaborators = [].concat(fields.Collaborators || []);
        return collaborators.every(id => id === actor?.id) && (!proposed.planActivity?.createdBy || proposed.planActivity.createdBy === actor?.id);
    }
    if (table === 'Messages') {
        if (method === 'POST') return !fields.IsAdmin && !fields.IsDeleted && !fields.Reactions &&
            (!validId(fields.SenderID) || fields.SenderID === actor?.id);
        if (Object.keys(fields).length === 1 && Object.hasOwn(fields, 'Reactions')) {
            return !current.IsDeleted && Boolean(actor?.id || signedName) && actorOnlyReaction(current.Reactions, fields.Reactions, actor?.id || signedName);
        }
        if (['SenderID', 'SenderName', 'IsAdmin', 'SessionID'].some(key => Object.hasOwn(fields, key))) return false;
        return Boolean(access?.editor || (actor && current.SenderID === actor.id) || (anonymousPlan && signedName && current.SenderID === signedName));
    }
    if (table === 'Collaborator_Permissions') return Boolean(access?.owner || (method === 'POST' && actor && inviteRole &&
        fields.UserId?.length === 1 && fields.UserId[0] === actor.id && inviteRole === String(fields.Role || '').toLowerCase()));
    if (table === 'Sessions') {
        if (actor && method === 'PATCH' && Object.keys(fields).length === 1 && Array.isArray(fields.Collaborators)) {
            const currentMembers = new Set(current.Collaborators || []);
            const proposedMembers = new Set(fields.Collaborators);
            if (proposedMembers.has(actor.id) && [...currentMembers].every(id => proposedMembers.has(id)) &&
                [...proposedMembers].every(id => currentMembers.has(id) || id === actor.id)) return true;
        }
        if (!access?.owner && ['Stores', 'Collaborators'].some(key => Object.hasOwn(fields, key) &&
            JSON.stringify([].concat(fields[key] || []).sort()) !== JSON.stringify([].concat(current[key] || []).sort()))) {
            const leaving = actor && method === 'PATCH' && !Object.hasOwn(fields, 'Stores') &&
                Array.isArray(fields.Collaborators) && JSON.stringify(fields.Collaborators) === JSON.stringify((current.Collaborators || []).filter(id => id !== actor.id)) &&
                planData({ fields }).leftCollaborators?.includes(actor.id);
            if (!leaving && (!anonymousPlan || !actor || fields.Stores?.length || ![].concat(fields.Collaborators || []).every(id => id === actor.id))) return false;
        }
        if (Object.hasOwn(fields, 'Items with Variations') && !access?.owner) {
            const oldCreator = planData(access?.plan).planActivity?.createdBy;
            const newCreator = planData({ fields }).planActivity?.createdBy;
            if ((newCreator || null) !== (oldCreator || null) && !(anonymousPlan && actor?.id === newCreator) &&
                !(!oldCreator && newCreator === getPlanTeam(access?.plan).creatorId)) return false;
        }
        if (method === 'DELETE') return Boolean(access?.owner);
    }
    return Boolean(access?.editor || anonymousPlan);
}

// The app sends the whole plan on every save, including the shop it is being viewed
// in and everyone it has seen on the plan. Those belong to the plan's owner, so an
// ordinary edit by anyone else keeps the stored values instead of being refused.
// Removing someone is never part of an ordinary edit; allowed() still decides that.
function keepOwnerFields(fields, current, actor) {
    const kept = { ...fields };
    delete kept.Stores;
    const stored = current.Collaborators || [];
    if (actor && stored.length && Array.isArray(fields.Collaborators) && stored.every(id => fields.Collaborators.includes(id))) {
        kept.Collaborators = fields.Collaborators.includes(actor.id) && !stored.includes(actor.id) ? [...stored, actor.id] : stored;
    }
    // A plan started while signed out has no recorded creator; the app guesses one.
    const proposed = planData({ fields });
    const activity = planData({ fields: current }).planActivity;
    if (stored.length && activity && !activity.createdBy && proposed.planActivity?.createdBy) {
        proposed.planActivity.createdBy = null;
        kept['Items with Variations'] = JSON.stringify(proposed, null, 2);
    }
    return kept;
}

function restrictViewerSave(fields, plan, actorId) {
    const previous = planData(plan);
    const requested = planData({ fields }).itemReactions || {};
    const existing = previous.itemReactions || {};
    const changes = new Map();
    const { guestPage } = previous;
    const hidden = new Set(Object.keys(guestPage?.items || {}).filter(id => guestRoleOf(guestPage, id) === 'behind'));
    for (const key of new Set([...Object.keys(existing), ...Object.keys(requested)])) {
        const reactions = { ...existing[key] };
        if (hidden.has(key.split('::')[0])) { changes.set(key, existing[key]); continue; } // not in the guest's copy
        const next = requested[key]?.[actorId];
        if (typeof next === 'string' || Array.isArray(next) && next.every(emoji => typeof emoji === 'string')) reactions[actorId] = next;
        else delete reactions[actorId];
        if (Object.keys(reactions).length) changes.set(key, reactions);
    }
    return { 'Items with Variations': JSON.stringify({ ...previous, itemReactions: Object.fromEntries(changes) }) };
}

// Someone who left the plan (or was removed) and opened its link again is a guest on it, though
// not a member. Their reactions are saved like any guest's; other changes are still refused.
async function isReactingGuest(fields, access, actor, pool) {
    if (!actor || !access?.plan || access.member || isOpenPlan(access.plan)) return false;
    const own = data => Object.entries(data.itemReactions || {}).map(([key, people]) => [key, [].concat(people?.[actor.id] || []).sort()])
        .filter(([, emojis]) => emojis.length).sort(([first], [second]) => (first < second ? -1 : 1));
    if (isDeepStrictEqual(own(planData({ fields: restrictViewerSave(fields, access.plan, actor.id) })), own(planData(access.plan)))) return false;
    return await readPlanRole(actor, access.plan, { pool, load: read }) === 'guest';
}

const isLeaving = (fields, current, actorId) => Array.isArray(fields.Collaborators) &&
    isDeepStrictEqual(fields.Collaborators, (current.Collaborators || []).filter(id => id !== actorId)) &&
    planData({ fields }).leftCollaborators?.includes(actorId);

// Joining through a plan's link makes someone a guest. People invited to edit, and the
// shop's own publishers, join as collaborators. Anyone an owner's save brings along is a
// guest too, until an owner says otherwise.
async function newGuests(plan, collaborators, actor, access, pool) {
    if (!Array.isArray(collaborators) || isOpenPlan(plan)) return [];
    const stored = plan.fields?.Collaborators || [];
    const { creatorId, owners } = getPlanTeam(plan);
    const added = collaborators.filter(id => validId(id) && !stored.includes(id) && id !== creatorId && !owners.includes(id));
    if (!added.includes(actor?.id)) return added;
    const collaborator = access?.owner || await hasEditorInvite(plan.id, actor.email, pool) || await isStorePublisher(plan, actor.id, read);
    return collaborator ? added.filter(id => id !== actor.id) : added;
}

function storedResponse(table, payload) {
    const clean = row => {
        if (!row?.fields) return { id: row?.id, deleted: row?.deleted };
        const fields = projectRecord(table, row, null).fields;
        for (const key of ['SessionID', 'ProjectId']) if (Array.isArray(row.fields[key])) fields[key] = row.fields[key];
        for (const key of Object.keys(fields)) if (typeof row.fields[key] === 'string' && typeof fields[key] === 'object') fields[key] = JSON.stringify(fields[key]);
        return { id: row.id, createdTime: row.createdTime, fields };
    };
    return Array.isArray(payload?.records) ? { records: payload.records.map(clean) } : clean(payload);
}

async function confirmUncertainWrite(table, method, entries, record) {
    if (method === 'POST') return null;
    const observed = await Promise.all(entries.map(async entry => {
        try { return await read(`${table}/${entry.id}`); }
        catch (error) { if (error.status === 404) return null; throw error; }
    }));
    if (method === 'DELETE') {
        if (observed.some(Boolean)) return null;
        const deleted = entries.map(entry => ({ id: entry.id, deleted: true }));
        return record ? deleted[0] : { records: deleted };
    }
    const sameValue = (left, right) => isDeepStrictEqual(left ?? null, right ?? null) ||
        ((left == null || Array.isArray(left) && left.length === 0) && (right == null || Array.isArray(right) && right.length === 0));
    if (observed.some((row, index) => !row?.fields || Object.entries(entries[index].fields).some(([key, value]) => !sameValue(row.fields[key], value)))) return null;
    return record ? observed[0] : { records: observed };
}

// `storeId` is only given by email-replies.mjs, for an answer from that store's own default chat email:
// on the store's plans it counts as a collaborator, though it may not belong to an account.
// `edit` and `requireEditor` are only given by event-page.mjs: `edit` makes the fields to save from the stored ones,
// once nothing else can change them, and only a collaborator may.
export async function handlePlanWrite(request, pool, { storeId, edit, requireEditor } = {}) {
    const { method } = request;
    if (!['POST', 'PATCH', 'DELETE'].includes(method)) return json(405, { error: 'Method not allowed' });
    const actor = getActor(request);
    if (request.headers.has('authorization') && !actor) return json(401, { error: 'Sign in again to save changes' });
    const guest = request.headers.get('x-plan-guest');
    const guestId = guest && /^[a-z0-9_-]{6,100}$/i.test(guest) && !validId(guest) && guest !== 'system' ? guest : null;
    const operation = await request.json().catch(() => null);
    const { table, record, operationId, data, ids } = operation || {};
    if (typeof table !== 'string' || !Object.hasOwn(planTables, table) || !uuid.test(operationId || '') || (record != null && !validId(record))) return json(400, { error: 'Invalid plan write' });
    const entries = method === 'DELETE' ? (record ? [{ id: record }] : Array.isArray(ids) ? ids.map(id => ({ id })) : [])
        : Array.isArray(data?.records) && !record ? data.records : data?.fields && (record || method === 'POST') ? [{ id: record, fields: data.fields }] : [];
    if (!entries.length || entries.length > 10 || entries.some(entry => !entry || (method !== 'POST' && !validId(entry.id)) ||
        (method === 'POST' && entry.id != null) || (method !== 'DELETE' && !validFields(table, entry.fields))) ||
        (method !== 'POST' && new Set(entries.map(entry => entry.id)).size !== entries.length)) return json(400, { error: 'Invalid plan records' });
    const fingerprint = createHash('sha256').update(JSON.stringify([method, operation, actor?.id || guestId])).digest('hex');
    let client;
    let stage = 'database-connect';
    try {
        pool ??= getDatabase().pool;
        client = await pool.connect();
        stage = 'operation-lock';
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 319))', [operationId]);
        const prior = (await client.query('SELECT * FROM plan_replay_operations WHERE id = $1', [operationId])).rows[0];
        if (prior) {
            if (prior.fingerprint !== fingerprint || prior.outcome === 'pending') return json(409, { error: 'This write could not be verified. Refresh before trying again.' });
            return json(prior.response_status, prior.response_body);
        }
        stage = 'source-read';
        const old = method === 'POST' ? entries.map(() => null) : await Promise.all(entries.map(entry => read(`${table}/${entry.id}`)));
        const proposed = entries.map((entry, index) => method === 'DELETE' ? null : ({ id: entry.id, fields: { ...old[index]?.fields, ...entry.fields } }));
        const planIds = [...new Set([...old, ...proposed].flatMap(row => linkedPlans(table, row)))].sort();
        if (!planIds.length && !(table === 'Sessions' && method === 'POST')) return json(400, { error: 'Plan link required' });
        for (const planId of planIds) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 320))', [planId]);
        const previous = method === 'POST' ? old : await Promise.all(old.map(row => read(`${table}/${row.id}`)));
        if (previous.some(row => linkedPlans(table, row).some(planId => !planIds.includes(planId)))) return json(409, { error: 'The record moved. Refresh before trying again.' });
        if (edit) entries[0].fields = edit(previous[0].fields);
        stage = 'access-check';
        const synced = Promise.all(planIds.map(planId => sharedPlanPeople.sync(planId, pool))); // guests and invitations from other releases
        const accesses = new Map(await Promise.all(planIds.map(async planId => [planId, actor ? await readHistoryAccess(actor, planId, { pool }) : { plan: await read(`Sessions/${planId}`) }])));
        await synced;
        if (storeId) for (const access of accesses.values()) if (access?.plan?.fields?.Stores?.includes(storeId)) access.editor = true;
        if (requireEditor && !planIds.every(planId => accesses.get(planId)?.editor)) return json(403, { error: 'You do not have permission to make this plan change' });
        const invited = new Map();
        if (table === 'Collaborator_Permissions' && method === 'POST' && actor?.email) {
            const result = await client.query('SELECT session_id, role FROM plan_email_invites WHERE session_id = ANY($1) AND email = $2 AND expires_at > now()', [planIds, actor.email]);
            for (const row of result.rows) invited.set(row.session_id, String(row.role).toLowerCase());
        }
        for (const [index, entry] of entries.entries()) {
            const plans = [...new Set([...linkedPlans(table, previous[index]), ...linkedPlans(table, proposed[index])])];
            const access = accesses.get(plans[0]);
            if (table === 'Sessions' && method === 'PATCH' && Object.hasOwn(entry.fields, 'Items with Variations') &&
                (access?.member ? !access.editor : await isReactingGuest(entry.fields, access, actor, pool))) {
                const leaving = isLeaving(entry.fields, previous[index].fields || {}, actor.id);
                const { Collaborators } = entry.fields;
                entry.fields = restrictViewerSave(entry.fields, access.plan, actor.id);
                if (leaving) {
                    const kept = JSON.parse(entry.fields['Items with Variations']);
                    kept.leftCollaborators = [...new Set([...(kept.leftCollaborators || []), actor.id])];
                    entry.fields = { 'Items with Variations': JSON.stringify(kept), Collaborators };
                }
                continue;
            }
            if (table === 'Sessions' && method === 'PATCH' && access?.plan && !access.owner && Object.hasOwn(entry.fields, 'Items with Variations')) {
                entry.fields = keepOwnerFields(entry.fields, previous[index].fields || {}, actor);
            }
            if (plans.some(planId => !accesses.get(planId)?.plan) ||
                !(plans.length ? plans : [null]).every(planId => allowed(table, method, previous[index], entry.fields || {}, accesses.get(planId), actor, guestId, invited.get(planId)))) {
                return json(403, { error: 'You do not have permission to make this plan change' });
            }
            // What guests are given leaves things out, so it must never be saved over the plan.
            if (table === 'Sessions' && planData({ fields: entry.fields || {} }).guestCopy) {
                return json(409, { error: 'this page had the guest version of it open. Refresh and make the change again' });
            }
        }
        // Guests answer in conversations they can see, and what they start is seen by the plan's guests.
        const guestWrites = plan => table === 'Messages' && method === 'POST' && plan?.plan && !plan.editor && !isOpenPlan(plan.plan);
        for (const entry of entries) {
            const planId = linkedPlans(table, { fields: entry.fields })[0];
            if (!guestWrites(accesses.get(planId)) || !entry.fields.ParentMessageID) continue;
            const visible = validId(entry.fields.ParentMessageID) && await guestCanSeeMessage({ fields: entry.fields }, {
                shared: await readSharedIds(planId, client), selfId: actor?.id || guestId,
                find: async id => {
                    const parent = await read(`Messages/${id}`);
                    return linkedPlans('Messages', parent).includes(planId) ? parent : null;
                }
            });
            if (!visible) return json(403, { error: 'This conversation is not shared with guests' });
        }
        // Recorded first: without a guest record, someone on the plan counts as a collaborator.
        if (table === 'Sessions' && method === 'PATCH') {
            for (const [index, entry] of entries.entries()) {
                const access = accesses.get(entry.id);
                await addGuests(entry.id, await newGuests(previous[index], entry.fields.Collaborators, actor, access, pool), pool);
            }
        }
        stage = 'history-baseline';
        for (const [planId, { plan }] of accesses) await ensureBaseline(client, planId, plan);
        const itemLinks = table === 'Tasks' ? await readTaskItemLinks(client, previous.filter(Boolean).map(row => row.id)) : new Map();
        const dueTimes = table === 'Tasks' ? await readTaskDueTimes(client, previous.filter(Boolean).map(row => row.id)) : new Map();
        const planOnlyLinks = entries.map(entry => {
            const id = entry.fields?.LinkedItem?.[0];
            return table === 'Tasks' && Array.isArray(entry.fields?.LinkedItem) && entry.fields.LinkedItem.length === 1 &&
                typeof id === 'string' && planOnlyTaskItemId.test(id) ? id : null;
        });
        const upstreamEntries = entries.map((entry, index) => {
            if (table !== 'Tasks' || !entry.fields) return entry;
            const { DueTime, ...fields } = entry.fields; // kept here (task-due-times.mjs)
            return { ...entry, fields: { ...fields, ...(planOnlyLinks[index] && { LinkedItem: [] }) } };
        });
        stage = 'operation-journal';
        await pool.query(`INSERT INTO plan_replay_operations (id, fingerprint, plan_ids, outcome) VALUES ($1, $2, $3, 'pending')`, [operationId, fingerprint, planIds]);
        const query = !record && method === 'DELETE' ? `?${new URLSearchParams(entries.map(entry => ['records[]', entry.id]))}` : '';
        const payload = method === 'DELETE' ? undefined : JSON.stringify(record || !Array.isArray(data.records)
            ? { fields: upstreamEntries[0].fields } : { records: upstreamEntries.map(({ id, fields }) => ({ id, fields })) });
        let response;
        let body;
        stage = 'upstream-write';
        try {
            response = await upstream(`${table}${record ? `/${record}` : ''}${query}`, { method, body: payload });
            body = await response.json();
            // The base only knows the priorities someone has used before. Add this one and save again.
            if (response.status === 422 && body?.error?.type === 'INVALID_MULTIPLE_CHOICE_OPTIONS' && table === 'Tasks' &&
                upstreamEntries.every(entry => taskPriorities.includes(entry.fields.Priority))) {
                response = await upstream(`${table}${record ? `/${record}` : ''}`, { method, body: JSON.stringify({ ...JSON.parse(payload), typecast: true }) });
                body = await response.json();
            }
            if (!response.ok) logWriteFailure(stage, method, table, null, response.status);
        } catch (error) {
            logWriteFailure(stage, method, table, error, response?.status);
            if (response?.status >= 400 && response.status < 500) body = { error: 'The plan change was rejected by storage' };
        }
        if (!body || !response || response.status >= 500) {
            stage = 'write-confirmation';
            body = await confirmUncertainWrite(table, method, upstreamEntries, record);
            if (!body) {
                logWriteFailure(stage, method, table);
                return json(503, { error: 'Unable to verify the plan write. Refresh before trying again.' });
            }
            response = Response.json(body);
        }
        if (!response.ok) {
            if (response.status >= 400 && response.status < 500 && ![408, 409, 429].includes(response.status)) {
                await client.query(`UPDATE plan_replay_operations SET outcome = 'rejected', response_status = $2, response_body = $3 WHERE id = $1`,
                    [operationId, response.status, JSON.stringify({ error: 'The plan change was rejected by storage' })]);
                stage = 'history-commit';
                await client.query('COMMIT');
            }
            return json(response.status, body);
        }
        stage = 'response-validation';
        const returned = rowsOf(body);
        if (returned.length !== entries.length) throw new Error('Could not verify saved records');
        const byId = new Map(returned.map(row => [row.id, row]));
        if (returned.some(row => !validId(row.id) || (method === 'DELETE' ? row.deleted !== true : !row.fields)) ||
            (method !== 'POST' && entries.some(entry => !byId.has(entry.id)))) throw new Error('Unexpected saved records');
        stage = 'history-write';
        const pairs = [];
        for (const [index, entry] of entries.entries()) {
            const row = method === 'DELETE' ? null : entry.id ? byId.get(entry.id) : returned[index];
            const hadTime = dueTimes.get(entry.id);
            const before = applyTaskDueTime(applyTaskItemLink(previous[index], itemLinks.get(entry.id)), hadTime);
            const writesLink = table === 'Tasks' && (method === 'DELETE' || Object.hasOwn(entry.fields, 'LinkedItem') || Object.hasOwn(entry.fields, 'ProjectId'));
            const itemId = writesLink ? planOnlyLinks[index] : itemLinks.get(entry.id);
            if (writesLink && (itemId || itemLinks.has(entry.id))) await saveTaskItemLink(client, row?.id || entry.id, itemId);
            let current = applyTaskItemLink(row, itemId);
            if (table === 'Tasks') {
                // A new date keeps the time; a task without a date has none.
                const time = entry.fields && Object.hasOwn(entry.fields, 'DueTime') ? entry.fields.DueTime : hadTime;
                current = applyTaskDueTime(current, time);
                if (hadTime || current?.fields?.DueTime) await saveTaskDueTime(client, row?.id || entry.id, current);
            }
            pairs.push({ previous: before, current });
        }
        for (const { current } of method === 'POST' && table === 'Messages' ? pairs : []) {
            const planId = linkedPlans(table, current)[0];
            if (guestWrites(accesses.get(planId)) && !current.fields.ParentMessageID && current.fields.SenderID !== 'system') {
                await setShared(planId, [current.id], true, actor?.id || null, client);
            }
        }
        if (table === 'Tasks' && method !== 'DELETE') {
            const saved = new Map(pairs.map(({ current }) => [current.id, current]));
            body = Array.isArray(body.records) ? { ...body, records: returned.map(row => saved.get(row.id)) } : saved.get(body.id);
        }
        const confirmedPlans = [...new Set([...planIds, ...returned.flatMap(row => linkedPlans(table, row))])];
        for (const planId of confirmedPlans) {
            const { changes, records } = buildPlanChanges(table, pairs, planId);
            if (!records.length) continue;
            const kind = table === 'Sessions' && method === 'POST' ? 'baseline' : 'change';
            await client.query(`INSERT INTO plan_replay_events (plan_id, operation_id, kind, actor_id, actor_name, changes, records)
                VALUES ($1, $2, $3, $4, $5, $6, $7)`, [planId, operationId, kind, actor?.id || null,
                actor?.name?.slice(0, 100) || (actor ? 'A collaborator' : 'Anonymous'), JSON.stringify(changes), JSON.stringify(records)]);
        }
        const reactionsOnly = table === 'Messages' && method === 'PATCH' && entries.every(entry =>
            Object.keys(entry.fields).length === 1 && Object.hasOwn(entry.fields, 'Reactions'));
        if (table === 'Sessions' && method === 'PATCH') {
            const forReader = row => {
                const access = accesses.get(row.id);
                return access?.editor || isOpenPlan(access?.plan) ? row : planRecordForGuest(row);
            };
            body = Array.isArray(body.records) ? { ...body, records: body.records.map(forReader) } : forReader(body);
        }
        const output = reactionsOnly ? { ok: true } : storedResponse(table, body);
        await client.query(`UPDATE plan_replay_operations SET outcome = 'committed', plan_ids = $2, response_status = $3, response_body = $4 WHERE id = $1`,
            [operationId, confirmedPlans, response.status, JSON.stringify(output)]);
        stage = 'history-commit';
        await client.query('COMMIT');
        if (table === 'Tasks' && method !== 'DELETE') await countSavedTasks(new URL(request.url), pairs, actor); // turns in the group garden
        return json(response.status, reactionsOnly ? output : body);
    } catch (error) {
        logWriteFailure(stage, method, table, error);
        return json(error?.status === 404 ? 404 : 503, { error: 'Unable to verify the plan write. Refresh before trying again.' });
    } finally {
        if (client) {
            try { await client.query('ROLLBACK'); } catch {} finally { client.release(); }
        }
    }
}

export default (request) => handlePlanWrite(request);
export const config = { path: '/api/plan-write' };

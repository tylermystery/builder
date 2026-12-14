import jwt from 'jsonwebtoken';
import { createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ConversationConflict, getConversationChanges } from './utils/task-move-conversation.mjs';
import { loadTaskCollaborators, readTaskAssignments, saveTaskAssignments, matchMovedCollaborators } from './utils/task-collaborators.mjs';
import roster from './utils/plan-email-invites.js';

const recordId = /^rec[A-Za-z0-9]{10,20}$/;
const isRecordId = value => typeof value === 'string' && recordId.test(value);
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const messageFields = ['SessionID', 'ParentMessageID', 'Item Link', 'Content'];
let nextAirtableRequest = 0;

export function getUser(request) {
    const authorization = request.headers.get('Authorization') || '';
    if (!authorization.startsWith('Bearer ') || !process.env.JWT_SECRET) return null;
    try {
        const user = jwt.verify(authorization.slice(7), process.env.JWT_SECRET);
        return isRecordId(user?.userId) ? user : null;
    } catch {
        return null;
    }
}

export async function airtable(path, options = {}) {
    const wait = Math.max(0, nextAirtableRequest - Date.now());
    nextAirtableRequest = Date.now() + wait + 250;
    if (wait) await delay(wait);
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}`, {
        ...options,
        headers: {
            Authorization: `Bearer ${process.env.AIRTABLE_PAT}`,
            'Content-Type': 'application/json'
        },
        signal: AbortSignal.timeout(8000)
    });
    if (response.status === 404 && !options.method) return null;
    if (!response.ok) throw Object.assign(new Error('Task storage request failed'), { status: response.status });
    return response.json();
}

async function listRecords(table, formula, fields) {
    const query = new URLSearchParams(formula ? { filterByFormula: formula } : {});
    fields.forEach(field => query.append('fields[]', field));
    const records = [];
    do {
        const page = await airtable(`${table}?${query}`);
        if (!Array.isArray(page?.records)) throw new Error('Task storage query failed');
        records.push(...page.records);
        if (!page.offset) return records;
        query.set('offset', page.offset);
    } while (true);
}

async function getOwnedStore(user) {
    if (!user.isOwner) return null;
    const account = await airtable(`Users/${user.userId}`);
    const storeId = account?.fields?.OwnedStore?.[0];
    if (!isRecordId(storeId)) return null;
    const store = await airtable(`Stores/${storeId}`);
    return store?.fields?.OwnerDashboardID ? storeId : null;
}

export function canEditPlan(plan, userId, storeId, permissions) {
    if (!plan) return false;
    const roles = permissions.filter(row => row.fields?.ProjectId?.includes(plan.id));
    if (roles.length) return roles.every(row => ['owner', 'editor'].includes(String(row.fields.Role || 'editor').toLowerCase()));
    return Boolean(plan.fields?.Collaborators?.includes(userId) || (storeId && plan.fields?.Stores?.includes(storeId)));
}

export async function readTaskPlanAccess(user, planId) {
    const [plan, storeId, permissions] = await Promise.all([
        airtable(`Sessions/${planId}`), getOwnedStore(user),
        listRecords('Collaborator_Permissions', `FIND('${user.userId}', ARRAYJOIN({UserId}))`, ['UserId', 'ProjectId', 'Role'])
    ]);
    return { plan, storeId, permissions: permissions.filter(row => row.fields?.UserId?.includes(user.userId)) };
}

async function getPlanMessages(planId) {
    let records;
    try {
        records = await listRecords('Messages', `FIND('${planId}', {SessionID_Rollup})`, messageFields);
    } catch (error) {
        if (error.status !== 422) throw error;
        records = await listRecords('Messages', null, messageFields);
    }
    return records.filter(record => record.fields?.SessionID?.includes(planId));
}

async function readConversationChanges(messages, options) {
    const checked = new Set();
    const byId = new Map(messages.map(record => [record.id, record]));
    const missing = [...new Set([...options.knownMessageIds,
        ...Object.keys(options.links).filter(id => options.links[id] === options.taskId)])]
        .filter(id => isRecordId(id) && !byId.has(id));
    for (let start = 0; start < missing.length; start += 40) {
        const ids = missing.slice(start, start + 40);
        const records = await listRecords('Messages', `OR(${ids.map(id => `RECORD_ID()='${id}'`).join(',')})`, messageFields);
        for (const record of records) {
            if (ids.includes(record.id) && record.fields?.SessionID?.includes(options.sourcePlanId)) byId.set(record.id, record);
        }
    }
    while (true) {
        const changes = getConversationChanges([...byId.values()], options);
        const toCheck = changes.map(change => change.id).filter(id => isRecordId(id) && !checked.has(id));
        if (!toCheck.length) return changes;
        for (let start = 0; start < toCheck.length; start += 40) {
            const ids = toCheck.slice(start, start + 40);
            const formula = `OR(${ids.map(id => `{ParentMessageID}='${id}'`).join(',')})`;
            const replies = await listRecords('Messages', formula, messageFields);
            for (const reply of replies) if (ids.includes(reply.fields?.ParentMessageID)) byId.set(reply.id, reply);
            ids.forEach(id => checked.add(id));
        }
    }
}

function patchRecord(path, fields) {
    return airtable(path, { method: 'PATCH', body: JSON.stringify({ fields }) });
}

function patchMessages(batch, direction) {
    return airtable('Messages', {
        method: 'PATCH',
        body: JSON.stringify({ records: batch.map(change => ({ id: change.id, fields: change[direction] })) })
    });
}

async function moveTaskAndConversation(task, sourcePlanId, destinationPlanId, changes) {
    const taskPath = `Tasks/${task.id}`;
    const taskFields = { ProjectId: [destinationPlanId], LinkedItem: [] };
    if (!changes.length) return patchRecord(taskPath, taskFields);

    const attempted = [];
    let attemptedTask = false;
    try {
        for (let start = 0; start < changes.length; start += 10) {
            const batch = changes.slice(start, start + 10);
            attempted.push(batch);
            await patchMessages(batch, 'after');
        }
        attemptedTask = true;
        return await patchRecord(taskPath, taskFields);
    } catch (error) {
        if (attemptedTask && (!error.status || error.status >= 500)) {
            const current = await airtable(taskPath).catch(() => null);
            const plans = current?.fields?.ProjectId;
            if (plans?.length !== 1) return null;
            if (plans[0] === destinationPlanId) return current;
            if (plans[0] !== sourcePlanId) return null;
        }
        let restored = true;
        for (const batch of attempted.reverse()) {
            try {
                await patchMessages(batch, 'before');
            } catch {
                restored = false;
            }
        }
        if (!restored) return null;
        throw error;
    }
}

async function sendMoveInvite(actor, plan, { email, role }) {
    const [{ getStore }, { default: inviteModule }] = await Promise.all([import('@netlify/blobs'), import('./utils/send-invite-core.js')]);
    const store = getStore({ name: 'invite-tokens', consistency: 'strong' });
    const response = await inviteModule.sendInvite(store, JSON.stringify({
        sessionId: plan.id, email, role, invitedBy: actor.id, inviterName: actor.name
    }), details => roster.recordSentInvite(actor, details));
    return response.statusCode === 200 && response.body.rosterUpdated !== false;
}

async function handleTaskMove(request, { readAssignments = readTaskAssignments, saveAssignments = saveTaskAssignments,
    loadCollaborators = loadTaskCollaborators, sendInvite = sendMoveInvite }) {
    if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed' });
    const user = getUser(request);
    if (!user) return json(401, { error: 'Sign in to move tasks.' });

    const listing = request.method === 'GET';
    const input = listing ? Object.fromEntries(new URL(request.url).searchParams) : await request.json().catch(() => null);
    const { sourcePlanId, destinationPlanId, taskId } = input || {};
    if (!isRecordId(sourcePlanId) || (!listing && (!isRecordId(taskId) || !isRecordId(destinationPlanId) || sourcePlanId === destinationPlanId))) {
        return json(400, { error: 'Choose a different plan for this task.' });
    }

    try {
        const { plan: source, storeId, permissions } = await readTaskPlanAccess(user, sourcePlanId);
        if (!canEditPlan(source, user.userId, storeId, permissions)) {
            return json(403, { error: 'You need edit access to the original plan.' });
        }

        if (listing) {
            const collaborator = `FIND('${user.userId}', ARRAYJOIN({Collaborators}))`;
            const formula = storeId ? `OR(${collaborator}, FIND('${storeId}', ARRAYJOIN({Stores})))` : collaborator;
            const plans = await listRecords('Sessions', formula, ['Name', 'Collaborators', 'Stores']);
            const knownIds = new Set(plans.map(plan => plan.id));
            const otherIds = new Set(permissions.flatMap(row => row.fields?.ProjectId || [])
                .filter(id => isRecordId(id) && !knownIds.has(id) && id !== sourcePlanId));
            for (const planId of otherIds) {
                const plan = await airtable(`Sessions/${planId}`);
                if (plan) plans.push(plan);
            }
            const destinations = plans.filter(plan => plan.id !== sourcePlanId && canEditPlan(plan, user.userId, storeId, permissions))
                .map(plan => ({ id: plan.id, name: plan.fields?.Name || 'Untitled plan' }))
                .sort((first, second) => first.name.localeCompare(second.name));
            return json(200, { plans: destinations });
        }

        const destination = await airtable(`Sessions/${destinationPlanId}`);
        if (!canEditPlan(destination, user.userId, storeId, permissions)) {
            return json(403, { error: 'You need edit access to the destination plan.' });
        }

        const task = await airtable(`Tasks/${taskId}`);
        const taskPlans = task?.fields?.ProjectId;
        if (taskPlans?.length !== 1 || taskPlans[0] !== sourcePlanId) {
            return json(409, { error: 'This task no longer belongs only to the original plan. Reopen the task and try again.' });
        }
        const refs = await readAssignments(taskId, sourcePlanId);
        const actor = roster.getActor(request);
        let transfer = { keep: [], missing: [] };
        let sourceRoster;
        if (refs.length) {
            sourceRoster = await loadCollaborators(source, actor, airtable);
            transfer = await matchMovedCollaborators(refs, sourceRoster, await loadCollaborators(destination, actor, airtable), destination, airtable);
        }
        const counts = { missing: transfer.missing.length, invitable: transfer.missing.filter(person => person.email).length };
        const fingerprint = createHmac('sha256', process.env.JWT_SECRET).update(JSON.stringify([
            user.userId, sourcePlanId, destinationPlanId, taskId,
            transfer.missing.map(({ ref, email, role }) => [ref, email, role]).sort()
        ])).digest('hex');
        if (input.previewAssignments === true) return json(200, { ...counts, fingerprint, people: transfer.missing.map(({ label, email }) => ({ label, canInvite: Boolean(email) })) });
        if (counts.missing && !['invite', 'remove'].includes(input.assignmentChoice)) {
            return json(409, { ...counts, error: 'Choose what to do with collaborators who are not on the destination plan.' });
        }
        if (input.assignmentChoice === 'invite' && input.assignmentPreview !== fingerprint) {
            return json(409, { error: 'The destination roster changed. Review the collaborator options again.' });
        }
        const knownMessageIds = Array.isArray(input.knownMessageIds) ? input.knownMessageIds.slice(0, 100).filter(isRecordId) : [];
        const sourceData = JSON.parse(source.fields?.['Items with Variations'] || '{}');
        const links = sourceData?.eventDetails?._commentTaskLinks || {};
        const messages = await getPlanMessages(sourcePlanId);
        const changes = await readConversationChanges(messages, { links, taskId, sourcePlanId, destinationPlanId, knownMessageIds });
        if (input.assignmentChoice === 'invite' && counts.invitable) {
            const recipients = new Map(transfer.missing.filter(person => person.email).map(person => [person.email, person]));
            for (const person of recipients.values()) {
                if (!await sendInvite(actor, destination, person)) {
                    return json(502, { error: 'Not all invitations could be saved. The task was not moved. You can retry or move without the missing collaborators.' });
                }
            }
            transfer = await matchMovedCollaborators(refs, sourceRoster, await loadCollaborators(destination, actor, airtable), destination, airtable);
            if (transfer.missing.some(person => person.email)) {
                return json(409, { error: 'The destination roster could not confirm every invitation. The task was not moved.' });
            }
        }
        await saveAssignments(taskId, destinationPlanId, transfer.keep);
        let moved;
        try {
            moved = await moveTaskAndConversation(task, sourcePlanId, destinationPlanId, changes);
        } catch (error) {
            if (refs.length) await saveAssignments(taskId, destinationPlanId, []).catch(() => {});
            throw error;
        }
        if (!moved) {
            return json(502, { error: 'The move could not be verified. Reload both plans before trying again.' });
        }
        if (refs.length) await saveAssignments(taskId, sourcePlanId, []).catch(() => {});
        return json(200, { task: moved, movedMessageIds: changes.map(change => change.id) });
    } catch (error) {
        if (error instanceof ConversationConflict) return json(409, { error: error.message });
        return json(502, { error: 'Task storage is unavailable. Please try again.' });
    }
}

export function createTaskMoveHandler(dependencies = {}) {
    return request => handleTaskMove(request, dependencies);
}

export default createTaskMoveHandler();

export const config = { path: '/api/task-move' };

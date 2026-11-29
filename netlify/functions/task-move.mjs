import jwt from 'jsonwebtoken';

const recordId = /^rec[A-Za-z0-9]{10,20}$/;
const isRecordId = value => typeof value === 'string' && recordId.test(value);
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

function getUser(request) {
    const authorization = request.headers.get('Authorization') || '';
    if (!authorization.startsWith('Bearer ') || !process.env.JWT_SECRET) return null;
    try {
        const user = jwt.verify(authorization.slice(7), process.env.JWT_SECRET);
        return isRecordId(user?.userId) ? user : null;
    } catch {
        return null;
    }
}

async function airtable(path, options = {}) {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}`, {
        ...options,
        headers: {
            Authorization: `Bearer ${process.env.AIRTABLE_PAT}`,
            'Content-Type': 'application/json'
        },
        signal: AbortSignal.timeout(8000)
    });
    if (response.status === 404 && !options.method) return null;
    if (!response.ok) throw new Error('Task storage request failed');
    return response.json();
}

async function listRecords(table, formula, fields) {
    const query = new URLSearchParams({ filterByFormula: formula });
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

function canEditPlan(plan, userId, storeId, permissions) {
    if (!plan) return false;
    const roles = permissions.filter(row => row.fields?.ProjectId?.includes(plan.id));
    if (roles.length) return roles.every(row => ['owner', 'editor'].includes(String(row.fields.Role || 'editor').toLowerCase()));
    return Boolean(plan.fields?.Collaborators?.includes(userId) || (storeId && plan.fields?.Stores?.includes(storeId)));
}

export default async function handler(request) {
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
        const [source, storeId, permissionRows] = await Promise.all([
            airtable(`Sessions/${sourcePlanId}`),
            getOwnedStore(user),
            listRecords('Collaborator_Permissions', `FIND('${user.userId}', ARRAYJOIN({UserId}))`, ['UserId', 'ProjectId', 'Role'])
        ]);
        const permissions = permissionRows.filter(row => row.fields?.UserId?.includes(user.userId));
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
        const moved = await airtable(`Tasks/${taskId}`, {
            method: 'PATCH',
            body: JSON.stringify({ fields: { ProjectId: [destinationPlanId], LinkedItem: [] } })
        });
        return json(200, { task: moved });
    } catch {
        return json(502, { error: 'Task storage is unavailable. Please try again.' });
    }
}

export const config = { path: '/api/task-move' };

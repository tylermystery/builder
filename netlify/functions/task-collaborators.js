import { airtable, canEditPlan, readTaskPlanAccess } from './task-move.js';
import { loadTaskCollaborators, readAssignmentMap, readTaskAssignments, resolveAssignmentRefs, saveTaskAssignments } from './utils/task-collaborators.mjs';
import roster from './utils/plan-email-invites.mjs';
import { getDatabase } from '@netlify/database';
import { appendPlanRecords } from './utils/plan-replay.mjs';
import { withPlanHistory } from './plan-write.mjs';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

export default async req => {
    if (!['GET', 'PUT'].includes(req.method)) return json(405, { error: 'Method not allowed.' });
    const actor = roster.getActor(req);
    if (!actor) return json(401, { error: 'Sign in to load task collaborators.' });
    const writing = req.method === 'PUT';
    const data = writing ? await req.json().catch(() => null) : Object.fromEntries(new URL(req.url).searchParams);
    if (!roster.isRecordId(data?.planId) || (writing && (!roster.isRecordId(data.taskId) || !Array.isArray(data.refs) || data.refs.length > 100 || data.refs.some(ref => typeof ref !== 'string')))) {
        return json(400, { error: 'Invalid task or collaborators.' });
    }

    try {
        const { plan, storeId, permissions } = await readTaskPlanAccess({ ...actor, userId: actor.id }, data.planId);
        const canEdit = canEditPlan(plan, actor.id, storeId, permissions);
        if (!plan || (writing ? !canEdit : !canEdit && !plan.fields?.Collaborators?.includes(actor.id))) {
            return json(403, { error: 'You do not have access to these task collaborators.' });
        }
        const options = await loadTaskCollaborators(plan, actor, airtable);
        if (!writing) {
            const assignments = await readAssignmentMap(data.planId);
            return json(200, { options: options.map(({ key, alias, label, status }) => ({ key, alias, label, status })), assignments });
        }

        const task = await airtable(`Tasks/${data.taskId}`);
        if (!task?.fields?.ProjectId?.includes(data.planId)) return json(409, { error: 'This task is no longer on this plan.' });
        return await withPlanHistory(getDatabase().pool, plan, async client => {
            const previous = await readTaskAssignments(data.taskId, data.planId, client);
            const refs = resolveAssignmentRefs(data.refs, previous, options);
            if (!refs) return json(400, { error: 'An assignee is no longer on the roster. Reopen the task and try again.' });
            if (JSON.stringify(previous) !== JSON.stringify(refs)) {
                await saveTaskAssignments(data.taskId, data.planId, refs, client);
                const id = data.taskId;
                const record = assignees => assignees.length ? { id, fields: { id, assignees } } : null;
                await appendPlanRecords(client, data.planId, actor, [{ type: 'task', text: 'Changed a task’s assignees', itemId: task.fields?.LinkedItem?.[0] }],
                    [{ table: 'TaskAssignments', id, before: record(previous), after: record(refs) }]);
            }
            return json(200, { refs });
        });
    } catch {
        return json(502, { error: 'Task collaborators are temporarily unavailable.' });
    }
};

export const config = { path: '/api/task-collaborators' };

import { getDatabase } from '@netlify/database';
import { appendPlanRecords } from './utils/plan-replay.mjs';
import { withPlanHistory } from './plan-write.mjs';
import { airtable, canEditPlan, getUser, readTaskPlanAccess } from './task-move.js';
import { isRecordId } from './utils/plan-packages.mjs';
import { readTaskDueTimes } from './utils/task-due-times.mjs';
import { readTaskItemLinks } from './utils/task-item-links.mjs';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export function createTaskArchivesHandler({ getPool = () => getDatabase().pool, authenticate = getUser,
    readTask = id => airtable(`Tasks/${id}`), readAccess = readTaskPlanAccess } = {}) {
    return async request => {
        try {
            if (request.method === 'GET') {
                const params = new URL(request.url).searchParams;
                const ids = params.getAll('taskId');
                if (!ids.length || ids.length > 80 || !ids.every(isRecordId)) return json(400, { error: 'Invalid task list.' });
                const pool = getPool();
                const { rows } = await pool.query('SELECT task_id FROM task_archives WHERE task_id = ANY($1::text[])', [ids]);
                const more = params.get('includeItemLinks') === '1' ? await Promise.all([readTaskItemLinks(pool, ids), readTaskDueTimes(pool, ids)]) : [];
                const [itemLinks, dueTimes] = more.map(found => Object.fromEntries(found));
                return json(200, { archived: rows.map(row => row.task_id), itemLinks, dueTimes });
            }
            if (request.method !== 'PUT') return json(405, { error: 'Method not allowed.' });
            const user = authenticate(request);
            if (!user) return json(401, { error: 'Sign in to archive or restore tasks.' });
            const data = await request.json().catch(() => null);
            if (!isRecordId(data?.taskId) || !isRecordId(data?.planId) || typeof data?.archived !== 'boolean') {
                return json(400, { error: 'Invalid archive request.' });
            }
            const { taskId, planId, archived } = data;
            const task = await readTask(taskId);
            if (!task?.fields?.ProjectId?.includes(planId)) return json(404, { error: 'Task not found in this plan.' });
            const { plan, storeId, permissions } = await readAccess(user, planId);
            if (!canEditPlan(plan, user.userId, storeId, permissions)) return json(403, { error: 'You do not have permission to change this task.' });
            const pool = getPool();
            const save = async client => {
                const result = await client.query(archived
                    ? 'INSERT INTO task_archives (task_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING task_id'
                    : 'DELETE FROM task_archives WHERE task_id = $1 RETURNING task_id', [taskId]);
                if (!result.rows.length) return;
                const record = { id: taskId, fields: { id: taskId } };
                await appendPlanRecords(client, planId, user, [{ type: 'task', text: archived ? 'Archived a task' : 'Restored a task', itemId: task.fields?.LinkedItem?.[0] }],
                    [{ table: 'TaskArchives', id: taskId, before: archived ? null : record, after: archived ? record : null }]);
            };
            await (pool.connect ? withPlanHistory(pool, plan, save) : save(pool));
            return json(200, { archived });
        } catch (error) {
            console.error('task-archives failed:', error?.message || error);
            return json(503, { error: 'Task archives are temporarily unavailable.' });
        }
    };
}

export default createTaskArchivesHandler();
export const config = { path: '/api/task-archives' };

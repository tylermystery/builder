import { getDatabase } from '@netlify/database';
import { airtable, canEditPlan, getUser, readTaskPlanAccess } from './task-move.js';
import { isRecordId } from './utils/plan-packages.mjs';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export function createTaskArchivesHandler({ getPool = () => getDatabase().pool, authenticate = getUser,
    readTask = id => airtable(`Tasks/${id}`), readAccess = readTaskPlanAccess } = {}) {
    return async request => {
        try {
            if (request.method === 'GET') {
                const ids = new URL(request.url).searchParams.getAll('taskId');
                if (!ids.length || ids.length > 80 || !ids.every(isRecordId)) return json(400, { error: 'Invalid task list.' });
                const { rows } = await getPool().query('SELECT task_id FROM task_archives WHERE task_id = ANY($1::text[])', [ids]);
                return json(200, { archived: rows.map(row => row.task_id) });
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
            await getPool().query(archived
                ? 'INSERT INTO task_archives (task_id) VALUES ($1) ON CONFLICT DO NOTHING'
                : 'DELETE FROM task_archives WHERE task_id = $1', [taskId]);
            return json(200, { archived });
        } catch {
            return json(503, { error: 'Task archives are temporarily unavailable.' });
        }
    };
}

export default createTaskArchivesHandler();
export const config = { path: '/api/task-archives' };

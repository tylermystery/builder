// The optional time of a task's due date (utils/dueTime.mjs). Airtable has no field for it, so it is kept here
// and put on the task as `DueTime` wherever tasks are read or saved. The date is kept along with it, so that
// reminders (task-reminders.mjs) find what is due soon without reading every task.
import { dueOf } from '../../../utils/dueTime.mjs';

export async function readTaskDueTimes(client, taskIds) {
    if (!taskIds.length) return new Map();
    const { rows } = await client.query('SELECT task_id, due_time FROM task_due_times WHERE task_id = ANY($1::text[])', [taskIds]);
    return new Map(rows.map(row => [row.task_id, row.due_time]));
}

/** The task with its time. Without a date it has none. */
export function applyTaskDueTime(task, time) {
    if (!time || !task?.fields) return task;
    const timed = { ...task, fields: { ...task.fields, DueTime: time } };
    return dueOf(timed).time ? timed : task;
}

/** Keeps what the task, as it is now, says. Gone without a date or a time. */
export function saveTaskDueTime(client, taskId, task) {
    const { date, time } = dueOf(task);
    return time
        ? client.query(`INSERT INTO task_due_times (task_id, due_date, due_time) VALUES ($1, $2, $3)
            ON CONFLICT (task_id) DO UPDATE SET due_date = EXCLUDED.due_date, due_time = EXCLUDED.due_time`, [taskId, date, time])
        : client.query('DELETE FROM task_due_times WHERE task_id = $1', [taskId]);
}

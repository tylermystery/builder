export async function readTaskItemLinks(client, taskIds) {
    if (!taskIds.length) return new Map();
    const { rows } = await client.query('SELECT task_id, item_id FROM task_plan_item_links WHERE task_id = ANY($1::text[])', [taskIds]);
    return new Map(rows.map(({ task_id, item_id }) => [task_id, item_id]));
}

export function applyTaskItemLink(task, itemId) {
    return itemId && task?.fields ? { ...task, fields: { ...task.fields, LinkedItem: [itemId] } } : task;
}

export function saveTaskItemLink(client, taskId, itemId) {
    return itemId
        ? client.query(`INSERT INTO task_plan_item_links (task_id, item_id) VALUES ($1, $2)
            ON CONFLICT (task_id) DO UPDATE SET item_id = EXCLUDED.item_id`, [taskId, itemId])
        : client.query('DELETE FROM task_plan_item_links WHERE task_id = $1', [taskId]);
}

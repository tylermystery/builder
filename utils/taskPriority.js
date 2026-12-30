// A task's priority, saved as lowercase text (voice commands write the same values).
export const TASK_PRIORITIES = [
    { id: 'high', label: 'High', icon: '🔴' },
    { id: 'medium', label: 'Medium', icon: '🟠' },
    { id: 'low', label: 'Low', icon: '🔵' }
];

/** The task's priority, or null. */
export function taskPriority(task) {
    const saved = String(task?.fields?.Priority || '').trim().toLowerCase();
    return TASK_PRIORITIES.find(priority => priority.id === saved) || null;
}

/** Sort order: high first, no priority last. */
export function priorityRank(task) {
    const at = TASK_PRIORITIES.indexOf(taskPriority(task));
    return at < 0 ? TASK_PRIORITIES.length : at;
}

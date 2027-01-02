// A task's priority, saved as lowercase text (voice commands write the same values).
export const TASK_PRIORITIES = [
    { id: 'high', label: 'High', icon: '🔴' },
    { id: 'medium', label: 'Medium', icon: '🟠' },
    { id: 'low', label: 'Low', icon: '🔵' }
];
/** A task nobody has decided about. It isn't last: that would say it matters less than what was decided to be low. */
export const NOT_PRIORITIZED = { id: null, label: 'Not prioritized', icon: '⚪' };
/** Every choice, in the order tasks are listed in. */
export const PRIORITY_ORDER = [TASK_PRIORITIES[0], TASK_PRIORITIES[1], NOT_PRIORITIZED, TASK_PRIORITIES[2]];

/** The task's priority, or null. */
export function taskPriority(task) {
    const saved = String(task?.fields?.Priority || '').trim().toLowerCase();
    return TASK_PRIORITIES.find(priority => priority.id === saved) || null;
}

/** Sort order: high, medium, not prioritized, low. */
export function priorityRank(task) {
    return PRIORITY_ORDER.indexOf(taskPriority(task) || NOT_PRIORITIZED);
}

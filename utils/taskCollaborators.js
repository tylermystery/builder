import { state } from '../state.js';
import { upsertProjectTask } from './projectTasks.js';

const cache = new Map();
const requests = new Map();
const scope = () => state.session.user?.isAuthenticated ? state.session.user.id : null;
let generation = 0;

async function request(planId, options) {
    const token = scope() && localStorage.getItem('jwt');
    if (!token) throw new Error('Sign in to assign plan collaborators.');
    const response = await fetch(`/api/task-collaborators?${new URLSearchParams({ planId })}`, {
        ...options, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || 'Unable to load task collaborators.');
    return data;
}

export function loadTaskCollaborators(planId, { force = false } = {}) {
    const userId = scope();
    if (!userId || !planId) return Promise.resolve(null);
    const key = `${userId}:${planId}`;
    if (requests.has(key)) return requests.get(key);
    if (!force && cache.has(key)) return Promise.resolve(cache.get(key));
    const requestedGeneration = generation;
    const pending = request(planId).then(data => {
        if (scope() !== userId || requestedGeneration !== generation) return null;
        cache.set(key, data);
        return data;
    }).finally(() => { if (requests.get(key) === pending) requests.delete(key); });
    requests.set(key, pending);
    return pending;
}

const recordPattern = /^rec[A-Za-z0-9]{10,20}$/;
const assigneeIds = task => (Array.isArray(task?.fields?.Assignee) ? task.fields.Assignee : [])
    .filter(id => typeof id === 'string' && recordPattern.test(id));

// Assigned plan members live on the task itself (Airtable), so they're shared by every deploy;
// people with a pending invitation are kept next to their invitations.
export function taskAssignmentRefs(planId, taskId) {
    const data = cache.get(`${scope()}:${planId}`);
    const options = data?.options || [];
    const users = assigneeIds(state.tasks.all.get(taskId)).map(id => {
        const ref = `user:${id}`;
        return options.find(option => option.alias === ref || option.key === ref)?.key || ref;
    });
    const pending = (data?.assignments?.[taskId] || []).filter(ref => ref.startsWith('invite:') && !users.includes(ref));
    return [...new Set([...users, ...pending])];
}

export async function saveTaskCollaborators(planId, taskId, refs) {
    const userId = scope();
    const result = await request(planId, { method: 'PUT', body: JSON.stringify({ planId, taskId, refs }) });
    const data = cache.get(`${userId}:${planId}`);
    if (data && scope() === userId) data.assignments[taskId] = result.pending || [];
    const task = state.tasks.all.get(taskId);
    if (task && Array.isArray(result.assignee)) {
        const assigned = { ...task, fields: { ...task.fields, Assignee: result.assignee } };
        upsertProjectTask(assigned);
        globalThis.dispatchEvent?.(new CustomEvent('plan-live-change', { detail: { type: 'task', task: assigned } }));
    }
    document.dispatchEvent(new CustomEvent('task-collaborators-changed', { detail: { planId } }));
    return result.refs;
}

export function getTaskCollaboratorLabels(planId, taskId) {
    const data = cache.get(`${scope()}:${planId}`);
    if (!data) return [];
    return taskAssignmentRefs(planId, taskId).map(ref => {
        const option = data.options.find(person => person.key === ref || person.alias === ref);
        if (!option) return 'Collaborator';
        if (option.status === 'invited') return 'Invited collaborator';
        if (option.status === 'expired') return 'Expired invitation';
        return option.label;
    });
}

function clearTaskCollaboratorCache() {
    generation++;
    cache.clear();
    requests.clear();
}

globalThis.document?.addEventListener('userLoggedOut', clearTaskCollaboratorCache);
globalThis.document?.addEventListener('userLoggedIn', clearTaskCollaboratorCache);

import { getDatabase } from '@netlify/database';
import inviteRoster from './plan-email-invites.mjs';
import { sharedPlanPeople } from './shared-plan-people.mjs';

const pool = () => getDatabase().pool;
const inviteKey = id => `invite:${id}`;
const userKey = id => `user:${id}`;

export async function loadTaskCollaborators(plan, actor, airtable) {
    if (!plan) return [];
    const team = inviteRoster.getPlanTeam(plan);
    const members = new Set(team.members);
    const invites = await inviteRoster.readInviteRoster(plan.id, actor, { loadTeam: async () => team, includeJoinedEmail: true });
    let profiles;
    try { profiles = JSON.parse(plan.fields?.['Items with Variations'] || '{}')?.userProfiles; } catch { profiles = {}; }
    const joinedInvites = new Map(invites.filter(invite => invite.status === 'joined').map(invite => [invite.userId, invite]));
    const options = invites.filter(invite => invite.status === 'invited' || invite.status === 'expired').map(invite => ({
        key: inviteKey(invite.id), label: invite.email, status: invite.status, email: invite.email, role: invite.role
    }));
    for (const id of members) {
        const invite = joinedInvites.get(id);
        const label = invite?.name || profiles?.[id] || (id === actor.id ? actor.name : '');
        if (!label) continue;
        options.push({ key: invite ? inviteKey(invite.id) : userKey(id), alias: userKey(id), label, status: 'joined', userId: id, email: invite?.email, role: invite?.role });
    }
    const unknown = [...members].filter(id => !options.some(option => option.userId === id));
    for (let start = 0; start < unknown.length; start += 40) {
        const ids = unknown.slice(start, start + 40);
        const query = new URLSearchParams({ filterByFormula: `OR(${ids.map(id => `RECORD_ID()='${id}'`).join(',')})`, 'fields[]': 'Name' });
        const data = await airtable(`Users?${query}`);
        for (const account of data?.records || []) {
            if (!ids.includes(account.id)) continue;
            const invite = joinedInvites.get(account.id);
            options.push({ key: invite ? inviteKey(invite.id) : userKey(account.id), alias: userKey(account.id),
                label: account.fields?.Name || 'Collaborator', status: 'joined', userId: account.id, email: invite?.email, role: invite?.role });
        }
    }
    return options;
}

export async function readAssignmentMap(planId, database = pool()) {
    const result = await database.query('SELECT task_id, assignees FROM task_collaborator_assignments WHERE plan_id = $1', [planId]);
    return Object.fromEntries(result.rows.map(row => [row.task_id, row.assignees]));
}

export async function readTaskAssignments(taskId, planId, database = pool()) {
    const result = await database.query('SELECT assignees FROM task_collaborator_assignments WHERE task_id = $1 AND plan_id = $2', [taskId, planId]);
    return result.rows[0]?.assignees || [];
}

export async function saveTaskAssignments(taskId, planId, refs, database = pool(), people = sharedPlanPeople) {
    await people.put(planId, 'assignments', taskId, { refs }, database); // the shared record counts, so it goes first
    if (!refs.length) {
        await database.query('DELETE FROM task_collaborator_assignments WHERE task_id = $1 AND plan_id = $2', [taskId, planId]);
        return;
    }
    await database.query(`INSERT INTO task_collaborator_assignments (task_id, plan_id, assignees) VALUES ($1, $2, $3)
        ON CONFLICT (task_id, plan_id) DO UPDATE SET assignees = EXCLUDED.assignees`, [taskId, planId, refs]);
}

export function resolveAssignmentRefs(refs, previous, options) {
    const available = new Map(options.filter(option => option.status !== 'expired').flatMap(option =>
        [[option.key, option.key], ...(option.alias ? [[option.alias, option.key]] : [])]));
    const next = refs.map(ref => available.get(ref) || (previous.includes(ref) ? ref : null));
    if (next.includes(null)) return null;
    return [...new Set(next)];
}

export async function matchMovedCollaborators(refs, source, destination, destinationPlan, airtable) {
    const keep = new Set();
    const missing = [];
    for (const ref of refs) {
        const person = source.find(option => option.key === ref || option.alias === ref);
        const userId = person?.userId || (ref.startsWith('user:') ? ref.slice(5) : null);
        if (userId && destinationPlan.fields?.Collaborators?.includes(userId)) {
            keep.add(destination.find(option => option.userId === userId)?.key || userKey(userId));
            continue;
        }
        let email = person?.email;
        if (!email && person?.userId) {
            const account = await airtable(`Users/${person.userId}`);
            email = account?.fields?.Email;
        }
        email = typeof email === 'string' ? email.trim().toLowerCase() : '';
        const match = email && destination.find(option => option.status !== 'expired' && option.email === email);
        if (match) {
            keep.add(match.key);
            continue;
        }
        if (!userId && email && destinationPlan.fields?.Collaborators?.length) {
            const value = email.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            const query = new URLSearchParams({ filterByFormula: `LOWER(TRIM({Email}))='${value}'`, 'fields[]': 'Name' });
            const accounts = await airtable(`Users?${query}`);
            const joined = accounts?.records?.find(account => destinationPlan.fields.Collaborators.includes(account.id));
            if (joined) {
                keep.add(destination.find(option => option.userId === joined.id)?.key || userKey(joined.id));
                continue;
            }
        }
        missing.push({ ref, label: person?.label || 'Unavailable collaborator', email, role: person?.role || 'editor' });
    }
    return { keep: [...keep], missing };
}

// ---- Where assignments live ----
// Plan members assigned to a task are stored on the task itself, in its Airtable
// `Assignee` field (linked Users), so every deploy sees the same assignees.
// Assignments to someone with a pending invitation stay in this database next to
// the invitation itself, and move onto the task once that person has joined.
const recordPattern = /^rec[A-Za-z0-9]{10,20}$/;

export function taskAssigneeIds(task) {
    const value = task?.fields?.Assignee;
    return Array.isArray(value) ? value.filter(id => typeof id === 'string' && recordPattern.test(id)) : [];
}

/** All of a task's assignment refs: its Airtable assignees plus pending-invite refs. */
export function combineAssignmentRefs(task, storedRefs = [], roster = []) {
    const users = taskAssigneeIds(task).map(id => roster.find(option => option.alias === userKey(id) || option.key === userKey(id))?.key || userKey(id));
    const pending = storedRefs.filter(ref => typeof ref === 'string' && ref.startsWith('invite:') && !users.includes(ref));
    return [...new Set([...users, ...pending])];
}

/** Split refs into Airtable assignees (plan members) and pending-invite refs kept here. */
export function splitAssignmentRefs(refs, roster = []) {
    const userIds = [];
    const pending = [];
    for (const ref of refs) {
        const person = roster.find(option => option.key === ref || option.alias === ref);
        const userId = person?.status === 'joined' && person.userId ? person.userId
            : ref.startsWith('user:') ? ref.slice(5) : null;
        if (userId && recordPattern.test(userId)) { if (!userIds.includes(userId)) userIds.push(userId); }
        else if (ref.startsWith('invite:')) pending.push(ref);
    }
    return { userIds, pending };
}

export const sameIds = (first, second) => first.length === second.length && first.every(id => second.includes(id));

// POST /api/plan-access { sessionId, action? }: what the visitor may do on a plan.
//
//   (no action)                   role and who is a guest, and for collaborators what guests can see
//   share    { ids, shared }      show chats/tasks to guests, or make them private again (collaborators)
//   set-role { userId, guest }    make someone a guest or a collaborator (owners)
import roster from './utils/plan-email-invites.mjs';
import { acceptEditorInvite, addGuests, openPool, readGuestIds, readPlan, readPlanRole, readSharedIds, setShared } from './utils/plan-guests.mjs';

const { getActor, getPlanTeam, isRecordId } = roster;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

export function createPlanAccessHandler({ getPool = openPool, load = readPlan, readRole = readPlanRole } = {}) {
    return async request => {
        if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
        const actor = getActor(request);
        const { sessionId, action, ids, shared, userId, guest } = await request.json().catch(() => null) || {};
        if (!isRecordId(sessionId)) return json(400, { error: 'Invalid plan.' });
        try {
            const pool = await getPool();
            const plan = await load(sessionId);
            if (!plan) return json(404, { error: 'This plan is no longer available.' });
            if (!action && actor) await acceptEditorInvite(sessionId, actor, pool);
            const role = await readRole(actor, plan, { pool });
            const collaborator = role === 'owner' || role === 'editor';
            const { members, creatorId, owners } = getPlanTeam(plan);
            // Older plans have no recorded owner; there, collaborators manage it together.
            const canManage = role === 'owner' || (role === 'editor' && !creatorId && !owners.length);

            if (action === 'share') {
                if (!collaborator) return json(403, { error: 'Only collaborators can share this with guests.' });
                if (!Array.isArray(ids) || !ids.length || ids.length > 50 || !ids.every(isRecordId) || typeof shared !== 'boolean') return json(400, { error: 'Invalid request.' });
                await setShared(sessionId, ids, shared, actor.id, pool);
            } else if (action === 'set-role') {
                if (!canManage) return json(403, { error: 'Only the plan’s owner can change roles.' });
                if (!members.includes(userId) || typeof guest !== 'boolean') return json(400, { error: 'This person is not on the plan.' });
                if (guest && (userId === creatorId || owners.includes(userId))) return json(400, { error: 'An owner can’t be a guest. Remove their owner role first.' });
                if (guest) await addGuests(sessionId, [userId], pool, { lock: true });
                else await pool.query('DELETE FROM plan_guests WHERE plan_id = $1 AND user_id = $2', [sessionId, userId]);
            } else if (action) return json(400, { error: 'Invalid request.' });

            if (role === 'open') return json(200, { role });
            const guests = await readGuestIds(sessionId, pool);
            if (!collaborator) return json(200, { role, guests, members });
            return json(200, { role, canManage, guests, members, shared: [...await readSharedIds(sessionId, pool)] });
        } catch (error) {
            console.error('plan-access failed:', error?.message || error);
            return json(503, { error: 'Plan access is temporarily unavailable.' });
        }
    };
}

export default createPlanAccessHandler();
export const config = { path: '/api/plan-access' };

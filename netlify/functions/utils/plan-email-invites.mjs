import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

async function openPool() {
    const { getDatabase } = await import('@netlify/database');
    return getDatabase().pool;
}

const isRecordId = value => typeof value === 'string' && /^rec[A-Za-z0-9]{10,20}$/.test(value);
const normalizeEmail = value => typeof value === 'string' ? value.trim().toLowerCase() : '';

function getActor(req) {
    const header = req.headers.get('authorization') || '';
    if (!header.startsWith('Bearer ') || !process.env.JWT_SECRET) return null;
    try {
        const claims = jwt.verify(header.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] });
        if (!isRecordId(claims?.userId)) return null;
        return { id: claims.userId, email: normalizeEmail(claims.email), name: typeof claims.name === 'string' ? claims.name : '', isOwner: claims.isOwner === true };
    } catch {
        return null;
    }
}

function getPlanTeam(session) {
    const fields = session?.fields || {};
    const members = Array.isArray(fields.Collaborators) ? fields.Collaborators.filter(isRecordId) : [];
    let activity;
    try {
        activity = JSON.parse(fields['Items with Variations'] || '{}')?.planActivity;
    } catch {
        return { members, creatorId: null, owners: [] };
    }
    const creatorId = activity?.createdBy || (!activity ? members[0] : null);
    const owners = Array.isArray(activity?.owners) ? activity.owners.filter(isRecordId) : [];
    return { members, creatorId: isRecordId(creatorId) ? creatorId : null, owners };
}

async function canReadTeamInvites(pool, sessionId, team, actor) {
    if (!team.members.includes(actor.id)) return false;
    const result = await pool.query(`SELECT 1 FROM plan_email_invite_owners WHERE session_id = $1 AND user_id = $2
        UNION ALL SELECT 1 FROM plan_email_invites WHERE session_id = $1 AND joined_user_id = $2 AND team_invite
        LIMIT 1`, [sessionId, actor.id]);
    return result.rows.length > 0 || (Array.isArray(team.owners) && team.owners.includes(actor.id));
}

async function recordSentInvite(actor, { sessionId, session, email, role, expiresAt }, pool) {
    pool ??= await openPool();
    const team = getPlanTeam(session);
    if (actor && (team.creatorId === actor.id || (Array.isArray(team.owners) && team.owners.includes(actor.id))) && team.members.includes(actor.id)) {
        await pool.query(`INSERT INTO plan_email_invite_owners (session_id, user_id)
            VALUES ($1, $2) ON CONFLICT (session_id) DO NOTHING`, [sessionId, actor.id]);
    }
    const isTeamInvite = actor ? await canReadTeamInvites(pool, sessionId, team, actor) : false;
    await pool.query(`INSERT INTO plan_email_invites (id, session_id, email, role, inviter_id, team_invite, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (session_id, email) DO UPDATE SET role = EXCLUDED.role, inviter_id = EXCLUDED.inviter_id,
            team_invite = EXCLUDED.team_invite, sent_at = now(), expires_at = EXCLUDED.expires_at
        WHERE EXCLUDED.team_invite OR (NOT plan_email_invites.team_invite
            AND plan_email_invites.inviter_id IS NOT DISTINCT FROM EXCLUDED.inviter_id)`,
    [randomUUID(), sessionId, normalizeEmail(email), role, actor?.id || null, isTeamInvite, expiresAt]);
}

async function loadPlanTeam(sessionId) {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/Sessions/${sessionId}`, {
        headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` }
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error('Could not read plan team');
    return getPlanTeam(await response.json());
}

async function readInviteRoster(sessionId, actor, { pool, loadTeam = loadPlanTeam, includeJoinedEmail = false } = {}) {
    pool ??= await openPool();
    const existing = await pool.query('SELECT 1 FROM plan_email_invites WHERE session_id = $1 LIMIT 1', [sessionId]);
    if (!existing.rows.length) return [];
    const team = await loadTeam(sessionId);
    if (!team?.members.includes(actor.id)) return [];

    if (actor.email) {
        await pool.query(`UPDATE plan_email_invites SET joined_user_id = $3, joined_name = $4
            WHERE session_id = $1 AND email = $2 AND joined_user_id IS NULL AND expires_at > now()`,
        [sessionId, actor.email, actor.id, actor.name || null]);
    }

    const isTeamMember = await canReadTeamInvites(pool, sessionId, team, actor);
    const result = await pool.query(`SELECT id, email, role, expires_at, joined_user_id, joined_name
        FROM plan_email_invites WHERE session_id = $1 AND (($2 AND team_invite) OR inviter_id = $3)
        ORDER BY sent_at, id`, [sessionId, isTeamMember, actor.id]);
    return result.rows.filter(row => !row.joined_user_id || team.members.includes(row.joined_user_id)).map(row => ({
        id: row.id,
        email: row.joined_user_id && !includeJoinedEmail ? undefined : row.email,
        role: row.role,
        status: row.joined_user_id ? 'joined' : new Date(row.expires_at) <= new Date() ? 'expired' : 'invited',
        userId: row.joined_user_id,
        name: row.joined_name
    }));
}

async function deletePlanInvite(sessionId, inviteId, actor, { pool, loadTeam = loadPlanTeam } = {}) {
    pool ??= await openPool();
    const team = await loadTeam(sessionId);
    if (!team) return { success: false, status: 404, error: 'Plan not found.' };

    const isOwner = team.creatorId === actor.id ||
        (Array.isArray(team.owners) && team.owners.includes(actor.id)) ||
        (await canReadTeamInvites(pool, sessionId, team, actor));

    const inviteRes = await pool.query(
        'SELECT id, inviter_id, joined_user_id FROM plan_email_invites WHERE session_id = $1 AND id = $2',
        [sessionId, inviteId]
    );
    if (!inviteRes.rows.length) return { success: false, status: 404, error: 'Invitation not found.' };
    const invite = inviteRes.rows[0];

    const canDelete = isOwner || invite.inviter_id === actor.id;
    if (!canDelete) return { success: false, status: 403, error: 'Only plan owners or the inviter can remove invitations.' };

    await pool.query('DELETE FROM plan_email_invites WHERE session_id = $1 AND id = $2', [sessionId, inviteId]);
    return { success: true };
}

export default { getActor, isRecordId, getPlanTeam, recordSentInvite, readInviteRoster, deletePlanInvite };

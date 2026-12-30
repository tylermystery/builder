// Who is a guest on a plan, and which chats and tasks guests can see.
//
//   owner / editor  see and change everything
//   guest           sees the plan and what is shared with guests; may react, comment, RSVP
//   open            nobody has signed in to this plan yet, so whoever has the link works on it
//
// Guests are the people in plan_guests, plus anyone who only has the plan's link.
// Each release has its own copy of these tables; shared-plan-people.mjs keeps them the same.
import invites from './plan-email-invites.mjs';
import { sharedPlanPeople } from './shared-plan-people.mjs';

export { connectSharedPeople } from './shared-plan-people.mjs';

const { getPlanTeam, isRecordId } = invites;

export async function openPool() {
    const { getDatabase } = await import('@netlify/database');
    return getDatabase().pool;
}

async function airtableRecord(path) {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}`, {
        headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` }, signal: AbortSignal.timeout(8000)
    });
    if (response.status === 404) return null;
    if (!response.ok) throw Object.assign(new Error('Could not read plan access'), { status: response.status });
    return response.json();
}

export const isOpenPlan = plan => {
    const { members, creatorId } = getPlanTeam(plan);
    return !members.length && !creatorId;
};

/** Plans where this person is a guest, in the shape of role records the access checks already use. */
export async function guestRoleRecords(userId, pool, people = sharedPlanPeople) {
    const plans = await people.guestPlans(userId, pool || await openPool());
    return plans.map(planId => ({ fields: { ProjectId: [planId], UserId: [userId], Role: 'Viewer' } }));
}

export async function readGuestIds(planId, pool, people = sharedPlanPeople) {
    pool ||= await openPool();
    await people.sync(planId, pool);
    const { rows } = await pool.query('SELECT user_id FROM plan_guests WHERE plan_id = $1', [planId]);
    return rows.map(row => row.user_id);
}

export async function addGuests(planId, userIds, pool, { lock = false, people = sharedPlanPeople } = {}) {
    if (!userIds.length) return;
    pool ||= await openPool();
    await people.sync(planId, pool, { fresh: true });
    await pool.query(`INSERT INTO plan_guests (plan_id, user_id, locked_at)
        SELECT $1, unnest($2::text[]), CASE WHEN $3 THEN now() END
        ON CONFLICT (plan_id, user_id) DO UPDATE SET locked_at = COALESCE(EXCLUDED.locked_at, plan_guests.locked_at)`, [planId, userIds, lock]);
    await people.sync(planId, pool, { fresh: true });
}

export async function isStorePublisher(plan, userId, load = airtableRecord) {
    const stores = await Promise.all((plan?.fields?.Stores || []).filter(isRecordId).map(id => load(`Stores/${id}`)));
    return stores.some(store => store?.fields?.PublishPermission?.includes(userId));
}

export async function hasEditorInvite(planId, email, pool) {
    if (!email) return false;
    const { rows } = await pool.query(`SELECT 1 FROM plan_email_invites
        WHERE session_id = $1 AND email = $2 AND role = 'editor' AND expires_at > now()`, [planId, email]);
    return rows.length > 0;
}

/** Someone who came in as a guest and was then invited to edit becomes a collaborator. */
export async function acceptEditorInvite(planId, actor, pool, people = sharedPlanPeople) {
    if (!actor?.email) return;
    await people.sync(planId, pool);
    const { rows } = await pool.query(`SELECT g.user_id FROM plan_guests g JOIN plan_email_invites i ON i.session_id = g.plan_id
        WHERE g.plan_id = $1 AND g.user_id = $2 AND i.email = $3 AND i.role = 'editor'
        AND i.expires_at > now() AND i.sent_at > COALESCE(g.locked_at, '-infinity'::timestamptz)`, [planId, actor.id, actor.email]);
    if (rows.length) await people.remove(planId, 'guests', [actor.id], pool);
}

export async function readPlanRole(actor, plan, { pool, load = airtableRecord, people = sharedPlanPeople } = {}) {
    if (isOpenPlan(plan)) return 'open';
    if (!actor) return 'guest';
    const { members, creatorId, owners } = getPlanTeam(plan);
    let left = [];
    try { left = JSON.parse(plan.fields?.['Items with Variations'] || '{}')?.leftCollaborators || []; } catch { /* unreadable plan data names no one */ }
    if (Array.isArray(left) && left.includes(actor.id)) return 'guest';
    if (creatorId === actor.id || owners.includes(actor.id)) return 'owner';
    if (actor.isOwner && plan.fields?.Stores?.length) {
        const storeId = (await load(`Users/${actor.id}`))?.fields?.OwnedStore?.[0];
        if (storeId && plan.fields.Stores.includes(storeId)) return 'owner';
    }
    pool ||= await openPool();
    await people.sync(plan.id, pool);
    const { rows } = await pool.query('SELECT 1 FROM plan_guests WHERE plan_id = $1 AND user_id = $2', [plan.id, actor.id]);
    if (rows.length) return 'guest';
    if (members.includes(actor.id)) return 'editor';
    return await isStorePublisher(plan, actor.id, load) ? 'editor' : 'guest';
}

export const readPlan = planId => airtableRecord(`Sessions/${planId}`);

export async function readSharedIds(planId, pool, people = sharedPlanPeople) {
    pool ||= await openPool();
    await people.sync(planId, pool);
    const { rows } = await pool.query('SELECT record_id FROM plan_guest_shares WHERE plan_id = $1', [planId]);
    return new Set(rows.map(row => row.record_id));
}

export async function setShared(planId, recordIds, shared, actorId, pool, people = sharedPlanPeople) {
    pool ||= await openPool();
    await people.sync(planId, pool, { fresh: true });
    if (shared) {
        await pool.query(`INSERT INTO plan_guest_shares (plan_id, record_id, shared_by) SELECT $1, unnest($2::text[]), $3
            ON CONFLICT DO NOTHING`, [planId, recordIds, actorId]);
        await people.sync(planId, pool, { fresh: true });
    } else await people.remove(planId, 'shares', recordIds, pool);
}

// A task's discussion starts with a message that names the task, so it follows the task.
const taskOf = content => String(content || '').replace(/^\[PLAN_COMMENT:item:[^\]]+\]\s*/, '').match(/^\[(?:CHAT_TASK|TASK):([^\]]+)\]/)?.[1];
const MAX_DEPTH = 10;

/**
 * May a guest read this message? A conversation is shared as a whole, so its first message decides.
 * @param find looks a parent message up by id; may be async, and returns null when there is none
 */
export async function guestCanSeeMessage(message, { shared, selfId, find }) {
    let root = message;
    for (let depth = 0; root?.fields?.ParentMessageID; depth++) {
        const parentId = root.fields.ParentMessageID;
        if (shared.has(parentId)) return true;
        if (depth >= MAX_DEPTH) return false;
        root = await find(parentId);
    }
    if (!root?.fields) return false;
    return shared.has(root.id) || shared.has(taskOf(root.fields.Content)) || Boolean(selfId && root.fields.SenderID === selfId);
}

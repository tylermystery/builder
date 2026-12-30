// Keeps the people on a plan in every release: guests and what is shared with them, invitations
// sent, and tasks given to someone who was invited but hasn't joined yet. (Who is on the plan at all
// is in Airtable, which every release shares.) See shared-rows.mjs for how.
//
// Call `sync` before reading plan_guests, plan_guest_shares, plan_email_invites,
// plan_email_invite_owners or task_collaborator_assignments in a new place, and after adding to
// them; take rows out with `remove`. A plain DELETE is undone by the next sync.
import { connectLambda, getStore } from 'netlify-blobs-conditional';
import { sharedRecords } from './shared-record.mjs';
import { createSharedRows, toIso, toMs } from './shared-rows.mjs';
import { createInviteRecovery } from './recover-invites.mjs';

const later = (a, b) => (toMs(b) > toMs(a) ? b : a);
const earlier = (a, b) => (toMs(b) < toMs(a) ? b : a);

export const planPeopleKinds = {
    guests: {
        select: 'SELECT user_id, added_at, locked_at FROM plan_guests WHERE plan_id = $1',
        id: row => row.user_id,
        entry: row => ({ addedAt: toIso(row.added_at), lockedAt: toIso(row.locked_at) }),
        at: entry => Math.max(toMs(entry.addedAt), toMs(entry.lockedAt)),
        join: (a, b) => ({ addedAt: earlier(a.addedAt, b.addedAt), lockedAt: later(a.lockedAt, b.lockedAt) }),
        save: (plan, id, entry) => [`INSERT INTO plan_guests (plan_id, user_id, added_at, locked_at) VALUES ($1, $2, $3, $4)
            ON CONFLICT (plan_id, user_id) DO UPDATE SET added_at = EXCLUDED.added_at, locked_at = GREATEST(EXCLUDED.locked_at, plan_guests.locked_at)`, [plan, id, entry.addedAt, entry.lockedAt]],
        drop: (plan, id, { removedAt }) => [`DELETE FROM plan_guests WHERE plan_id = $1 AND user_id = $2
            AND date_trunc('milliseconds', GREATEST(added_at, locked_at)) <= $3`, [plan, id, removedAt]]
    },
    shares: {
        select: 'SELECT record_id, shared_by, created_at FROM plan_guest_shares WHERE plan_id = $1',
        id: row => row.record_id,
        entry: row => ({ sharedBy: row.shared_by, sharedAt: toIso(row.created_at) }),
        at: entry => toMs(entry.sharedAt),
        join: (a, b) => (toMs(b.sharedAt) > toMs(a.sharedAt) ? b : a),
        save: (plan, id, entry) => [`INSERT INTO plan_guest_shares (plan_id, record_id, shared_by, created_at) VALUES ($1, $2, $3, $4)
            ON CONFLICT (plan_id, record_id) DO UPDATE SET shared_by = EXCLUDED.shared_by, created_at = EXCLUDED.created_at`, [plan, id, entry.sharedBy, entry.sharedAt]],
        drop: (plan, id, { removedAt }) => [`DELETE FROM plan_guest_shares WHERE plan_id = $1 AND record_id = $2
            AND date_trunc('milliseconds', created_at) <= $3`, [plan, id, removedAt]]
    },
    invites: {
        select: `SELECT id, email, role, inviter_id, team_invite, sent_at, expires_at, joined_user_id, joined_name
            FROM plan_email_invites WHERE session_id = $1`,
        id: row => row.email,
        entry: row => ({ id: row.id, role: row.role, inviterId: row.inviter_id, teamInvite: row.team_invite, sentAt: toIso(row.sent_at),
            expiresAt: toIso(row.expires_at), joinedId: row.joined_user_id, joinedName: row.joined_name }),
        at: entry => toMs(entry.sentAt),
        // The invitation sent last counts. Someone who joined stays joined when they are invited again.
        join(a, b) {
            const [last, other] = toMs(b.sentAt) > toMs(a.sentAt) ? [b, a] : [a, b];
            return last.joinedId || !other.joinedId ? last : { ...last, joinedId: other.joinedId, joinedName: other.joinedName };
        },
        save: (plan, email, entry) => [`INSERT INTO plan_email_invites (id, session_id, email, role, inviter_id, team_invite, sent_at, expires_at, joined_user_id, joined_name)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            ON CONFLICT (session_id, email) DO UPDATE SET id = EXCLUDED.id, role = EXCLUDED.role, inviter_id = EXCLUDED.inviter_id, team_invite = EXCLUDED.team_invite,
                sent_at = EXCLUDED.sent_at, expires_at = EXCLUDED.expires_at, joined_user_id = EXCLUDED.joined_user_id, joined_name = EXCLUDED.joined_name
            WHERE date_trunc('milliseconds', plan_email_invites.sent_at) <= EXCLUDED.sent_at`,
        [entry.id, plan, email, entry.role, entry.inviterId, entry.teamInvite, entry.sentAt, entry.expiresAt, entry.joinedId, entry.joinedName]],
        drop: (plan, email, { removedAt }) => [`DELETE FROM plan_email_invites WHERE session_id = $1 AND email = $2
            AND date_trunc('milliseconds', sent_at) <= $3`, [plan, email, removedAt]]
    },
    // Whose invitations the plan's owners see together. The first one recorded stays.
    inviteOwner: {
        select: 'SELECT user_id FROM plan_email_invite_owners WHERE session_id = $1',
        id: () => 'owner',
        entry: row => ({ userId: row.user_id }),
        at: () => 0,
        join: a => a,
        save: (plan, id, entry) => [`INSERT INTO plan_email_invite_owners (session_id, user_id) VALUES ($1, $2)
            ON CONFLICT (session_id) DO UPDATE SET user_id = EXCLUDED.user_id`, [plan, entry.userId]],
        drop: plan => ['DELETE FROM plan_email_invite_owners WHERE session_id = $1', [plan]]
    },
    // These rows don't say when they changed, so every change goes through `put`, and the record wins.
    assignments: {
        select: 'SELECT task_id, assignees FROM task_collaborator_assignments WHERE plan_id = $1',
        id: row => row.task_id,
        entry: row => ({ refs: row.assignees }),
        at: () => 0,
        join: a => a,
        save: (plan, id, { refs }) => (refs.length
            ? [`INSERT INTO task_collaborator_assignments (task_id, plan_id, assignees) VALUES ($1, $2, $3)
                ON CONFLICT (task_id, plan_id) DO UPDATE SET assignees = EXCLUDED.assignees`, [id, plan, refs]]
            : ['DELETE FROM task_collaborator_assignments WHERE task_id = $1 AND plan_id = $2', [id, plan]]),
        drop: (plan, id) => ['DELETE FROM task_collaborator_assignments WHERE task_id = $1 AND plan_id = $2', [id, plan]]
    }
};

const guestKey = (userId, planId) => `guests/${userId}/${planId}`;
let consistency = 'strong';
const openStore = () => getStore({ name: 'plan-people', consistency });

/** Functions in the older `handler` format have to pass their event before they can reach Blobs, and can't read it strongly. */
export function connectSharedPeople(event) {
    if (!event?.blobs) return;
    try {
        connectLambda(event);
        consistency = 'eventual';
    } catch (error) {
        console.error('Shared people are out of reach here:', error?.message || error); // this release's own rows still count
    }
}

export function createSharedPlanPeople({ open = openStore, recover } = {}) {
    const records = sharedRecords('plan-people', open);
    const listed = new Set();
    const rows = createSharedRows({
        kinds: planPeopleKinds, records, recordKey: planId => `plans/${planId}`, recover,
        // Which plans someone is a guest on, without reading every plan. Listed first, so none is missed.
        async beforeSave(planId, record) {
            const keys = Object.keys(record.guests).map(userId => guestKey(userId, planId)).filter(key => !listed.has(key));
            await Promise.all(keys.map(key => open().setJSON(key, 1)));
            keys.forEach(key => listed.add(key));
        }
    });

    return {
        ...rows,
        /** Every plan this person is a guest on, here or in another release. */
        async guestPlans(userId, pool) {
            const { rows: found } = await pool.query('SELECT plan_id, added_at, locked_at FROM plan_guests WHERE user_id = $1', [userId]);
            const { entry, at } = planPeopleKinds.guests;
            const plans = new Map(found.map(row => [row.plan_id, entry(row)]));
            try {
                const prefix = guestKey(userId, '');
                const { blobs } = await open().list({ prefix });
                await Promise.all(blobs.map(async ({ key }) => {
                    const planId = key.slice(prefix.length);
                    const shared = (await records.read(`plans/${planId}`))?.guests?.[userId];
                    if (!shared) return;
                    if (!shared.removedAt) plans.set(planId, shared);
                    else if (plans.has(planId) && at(plans.get(planId)) <= toMs(shared.removedAt)) plans.delete(planId);
                }));
            } catch (error) {
                console.error('Guest roles from other releases could not be read:', error?.message || error);
            }
            return [...plans.keys()];
        }
    };
}

export const sharedPlanPeople = createSharedPlanPeople({ recover: createInviteRecovery({ records: sharedRecords('plan-people', openStore) }) });

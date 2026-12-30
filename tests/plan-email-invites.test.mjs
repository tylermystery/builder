import { test } from 'node:test';
import assert from 'node:assert/strict';
import roster from '../netlify/functions/utils/plan-email-invites.mjs';

const { getPlanTeam, recordSentInvite, readInviteRoster, deletePlanInvite } = roster;

const sessionId = 'recTestPlan000000';
const owner = { id: 'recTestOwner00000', email: 'owner@example.test' };
const guest = { id: 'recTestGuest00000', email: 'guest@example.test' };
const invitee = { id: 'recTestJoin000000', email: 'invitee@example.test', name: 'Invitee' };
const inviteId = '00000000-0000-4000-8000-000000000001';
const activeExpiry = new Date(Date.now() + 60_000).toISOString();
const session = { fields: {
    Collaborators: [owner.id, guest.id, invitee.id],
    'Items with Variations': JSON.stringify({ planActivity: { createdBy: owner.id } })
} };

function mockPool(queries) {
    const remaining = [...queries];
    return {
        async query(sql, values) {
            const next = remaining.shift();
            assert.ok(next, `Unexpected database query: ${sql}`);
            assert.match(sql, next.sql);
            if (typeof next.values === 'function') next.values(values);
            else assert.deepEqual(values, next.values);
            return { rows: next.rows || [] };
        },
        verify() { assert.equal(remaining.length, 0); }
    };
}

test('a confirmed sender records normalized addresses without replacing the roster ID or joined account on resend', async () => {
    const pool = mockPool([
        { sql: /INSERT INTO plan_email_invite_owners.*ON CONFLICT/s, values: [sessionId, owner.id] },
        { sql: /SELECT 1 FROM plan_email_invite_owners/, values: [sessionId, owner.id], rows: [{}] },
        { sql: /ON CONFLICT \(session_id, email\) DO UPDATE SET role = EXCLUDED.role, inviter_id = EXCLUDED.inviter_id,\s+team_invite = EXCLUDED.team_invite, sent_at = now\(\), expires_at = EXCLUDED.expires_at\s+WHERE/, values: ([id, ...fields]) => {
            assert.match(id, /^[a-f\d-]{36}$/);
            assert.deepEqual(fields, [sessionId, invitee.email, 'viewer', owner.id, true, activeExpiry]);
        } }
    ]);
    await recordSentInvite(owner, { sessionId, session, email: '  Invitee@Example.TEST ', role: 'viewer', expiresAt: activeExpiry }, pool);
    pool.verify();
});

test('signed-in share-link visitors cannot list the team’s private invite details', async () => {
    const pool = mockPool([
        { sql: /WHERE session_id = \$1 LIMIT 1/, values: [sessionId], rows: [{}] },
        { sql: /WHERE session_id = \$1 AND email = \$2 AND joined_user_id IS NULL AND expires_at > now\(\)/, values: [sessionId, guest.email, guest.id, null] },
        { sql: /SELECT 1 FROM plan_email_invite_owners/, values: [sessionId, guest.id] },
        { sql: /\(\(\$2 AND team_invite\) OR inviter_id = \$3\)/, values: [sessionId, false, guest.id] }
    ]);
    assert.deepEqual(await readInviteRoster(sessionId, guest, { pool, loadTeam: async () => getPlanTeam(session) }), []);
    pool.verify();
});

test('accounts outside the plan cannot view or claim invites even if the address matches', async () => {
    const pool = mockPool([{ sql: /WHERE session_id = \$1 LIMIT 1/, values: [sessionId], rows: [{}] }]);
    const loadTeam = async () => ({ members: [owner.id], creatorId: owner.id });
    assert.deepEqual(await readInviteRoster(sessionId, invitee, { pool, loadTeam }), []);
    pool.verify();
});

test('an active invitation links the joined account to the same roster entry', async () => {
    const pool = mockPool([
        { sql: /WHERE session_id = \$1 LIMIT 1/, values: [sessionId], rows: [{}] },
        { sql: /SET joined_user_id = \$3, joined_name = \$4/, values: [sessionId, invitee.email, invitee.id, invitee.name] },
        { sql: /joined_user_id = \$2 AND team_invite/, values: [sessionId, invitee.id], rows: [{}] },
        { sql: /SELECT id, email, role/, values: [sessionId, true, invitee.id], rows: [
            { id: inviteId, email: invitee.email, role: 'viewer', joined_user_id: invitee.id, joined_name: invitee.name },
            { id: 'pending', email: 'pending@example.test', role: 'editor', expires_at: activeExpiry, joined_user_id: null, joined_name: null },
            { id: 'expired', email: 'expired@example.test', role: 'editor', expires_at: '2000-01-01', joined_user_id: null, joined_name: null },
            { id: 'departed', email: 'departed@example.test', role: 'editor', joined_user_id: 'recTestLeft000000' }
        ] }
    ]);
    const rows = await readInviteRoster(sessionId, invitee, { pool, loadTeam: async () => getPlanTeam(session) });
    assert.deepEqual(rows.map(({ id, status }) => [id, status]), [[inviteId, 'joined'], ['pending', 'invited'], ['expired', 'expired']]);
    assert.equal(rows[0].userId, invitee.id);
    assert.equal(rows[0].name, invitee.name);
    pool.verify();
});

test('a plan owner can delete a pending invitation', async () => {
    const pool = mockPool([
        { sql: /SELECT id, email, inviter_id, joined_user_id FROM plan_email_invites WHERE session_id = \$1 AND id = \$2/, values: [sessionId, inviteId], rows: [{ id: inviteId, email: invitee.email, inviter_id: owner.id, joined_user_id: null }] }
    ]);
    const removed = [];
    const people = { sync: async () => true, remove: async (...args) => { removed.push(args.slice(0, 3)); } };
    const result = await deletePlanInvite(sessionId, inviteId, owner, { pool, people, loadTeam: async () => getPlanTeam(session) });
    assert.deepEqual(result, { success: true });
    assert.deepEqual(removed, [[sessionId, 'invites', [invitee.email]]], 'taken out of every release');
    pool.verify();
});

test('a non-owner cannot delete another user’s invitation', async () => {
    const pool = mockPool([
        { sql: /SELECT 1 FROM plan_email_invite_owners/, values: [sessionId, guest.id], rows: [] },
        { sql: /SELECT id, email, inviter_id, joined_user_id FROM plan_email_invites WHERE session_id = \$1 AND id = \$2/, values: [sessionId, inviteId], rows: [{ id: inviteId, inviter_id: owner.id, joined_user_id: null }] }
    ]);
    const result = await deletePlanInvite(sessionId, inviteId, guest, { pool, loadTeam: async () => getPlanTeam(session) });
    assert.equal(result.success, false);
    assert.equal(result.status, 403);
    pool.verify();
});

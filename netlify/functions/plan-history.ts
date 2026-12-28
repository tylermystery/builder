import { getDatabase } from '@netlify/database';
import { readHistoryAccess } from './plan-write.mjs';
import invites from './utils/plan-email-invites.mjs';
import { recordId } from './utils/plan-replay.mjs';

const json = (status: number, data: unknown) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export default async (request: Request) => {
    if (request.method !== 'GET') return json(405, { error: 'Method not allowed' });
    const actor = invites.getActor(request);
    if (!actor) return json(401, { error: 'Sign in to see plan history' });
    const params = new URL(request.url).searchParams;
    const planId = params.get('sessionId') || '';
    const cursor = params.get('cursor') || '';
    const replay = params.get('view') === 'replay';
    const size = Math.min(Math.max(Number.parseInt(params.get('limit') || '50', 10) || 50, 1), 150);
    if (!recordId.test(planId) || (cursor && !/^(?:\d{1,18}|legacy:\d{1,9})$/.test(cursor)) || (replay && cursor.startsWith('legacy:'))) {
        return json(400, { error: 'Invalid history request' });
    }
    try {
        const pool = getDatabase().pool;
        const access = await readHistoryAccess(actor, planId);
        const deleted = !access && (await pool.query(`SELECT 1 FROM plan_replay_events WHERE plan_id = $1 AND actor_id = $2
            AND records @> '[{"table":"Sessions","after":null}]'::jsonb LIMIT 1`, [planId, actor.id])).rows.length > 0;
        if (!access?.member && !deleted) return json(403, { error: 'Plan history is only available to authorized collaborators' });
        // It quotes private chats and tasks, so it is not for guests.
        if (access && !access.editor) return json(403, { error: 'Plan history is only available to collaborators' });
        const [baseline, pending] = await Promise.all([
            pool.query(`SELECT actor_id, records->0->'after'->'fields'->'Collaborators' AS collaborators
                FROM plan_replay_events WHERE plan_id = $1 AND kind = 'baseline'`, [planId]),
            pool.query(`SELECT EXISTS(SELECT 1 FROM plan_replay_operations WHERE outcome = 'pending' AND plan_ids @> ARRAY[$1::text]) AS pending`, [planId])
        ]);
        const start = baseline.rows[0];
        if (start && !deleted && !access?.owner && !access?.explicit && !start.collaborators?.includes(actor.id)) {
            return json(403, { error: 'Plan history is only available to authorized collaborators' });
        }
        const coverage = pending.rows[0]?.pending ? 'unverified' : start ? 'tracked' : 'legacy';
        if (cursor.startsWith('legacy:')) {
            const offset = Number(cursor.slice(7));
            const legacy = await pool.query(`SELECT id, user_id AS "userId", user_name AS "userName", changes, merged,
                created_at AS "createdAt" FROM plan_history WHERE session_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
                [planId, size + 1, offset]);
            return json(200, { coverage, entries: legacy.rows.slice(0, size).map(row => ({ ...row, kind: 'legacy' })),
                nextCursor: legacy.rows.length > size ? `legacy:${offset + size}` : null });
        }
        const { rows } = await pool.query(`SELECT sequence::text AS sequence, kind, actor_id AS "userId", actor_name AS "userName",
            changes, records, created_at AS "createdAt" FROM plan_replay_events WHERE plan_id = $1
            AND ($2::bigint IS NULL OR sequence ${replay ? '>' : '<'} $2)
            ORDER BY sequence ${replay ? 'ASC' : 'DESC'} LIMIT $3`, [planId, cursor || null, size + 1]);
        const entries = rows.slice(0, size);
        const legacy = !replay && rows.length <= size && await pool.query('SELECT 1 FROM plan_history WHERE session_id = $1 LIMIT 1', [planId]);
        if (!entries.length && legacy && legacy.rows.length && !cursor) {
            const oldest = await pool.query(`SELECT id, user_id AS "userId", user_name AS "userName", changes, merged,
                created_at AS "createdAt" FROM plan_history WHERE session_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`, [planId, size + 1]);
            return json(200, { coverage, entries: oldest.rows.slice(0, size).map(row => ({ ...row, kind: 'legacy' })),
                nextCursor: oldest.rows.length > size ? `legacy:${size}` : null });
        }
        return json(200, { coverage, entries: replay ? entries : entries.map(({ records, ...entry }) => ({
            ...entry,
            liveMessages: entry.kind === 'baseline' ? [] : records.filter(change => change.table === 'LiveChat').map(change => change.after?.fields?.content),
            revisions: entry.kind === 'baseline' ? [] : records.filter(change => change.table === 'Messages' && change.before &&
                (!change.after || change.before.fields.Content !== change.after.fields.Content ||
                 (!change.before.fields.IsDeleted && change.after.fields.IsDeleted))).map(change => ({
                itemId: change.before.fields['Item Link']?.[0], previousText: change.before.fields.Content || ''
            }))
        })), nextCursor: rows.length > size ? entries.at(-1)?.sequence : legacy && legacy.rows.length ? 'legacy:0' : null });
    } catch {
        return json(503, { error: 'Plan history is temporarily unavailable' });
    }
};

export const config = { path: '/api/plan-history' };

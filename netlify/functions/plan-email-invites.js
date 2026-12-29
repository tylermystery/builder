import roster from './utils/plan-email-invites.mjs';
import { readGuestIds } from './utils/plan-guests.mjs';

const json = (status, body) => new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }
});

export default async req => {
    if (req.method !== 'POST' && req.method !== 'DELETE') return json(405, { error: 'Method not allowed.' });
    const actor = roster.getActor(req);
    if (!actor) return json(401, { error: 'Sign in to manage invitations.' });
    const body = await req.json().catch(() => null);
    if (!roster.isRecordId(body?.sessionId)) return json(400, { error: 'Invalid plan.' });

    if (req.method === 'DELETE' || body?.action === 'delete') {
        const inviteId = body?.inviteId;
        if (!inviteId) return json(400, { error: 'Invalid invitation.' });
        try {
            const result = await roster.deletePlanInvite(body.sessionId, inviteId, actor);
            if (!result.success) return json(result.status || 400, { error: result.error });
            return json(200, { success: true });
        } catch {
            return json(500, { error: 'Could not remove invitation.' });
        }
    }

    try {
        const invitees = await roster.readInviteRoster(body.sessionId, actor);
        // Who else was invited, and their email addresses, is for collaborators.
        const guest = invitees.length > 0 && (await readGuestIds(body.sessionId)).includes(actor.id);
        return json(200, { invitees: guest ? [] : invitees });
    } catch {
        return json(500, { error: 'Could not load plan invitations.' });
    }
};

export const config = { path: '/api/plan-email-invites' };

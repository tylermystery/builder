import roster from './utils/plan-email-invites.mjs';

const json = (status, body) => new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }
});

export default async req => {
    if (req.method !== 'POST') return json(405, { error: 'Method not allowed.' });
    const actor = roster.getActor(req);
    if (!actor) return json(401, { error: 'Sign in to view invitations.' });
    const body = await req.json().catch(() => null);
    if (!roster.isRecordId(body?.sessionId)) return json(400, { error: 'Invalid plan.' });

    try {
        return json(200, { invitees: await roster.readInviteRoster(body.sessionId, actor) });
    } catch {
        return json(500, { error: 'Could not load plan invitations.' });
    }
};

export const config = { path: '/api/plan-email-invites' };

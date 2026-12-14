// FILE: netlify/functions/send-invite.js
// Current-format function (ESM syntax in a .js file so the bundler also packages the
// npm modules the shared CommonJS helpers require) so the invite-token store supports strong consistency
// (tokens are readable the moment an invite is sent).
import { getStore } from '@netlify/blobs';
import inviteModule from './utils/send-invite-core.js';
import roster from './utils/plan-email-invites.mjs';
import { journalSentInvite } from './plan-write.mjs';

const json = (statusCode, body) => new Response(JSON.stringify(body), {
    status: statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
});

export default async (req) => {
    if (req.method !== 'POST') {
        return json(405, { error: 'Method Not Allowed' });
    }
    const store = getStore({ name: 'invite-tokens', consistency: 'strong' });
    const actor = roster.getActor(req);
    const { statusCode, body } = await inviteModule.sendInvite(store, await req.text(), details => journalSentInvite(actor, details));
    return json(statusCode, body);
};

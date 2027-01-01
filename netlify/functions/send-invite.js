// FILE: netlify/functions/send-invite.js
// Current-format function (ESM syntax in a .js file so the bundler also packages the
// npm modules the shared CommonJS helpers require) so the invite-token store supports strong consistency
// (tokens are readable the moment an invite is sent).
import { getStore } from '@netlify/blobs';
import inviteModule from './utils/send-invite-core.js';
import roster from './utils/plan-email-invites.mjs';
import { journalSentInvite } from './plan-write.mjs';
import { buildGuestInviteEmail } from './utils/guest-invite-email.mjs';
import { planPriceDisplay } from './item-display.mjs';
import { openPool, readPlan, readPlanRole } from './utils/plan-guests.mjs';
import { answerUrls } from './utils/rsvp-links.mjs';
import { planRsvps } from './utils/shared-plan-rsvps.mjs';

/** The button says "RSVP" when there is something to answer: RSVPs are on, or the plan is a published event. */
async function guestEmail({ email, ...details }) {
    const { plan } = details;
    const priceDisplay = await planPriceDisplay(plan);
    const rsvpsOpen = plan.fields?.LinkedItem?.length > 0 || await planRsvps({ getPool: openPool }).read(plan.id).then(record => Boolean(record.open), () => false);
    let answers = null;
    try { answers = answerUrls(new URL(details.link).origin, plan.id, email); } catch { /* they answer on the page */ }
    return buildGuestInviteEmail({ ...details, rsvpsOpen, answers, priceDisplay });
}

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
    const text = await req.text();
    let sessionId = null;
    try { ({ sessionId } = JSON.parse(text)); } catch { /* refused below */ }
    if (!roster.isRecordId(sessionId)) return json(400, { error: 'Please save the plan before sharing it.' });
    // An invitation can make someone an editor, so guests can't send them.
    try {
        const plan = await readPlan(sessionId);
        if (!plan) return json(404, { error: 'This plan is no longer available.' });
        if (await readPlanRole(actor, plan) === 'guest') return json(403, { error: 'Only collaborators can send invitations. You can still share the plan’s link.' });
    } catch (error) {
        console.error('[send-invite] Could not check access:', error?.message || error);
        return json(503, { error: 'Invitations are temporarily unavailable. Please try again.' });
    }
    const { statusCode, body } = await inviteModule.sendInvite(store, text, details => journalSentInvite(actor, details), guestEmail);
    return json(statusCode, body);
};

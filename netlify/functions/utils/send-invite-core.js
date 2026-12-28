// FILE: netlify/functions/utils/send-invite-core.js
// Sends email invitations to collaborate on a plan using tokenized invite links.
// The caller passes in the invite-token Blobs store.

const sgMail = require('@sendgrid/mail');
const { buildFrom, fetchStoreName } = require('./email-config');
const { loadPlanSnapshot, buildSnapshotEmailParts } = require('./plan-snapshot-email');
const { escapeHtml } = require('./checkout-emails');
const { createInviteToken } = require('./invite-tokens');

async function sendInvite(store, rawBody, recordSentInvite) {
    const { SENDGRID_API_KEY, SITE_URL, URL: NETLIFY_URL } = process.env;
    sgMail.setApiKey(SENDGRID_API_KEY);

    try {
        const { email, sessionId, invitedBy, inviterName, role, sessionName, storeId, view } = JSON.parse(rawBody);

        if (!email || !sessionId) {
            return { statusCode: 400, body: { error: 'Email and sessionId are required.' } };
        }

        // Validate email format
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(email)) {
            return { statusCode: 400, body: { error: 'Invalid email address.' } };
        }

        // Cap role to editor max (prevent URL tampering to owner)
        const guest = String(role || '').toLowerCase() === 'viewer';
        const assignedRole = guest ? 'Viewer' : 'Editor';

        // Load the saved plan before creating or sending the invitation.
        const snapshotData = await loadPlanSnapshot(sessionId);
        const snapshot = buildSnapshotEmailParts(snapshotData, { guest });

        const { token, expiresAt } = await createInviteToken(store, {
            sessionId, email, role: assignedRole.toLowerCase(), invitedBy, inviterName, sessionName
        });

        const baseUrl = SITE_URL || NETLIFY_URL;
        // Tokenized invite link — email and role stay server-side. The plan ID (already
        // public in share links) is included so the page opens the plan and reads the token.
        const inviteUrl = new URL('/', baseUrl);
        inviteUrl.searchParams.set('session', sessionId);
        inviteUrl.searchParams.set('invite_token', token);
        inviteUrl.searchParams.set('view', view === 'present' ? 'present' : 'plan');
        const inviteLink = inviteUrl.href;
        const planName = snapshotData.plan.name || sessionName || 'an event plan';
        const senderName = inviterName || 'Someone';

        // Resolve store name for dynamic sender
        const storeName = await fetchStoreName(snapshotData.storeId || storeId);
        const emailFrom = buildFrom(storeName);

        const access = guest
            ? 'You can see the plan, react, comment and RSVP when RSVPs are open.'
            : 'You\'ll be able to add ideas, comment, react, and help shape the plan.';
        const button = guest ? 'View your invitation' : 'View & join the plan';

        // Send the invitation email
        const msg = {
            to: email,
            from: emailFrom,
            subject: guest ? `${senderName} invited you to "${planName}"` : `${senderName} invited you to collaborate on "${planName}"`,
            text: `${guest ? `${senderName} invited you to "${planName}" as a guest.` : `${senderName} invited you to collaborate on "${planName}" as an editor.`} ${access}\n\n${snapshot.text}\n\n${button}: ${inviteLink}`,
            ...(snapshot.attachments ? { attachments: snapshot.attachments } : {}),
            html: `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
                    <div style="text-align: center; margin-bottom: 24px;">
                        <h2 style="color: #333; margin: 0;">You're Invited!</h2>
                    </div>
                    <p style="color: #555; font-size: 16px; line-height: 1.5;">
                        <strong>${escapeHtml(senderName)}</strong> has invited you to ${guest ? '' : 'collaborate on '}<strong>"${escapeHtml(planName)}"</strong> as ${guest ? 'a <strong>guest</strong>' : 'an <strong>editor</strong>'}.
                    </p>
                    <p style="color: #555; font-size: 15px; line-height: 1.5;">
                        ${access}
                    </p>
                    <div style="text-align: center; margin: 32px 0;">
                        <a href="${inviteLink}" style="display: inline-block; padding: 14px 32px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 16px;">
                            ${button.replace('&', '&amp;')}
                        </a>
                    </div>
                    <p style="color: #999; font-size: 13px; text-align: center;">
                        ${guest ? 'Open the plan and sign in with this email address to join as a guest.' : 'Click the button above to view the plan and sign in to collaborate in real time.'}
                    </p>
                </div>
                ${snapshot.html}
            `
        };

        await sgMail.send(msg);

        let rosterUpdated = true;
        if (recordSentInvite) {
            try {
                await recordSentInvite({ sessionId, session: snapshotData.session, email, role: assignedRole.toLowerCase(), expiresAt });
            } catch {
                rosterUpdated = false;
                console.error('[send-invite] Email sent but roster update failed.');
            }
        }

        console.log(`[send-invite] Invitation sent to ${email} for session ${sessionId} as ${assignedRole} by ${invitedBy || senderName}`);

        return { statusCode: 200, body: { success: true, rosterUpdated, message: `Invitation sent to ${email}` } };
    } catch (error) {
        console.error('[send-invite] Error:', error);
        return { statusCode: 500, body: { error: error.message } };
    }
}

module.exports = { sendInvite };

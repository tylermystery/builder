const fetch = require('node-fetch');
const sgMail = require('@sendgrid/mail');
const { createSignInRequest } = require('./email-sign-in');
const { AUTH_FROM, fetchStoreName } = require('./email-config');
const { brandSender } = require('./brands');
const { AIRTABLE_PAT, BASE_ID, SENDGRID_API_KEY } = process.env;

// Debug: Log environment variable availability at cold start
console.log('[auth-start] Cold start - checking env vars:', {
    hasAirtablePat: !!AIRTABLE_PAT,
    hasBaseId: !!BASE_ID,
    hasSendgridKey: !!SENDGRID_API_KEY,
    baseIdPrefix: BASE_ID ? BASE_ID.substring(0, 6) + '...' : 'missing'
});

if (SENDGRID_API_KEY) {
    sgMail.setApiKey(SENDGRID_API_KEY);
}

function normalizeStoreName(value) {
    if (typeof value !== 'string') return null;
    const normalized = value.replace(/[\r\n]+/g, ' ').trim();
    return normalized ? normalized.slice(0, 120) : null;
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[character]));
}

exports.handler = async (event) => {
    console.log('[auth-start] Function invoked, method:', event.httpMethod);

    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        // Validate environment variables are present
        if (!AIRTABLE_PAT || !BASE_ID || !SENDGRID_API_KEY) {
            console.error('[auth-start] Missing required environment variables:', {
                hasAirtablePat: !!AIRTABLE_PAT,
                hasBaseId: !!BASE_ID,
                hasSendgridKey: !!SENDGRID_API_KEY
            });
            return {
                statusCode: 500,
                body: JSON.stringify({ error: 'Server configuration error. Please contact support.' })
            };
        }

        console.log('[auth-start] Parsing request body');
        const { email, siteUrl, storeId } = JSON.parse(event.body);
        console.log('[auth-start] Parsed request - email:', email ? email.substring(0, 3) + '***' : 'missing', 'siteUrl:', siteUrl);

        if (!email) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Email is required.' }) };
        }

        const normalizedEmail = String(email).trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 254) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Enter a valid email address.' }) };
        }

        // Create the sign-in request (link token + 6-digit code) in the database.
        let signInRequest;
        try {
            signInRequest = await createSignInRequest(normalizedEmail);
        } catch (dbError) {
            console.error('[auth-start] Could not create sign-in request:', dbError.message);
            return { statusCode: 500, body: JSON.stringify({ error: 'Could not create a sign-in link. Please try again.' }) };
        }
        const { token, channelId, pollKey, code, expiresAt } = signInRequest;

        const storeName = normalizeStoreName(await fetchStoreName(storeId));
        const emailBrand = storeName || 'WhatTheFun';
        const escapedEmailBrand = escapeHtml(emailBrand);
        console.log('[auth-start] Store personalization resolved:', { hasStoreId: !!storeId, hasStoreName: !!storeName });

        // The confirmation link now points to a new 'auth-confirm' function
        // The link always points at the site this request came to, never at an
        // address supplied by the browser.
        const requestHost = String((event.headers || {})['x-forwarded-host'] || (event.headers || {}).host || '').split(',')[0].trim();
        let siteOrigin = null;
        try {
            const claimed = siteUrl ? new URL(siteUrl) : null;
            if (claimed && claimed.host === requestHost) siteOrigin = claimed.origin;
            else if (requestHost) siteOrigin = `${/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(requestHost) ? 'http' : 'https'}://${requestHost}`;
        } catch { siteOrigin = null; }
        if (!siteOrigin) return { statusCode: 400, body: JSON.stringify({ error: 'Invalid site address.' }) };
        const confirmationLink = `${siteOrigin}/.netlify/functions/auth-confirm?token=${token}`;
        console.log('[auth-start] Generated confirmation link (host only):', new URL(confirmationLink).host);

        const msg = {
            to: normalizedEmail,
            from: brandSender(storeName) || {
                name: storeName ? `${storeName} on WhatTheFun` : AUTH_FROM.name,
                email: AUTH_FROM.email
            },
            subject: `${code} is your ${emailBrand} sign-in code`,
            text: `Your sign-in code for ${emailBrand} on WhatTheFun is ${code}\n\nEnter it in the sign-in window, or open this link to sign in instead: ${confirmationLink}\n\nThe code and link expire in 15 minutes. If you did not request them, you can ignore this email.`,
            html: `<p>Hello!</p><p>Your sign-in code for <strong>${escapedEmailBrand}</strong> on WhatTheFun is:</p>`
                + `<p style="font-size:28px;font-weight:700;letter-spacing:6px;font-family:monospace;margin:12px 0;">${code}</p>`
                + `<p>Enter it in the sign-in window, or sign in with the link instead:</p>`
                + `<p><a href="${confirmationLink}" style="display:inline-block;background:#667eea;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;">Sign In</a></p>`
                + `<p style="color:#666;font-size:13px;">The code and link expire in 15 minutes. If you did not request them, you can ignore this email.</p>`,
            categories: ['authentication', 'magic-link'],
        };

        console.log('[auth-start] Sending sign-in email via SendGrid');

        try {
            console.log('[auth-start] About to call sgMail.send with msg:', {
                to: msg.to ? msg.to.substring(0, 3) + '***' : 'missing',
                fromDomain: msg.from.email.split('@')[1],
                subject: msg.subject
            });
            const sendResult = await sgMail.send(msg);
            const sendResponse = sendResult[0] || {};
            console.log('[auth-start] Email accepted by SendGrid:', {
                statusCode: sendResponse.statusCode,
                messageId: sendResponse.headers?.['x-message-id'] || 'unavailable'
            });
        } catch (sendgridError) {
            // Comprehensive SendGrid error logging
            console.error('[auth-start] SendGrid error occurred');
            console.error('[auth-start] Error name:', sendgridError.name);
            console.error('[auth-start] Error message:', sendgridError.message);
            console.error('[auth-start] Error code:', sendgridError.code);
            console.error('[auth-start] Error stack:', sendgridError.stack);

            // SendGrid specific error details
            if (sendgridError.response) {
                console.error('[auth-start] SendGrid response status:', sendgridError.response.statusCode);
                console.error('[auth-start] SendGrid response headers:', JSON.stringify(sendgridError.response.headers));
                console.error('[auth-start] SendGrid response body:', JSON.stringify(sendgridError.response.body));
            }

            // Extract a user-friendly error message
            let userErrorMessage = 'Failed to send confirmation email. Please try again.';
            if (sendgridError.response?.body?.errors) {
                const errors = sendgridError.response.body.errors;
                console.error('[auth-start] SendGrid specific errors:', JSON.stringify(errors));
                if (errors[0]?.message) {
                    // Log the specific error but don't expose it to the user
                    console.error('[auth-start] First error message:', errors[0].message);
                }
            }

            return {
                statusCode: 500,
                body: JSON.stringify({ error: userErrorMessage })
            };
        }

        // Return the channelId to the browser so it can listen for the confirmation
        console.log('[auth-start] Returning success response with channelId');
        return {
            statusCode: 200,
            body: JSON.stringify({
                message: 'Confirmation email accepted by the email provider.',
                channelId: channelId,
                pollKey: pollKey,
                expiresAt: expiresAt.toISOString(),
                sender: AUTH_FROM.email
            }),
        };
    } catch (error) {
        console.error('[auth-start] Unexpected error:', {
            name: error.name,
            message: error.message,
            stack: error.stack
        });
        return {
            statusCode: 500,
            body: JSON.stringify({ error: 'An internal error occurred. Please try again.' }),
        };
    }
};

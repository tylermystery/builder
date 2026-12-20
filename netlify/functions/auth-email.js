// /api/auth-email — the browser tab that asked for a sign-in email finishes
// signing in here.
//
//   POST { action: 'status', channelId, pollKey }
//        → { status: 'pending' | 'expired' | 'used' | 'unknown' }, or
//          { status: 'confirmed', token, user, ownerData } once the emailed
//          link has been opened (a backup for the real-time notification).
//   POST { action: 'code', channelId, pollKey, code }
//        → { status: 'ok', token, user, ownerData } for the right 6-digit code.
//
// The poll key is returned only to the requesting tab by /api/auth-start, so a
// code or link confirmation can't sign in any other browser.
const { buildLoginPayload, pollRequest, verifyCode, MAX_CODE_ATTEMPTS } = require('./utils/email-sign-in');

const reply = (statusCode, data) => ({
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(data),
});

exports.handler = async (event) => {
    if (event.httpMethod !== 'POST') return reply(405, { error: 'Method not allowed.' });
    let body;
    try {
        body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '{}');
    } catch {
        return reply(400, { error: 'Invalid request.' });
    }
    const { action, channelId, pollKey, code } = body || {};
    try {
        if (action === 'status') {
            const result = await pollRequest(channelId, pollKey);
            if (result.status !== 'confirmed') return reply(200, { status: result.status });
            return reply(200, { status: 'confirmed', ...(await buildLoginPayload(result.email)) });
        }
        if (action === 'code') {
            const result = await verifyCode(channelId, pollKey, code);
            if (result.status === 'ok') return reply(200, { status: 'ok', ...(await buildLoginPayload(result.email)) });
            const messages = {
                wrong: `That code isn’t right. ${result.attemptsLeft} ${result.attemptsLeft === 1 ? 'try' : 'tries'} left.`,
                locked: `Too many wrong codes (${MAX_CODE_ATTEMPTS}). Request a new email to try again.`,
                expired: 'This code has expired. Request a new email to try again.',
                used: 'This code has already been used. Request a new email if you’re not signed in.',
                unknown: 'This sign-in request wasn’t found. Request a new email to try again.',
            };
            return reply(result.status === 'wrong' ? 400 : 410, { status: result.status, error: messages[result.status], attemptsLeft: result.attemptsLeft });
        }
        return reply(400, { error: 'Unknown action.' });
    } catch (error) {
        console.error('[auth-email]', error.message);
        return reply(500, { error: 'Something went wrong. Please try again.' });
    }
};

// /api/auth-email — the browser tab that asked for a sign-in code finishes
// signing in here, whether it came by email or text.
//
//   POST { action: 'status', channelId, pollKey }
//        → { status: 'pending' | 'expired' | 'used' | 'unknown' }, or
//          { status: 'confirmed', token, user, ownerData } once the link has
//          been opened (a backup for the real-time notification).
//   POST { action: 'code', channelId, pollKey, code }
//        → { status: 'ok', token, user, ownerData } for the right code.
//   POST { action: 'new-account', proof, name }
//        → { status: 'ok', token, user, ownerData }, an account with only a number.
//
// A confirmed number that no account signs in with gives { newNumber: { proof, phone } }
// instead of a token. The tab asks for an email, signs in with that, and then attaches the
// number with the proof (/api/sign-in-details); or makes an account without an email.
//
// The poll key is returned only to the requesting tab by /api/auth-start, so a
// code or link confirmation can't sign in any other browser.
const { buildLoginPayload, createUser, loadUser, payloadFor, pollRequest, verifyCode } = require('./email-sign-in');
const { signInLimits } = require('./sign-in-limits.mjs');
const { maskPhone, proveNumber, readProof, signInNumbers } = require('./sign-in-numbers.mjs');

const reply = (statusCode, data) => ({
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(data),
});

const ENDED = {
    locked: 'Too many wrong tries. Ask for a new code.',
    expired: 'This code has expired. Ask for a new one.',
    used: 'This code has already been used. Ask for a new one if you’re not signed in.',
    unknown: 'This sign-in request wasn’t found. Ask for a new code.',
};

/** Without an email, the number is what tells accounts on a device apart. */
const withNumber = (payload, phone) => ({ ...payload, user: { ...payload.user, signInPhone: maskPhone(phone) } });

async function finish({ email, phone }) {
    if (email) return buildLoginPayload(email);
    const record = await signInNumbers.account(phone, loadUser);
    return record ? withNumber(await payloadFor(record), phone) : { newNumber: { proof: proveNumber(phone), phone: maskPhone(phone) } };
}

function cleanName(value) {
    const name = typeof value === 'string' ? value.replace(/[\p{C}\s]+/gu, ' ').trim() : '';
    return name && name.length <= 60 && !/[<>]/.test(name) && name !== 'Deleted account' ? name : null;
}

exports.handler = async (event) => {
    if (event.httpMethod !== 'POST') return reply(405, { error: 'Method not allowed.' });
    let body;
    try {
        body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '{}');
    } catch {
        return reply(400, { error: 'Invalid request.' });
    }
    const { action, channelId, pollKey, code, proof, name } = body || {};
    const ip = String(event.headers?.['x-nf-client-connection-ip'] || '').trim() || null;
    try {
        if (action === 'status') {
            const result = await pollRequest(channelId, pollKey);
            if (result.status !== 'confirmed') return reply(200, { status: result.status });
            return reply(200, { status: 'confirmed', ...(await finish(result)) });
        }
        if (action === 'code') {
            const result = await verifyCode(channelId, pollKey, code, undefined, {
                guessEmojis: ({ address }) => signInLimits.guessEmojis({ address, ip }),
                checkText: signInNumbers.checkNumbers
            });
            if (result.status === 'ok') return reply(200, { status: 'ok', ...(await finish(result)) });
            const left = `${result.attemptsLeft} ${result.attemptsLeft === 1 ? 'try' : 'tries'} left.`;
            const error = result.status === 'wrong' ? `${result.problem || 'That code isn’t right.'} ${left}` : ENDED[result.status];
            return reply(result.status === 'wrong' ? 400 : 410, { status: result.status, error, attemptsLeft: result.attemptsLeft });
        }
        if (action === 'new-account') {
            const phone = readProof(proof);
            if (!phone) return reply(410, { status: 'expired', error: 'That took a while, so we need to check your number again.' });
            const existing = await signInNumbers.account(phone, loadUser); // pressed twice, or made in another tab
            if (existing) return reply(200, { status: 'ok', ...withNumber(await payloadFor(existing), phone) });
            const chosen = cleanName(name);
            if (!chosen) return reply(400, { error: 'Enter a name, up to 60 characters.' });
            const record = await createUser({ Name: chosen });
            await signInNumbers.attach(record.id, phone, loadUser);
            return reply(200, { status: 'ok', ...withNumber(await payloadFor(record), phone) });
        }
        return reply(400, { error: 'Unknown action.' });
    } catch (error) {
        console.error('[auth-email]', error.message);
        return reply(error.told ? error.status : 500, { error: error.told ? error.message : 'Something went wrong. Please try again.' });
    }
};

// /api/auth-start: sends a sign-in code to an email address or a phone number.
//
//   POST { email } or { phone }, emojis: true when the page can show them, siteUrl, storeId
//        → { channelId, pollKey, expiresAt, kind: 'emoji' | 'digits' | 'verify', emojis?, phone?, sender? }
//
// The tab then finishes through /api/auth-email. The answer never says whether an account exists.
const sgMail = require('@sendgrid/mail');
const { requestPlace, startByEmail, startByText } = require('./start-sign-in');
const { AIRTABLE_PAT, BASE_ID, SENDGRID_API_KEY } = process.env;

if (SENDGRID_API_KEY) sgMail.setApiKey(SENDGRID_API_KEY);

const reply = (statusCode, data) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(data) });

exports.handler = async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
    let body;
    try { body = JSON.parse(event.body || '{}') || {}; } catch { return reply(400, { error: 'Invalid request.' }); }
    const { email, phone, emojis, siteUrl, storeId } = body;
    if (!AIRTABLE_PAT || !BASE_ID || (!phone && !SENDGRID_API_KEY)) {
        console.error('[auth-start] Missing configuration:', { hasAirtablePat: !!AIRTABLE_PAT, hasBaseId: !!BASE_ID, hasSendgridKey: !!SENDGRID_API_KEY });
        return reply(500, { error: 'Server configuration error. Please contact support.' });
    }
    if (!email && !phone) return reply(400, { error: 'Email is required.' });
    // The link points at the site this request came to, never at an address supplied by the browser.
    const { ip, origin } = requestPlace(event.headers || {}, siteUrl);
    if (!origin) return reply(400, { error: 'Invalid site address.' });
    try {
        const wanted = { emojis: emojis === true, origin, ip };
        return reply(200, phone ? await startByText({ ...wanted, phone }) : await startByEmail({ ...wanted, email, storeId }));
    } catch (error) {
        if (error.told) return reply(error.status, { error: error.message });
        // Details of a refused email, without the message itself.
        console.error('[auth-start] Not sent:', { by: phone ? 'text' : 'email', name: error.name, message: error.message, code: error.code, provider: error.response?.body?.errors?.map(each => each.message) });
        return reply(500, { error: phone ? 'The text couldn’t be sent. Please try again, or use your email.' : 'Failed to send the sign-in email. Please try again.' });
    }
};

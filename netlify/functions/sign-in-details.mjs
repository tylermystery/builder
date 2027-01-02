// /api/sign-in-details: how a signed-in person signs in. Their email and number are shown only to them.
//
//   GET                                                 { email, phone }; only the number's last digits
//   POST { action: 'attach', proof }                    a number they just confirmed while signing in
//   POST { action: 'send', email | phone, emojis }      a code to one they want to add
//   POST { action: 'confirm', channelId, pollKey, code }  it is theirs: added. An email gives a new token
//   POST { action: 'remove-number' }
//
// An account always keeps a way in: a number can't be removed when there is no email. An email is added
// here only to an account that has none; changing one isn't offered.
import { getDatabase } from '@netlify/database';
import signIn from './utils/email-sign-in.js';
import start from './utils/start-sign-in.js';
import { signInLimits } from './utils/sign-in-limits.mjs';
import { maskPhone, readProof, signInNumbers } from './utils/sign-in-numbers.mjs';
import { requestUser } from './utils/wtf-directory.mjs';
import sgMail from '@sendgrid/mail';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const fail = (status, message, more) => { throw Object.assign(new Error(message), { status, told: true, more }); };
const ENDED = { locked: 'Too many wrong tries. Ask for a new code.', expired: 'That code has expired. Ask for a new one.', used: 'That code was already used. Ask for a new one.', unknown: 'Ask for a new code.' };
const TAKEN = 'That email already has an account. Sign in with it, then add this number there.';

export function createSignInDetailsHandler({ getUser = requestUser, pool = () => getDatabase().pool, users = signIn, numbers = signInNumbers, limits = signInLimits, sendEmail } = {}) {
    const show = async record => { const phone = await numbers.phoneOf(record.id); return { email: record.fields?.Email || '', phone: phone ? maskPhone(phone) : null }; };

    async function send(request, record, { email, phone, emojis, storeId }) {
        const { ip, origin } = start.requestPlace(Object.fromEntries(request.headers));
        const wanted = { emojis: emojis === true, origin, ip, link: false };
        if (phone) return start.startByText({ ...wanted, phone }, { pool: pool(), limits, numbers });
        if (record.fields?.Email) fail(409, 'Your account already has an email.');
        if (process.env.SENDGRID_API_KEY) sgMail.setApiKey(process.env.SENDGRID_API_KEY);
        return start.startByEmail({ ...wanted, email, storeId }, { pool: pool(), limits, ...(sendEmail && { send: sendEmail }) });
    }

    async function confirm(request, record, { channelId, pollKey, code }) {
        const ip = request.headers.get('x-nf-client-connection-ip');
        const result = await users.verifyCode(channelId, pollKey, code, pool(), { guessEmojis: ({ address }) => limits.guessEmojis({ address, ip }), checkText: numbers.checkNumbers });
        if (result.status === 'wrong') fail(400, `${result.problem || 'That code isn’t right.'} ${result.attemptsLeft} ${result.attemptsLeft === 1 ? 'try' : 'tries'} left.`);
        if (result.status !== 'ok') fail(410, ENDED[result.status], { ended: true });
        if (result.phone) {
            await numbers.attach(record.id, result.phone, users.loadUser);
            return show(record);
        }
        if (record.fields?.Email) fail(409, 'Your account already has an email.', { ended: true });
        // Said only now, to the person who reads that address.
        if (await users.findUserByEmail(result.email)) fail(409, TAKEN, { ended: true });
        const saved = await users.saveUserEmail(record.id, result.email);
        const { token } = await users.payloadFor(saved); // the token carries the email
        return { ...await show(saved), token };
    }

    return async function signInDetails(request) {
        if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        const user = getUser(request);
        if (!user) return json(401, { error: 'Sign in first.' });
        try {
            const record = await users.loadUser(user.userId);
            if (!record) fail(401, 'Sign in first.');
            if (request.method === 'GET') return json(200, await show(record));
            const body = await request.json().catch(() => null) || {};
            if (body.action === 'send') return json(200, await send(request, record, body));
            if (body.action === 'confirm') return json(200, await confirm(request, record, body));
            if (body.action === 'attach') {
                const phone = readProof(body.proof);
                if (!phone) fail(410, 'That took a while. Add your number under Sign-in & security.');
                await numbers.attach(record.id, phone, users.loadUser);
                return json(200, await show(record));
            }
            if (body.action === 'remove-number') {
                if (!record.fields?.Email) fail(409, 'Add an email first, or you couldn’t sign in again.');
                await numbers.forget(record.id);
                return json(200, await show(record));
            }
            return json(400, { error: 'Unknown request.' });
        } catch (error) {
            if (error.told) return json(error.status, { error: error.message, ...error.more });
            console.error('[sign-in-details]', error?.message || error);
            return json(503, { error: 'That didn’t work. Please try again.' });
        }
    };
}

export default createSignInDetailsHandler();
export const config = { path: '/api/sign-in-details' };

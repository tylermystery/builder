// Sign-in code (and link) helpers shared by auth-start, auth-confirm, auth-email
// and sign-in-details.
//
// A request is created when someone asks for a code, for an email address or a
// phone number. The code is three emojis, six digits we made, or six digits the
// text provider made ('verify'). An email also carries a link. The requesting browser tab gets back a channel
// id (for the real-time Pusher notification) and a private poll key. It is
// signed in by whichever arrives first:
//   - the link is opened (anywhere) → the request is confirmed, Pusher notifies
//     the tab, and the tab's polling picks it up even if that message was missed;
//   - the code is typed into the tab.
// Only hashes of the token, code and poll key are stored.
const crypto = require('crypto');
const fetch = require('node-fetch');
const jwt = require('jsonwebtoken');
const { makeEmojiCode } = require('./sign-in-emojis.mjs');

const REQUEST_TTL_MS = 15 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const MAX_EMOJI_ATTEMPTS = 3;
const USERS_TABLE = 'Users';
const SESSIONS_TABLE = 'Sessions';
const ITEMS_TABLE = 'tblUA4uuS8IYlhKpD';

const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const sameHash = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
    crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const isChannelId = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
const isPollKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{20,100}$/.test(value);
const normalizeCode = value => String(value ?? '').replace(/\D/g, '');
const mostAttempts = kind => (kind === 'emoji' ? MAX_EMOJI_ATTEMPTS : MAX_CODE_ATTEMPTS);

function getPool() {
    const { getDatabase } = require('@netlify/database');
    return getDatabase().pool;
}

/**
 * @param {string|null} email
 * @param {{ kind?: 'digits'|'emoji'|'verify', phone?: string }} [about] a phone number in place of the email
 * @returns also `picked` and `emojis` for an emoji code: what to send, and what to show the tab that asked
 */
async function createSignInRequest(email, pool = getPool(), { kind = 'digits', phone = null } = {}) {
    const token = crypto.randomBytes(24).toString('hex');
    const channelId = crypto.randomBytes(12).toString('hex');
    const pollKey = crypto.randomBytes(24).toString('base64url');
    const emoji = kind === 'emoji' ? makeEmojiCode() : null;
    // The provider checks a 'verify' code, so what is stored for it can't match anything.
    const code = emoji ? emoji.code : kind === 'verify' ? crypto.randomBytes(24).toString('hex') : String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(Date.now() + REQUEST_TTL_MS);
    await pool.query(
        `INSERT INTO email_sign_in_requests (channel_id, email, token_hash, code_hash, poll_key_hash, expires_at, phone, code_kind)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [channelId, email, hash(token), hash(`${channelId}:${code}`), hash(pollKey), expiresAt, phone, kind],
    );
    return { token, channelId, pollKey, code, expiresAt, kind, ...(emoji && { picked: emoji.picked, emojis: emoji.emojis }) };
}

// Marks a link token as confirmed. Returns { status, request } where status is
// 'confirmed' | 'already' | 'expired' | 'unknown'.
async function confirmByToken(token, pool = getPool()) {
    if (typeof token !== 'string' || !/^[a-f0-9]{32,64}$/.test(token)) return { status: 'unknown' };
    const { rows } = await pool.query(
        `UPDATE email_sign_in_requests SET confirmed_at = COALESCE(confirmed_at, now())
         WHERE token_hash = $1 AND expires_at > now() AND confirmed_at IS NULL AND delivered_at IS NULL
         RETURNING id, channel_id, email, phone`,
        [hash(token)],
    );
    if (rows[0]) return { status: 'confirmed', request: rows[0] };
    const existing = await pool.query('SELECT id, expires_at, confirmed_at, delivered_at FROM email_sign_in_requests WHERE token_hash = $1', [hash(token)]);
    const row = existing.rows[0];
    if (!row) return { status: 'unknown' };
    if (row.confirmed_at || row.delivered_at) return { status: 'already' };
    return { status: 'expired' };
}

async function loadForBrowser(channelId, pollKey, pool) {
    if (!isChannelId(channelId) || !isPollKey(pollKey)) return null;
    const { rows } = await pool.query(
        'SELECT id, email, phone, code_kind, poll_key_hash, code_hash, code_attempts, expires_at, confirmed_at, delivered_at FROM email_sign_in_requests WHERE channel_id = $1',
        [channelId],
    );
    const row = rows[0];
    return row && sameHash(row.poll_key_hash, hash(pollKey)) ? row : null;
}

const whose = row => (row.phone ? { phone: row.phone } : { email: row.email });

// Hands the session to the requesting browser exactly once.
async function markDelivered(id, pool) {
    const { rows } = await pool.query(
        `UPDATE email_sign_in_requests SET delivered_at = now(), confirmed_at = COALESCE(confirmed_at, now())
         WHERE id = $1 AND delivered_at IS NULL RETURNING email, phone`,
        [id],
    );
    return rows[0] ? whose(rows[0]) : null;
}

// Polling from the requesting tab. Returns { status, email? or phone? } where status is
// 'pending' | 'confirmed' | 'used' | 'expired' | 'unknown'.
async function pollRequest(channelId, pollKey, pool = getPool()) {
    const row = await loadForBrowser(channelId, pollKey, pool);
    if (!row) return { status: 'unknown' };
    if (row.delivered_at) return { status: 'used' };
    if (!row.confirmed_at) return { status: new Date(row.expires_at) > new Date() ? 'pending' : 'expired' };
    const who = await markDelivered(row.id, pool);
    return who ? { status: 'confirmed', ...who } : { status: 'used' };
}

// Code entry from the requesting tab. Returns { status, email? or phone?, attemptsLeft? }
// where status is 'ok' | 'wrong' | 'locked' | 'expired' | 'used' | 'unknown'.
//   guessEmojis({ address })  counts a guess; see sign-in-limits.mjs
//   checkText(phone, digits)  asks the text provider; null when right, or what to say
async function verifyCode(channelId, pollKey, code, pool = getPool(), { guessEmojis, checkText } = {}) {
    const row = await loadForBrowser(channelId, pollKey, pool);
    if (!row) return { status: 'unknown' };
    if (row.delivered_at) return { status: 'used' };
    if (new Date(row.expires_at) <= new Date()) return { status: 'expired' };
    const kind = row.code_kind || 'digits';
    const most = mostAttempts(kind);
    const takeBack = kind === 'emoji' ? await guessEmojis({ address: row.email || row.phone }) : null;
    if (kind === 'emoji' && !takeBack) return { status: 'locked' };
    // Count the attempt atomically before comparing, so parallel guesses can't
    // exceed the limit.
    const { rows } = await pool.query(
        `UPDATE email_sign_in_requests SET code_attempts = code_attempts + 1
         WHERE id = $1 AND delivered_at IS NULL AND code_attempts < $2 RETURNING code_attempts`,
        [row.id, most],
    );
    if (!rows[0]) return { status: 'locked' };
    const entered = kind === 'emoji' ? String(code ?? '').slice(0, 60) : normalizeCode(code);
    const problem = kind === 'verify' && entered.length === 6 ? await checkText(row.phone, entered) : null;
    const right = kind === 'verify' ? entered.length === 6 && !problem
        : (kind === 'emoji' || entered.length === 6) && sameHash(row.code_hash, hash(`${channelId}:${entered}`));
    if (!right) {
        const attemptsLeft = most - rows[0].code_attempts;
        return attemptsLeft > 0 ? { status: 'wrong', attemptsLeft, ...(problem && { problem }) } : { status: 'locked' };
    }
    await takeBack?.().catch(error => console.error('[sign-in] Guess not taken back:', error.message));
    const who = await markDelivered(row.id, pool);
    return who ? { status: 'ok', ...who } : { status: 'used' };
}

async function airtable(path, init = {}) {
    const { AIRTABLE_PAT, BASE_ID } = process.env;
    return fetch(`https://api.airtable.com/v0/${BASE_ID}/${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${AIRTABLE_PAT}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    });
}

async function findUserByEmail(email) {
    const safeEmail = String(email).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const userRes = await airtable(`${encodeURIComponent(USERS_TABLE)}?filterByFormula=${encodeURIComponent(`AND({Email}='${safeEmail}')`)}`);
    if (!userRes.ok) throw new Error('Could not look up the account.');
    return (await userRes.json()).records?.[0] || null;
}

/** An account's record, or null when it is gone. */
async function loadUser(userId) {
    const response = await airtable(`${encodeURIComponent(USERS_TABLE)}/${encodeURIComponent(userId)}`);
    if (response.status === 404 || response.status === 403) return null;
    if (!response.ok) throw new Error('Could not look up the account.');
    return response.json();
}

async function createUser(fields) {
    const response = await airtable(encodeURIComponent(USERS_TABLE), { method: 'POST', body: JSON.stringify({ records: [{ fields }] }) });
    if (!response.ok) throw new Error('Could not create the account.');
    return (await response.json()).records[0];
}

async function saveUserEmail(userId, email) {
    const response = await airtable(`${encodeURIComponent(USERS_TABLE)}/${encodeURIComponent(userId)}`, { method: 'PATCH', body: JSON.stringify({ fields: { Email: email } }) });
    if (!response.ok) throw new Error('Could not save the email.');
    return response.json();
}

// Finds (or creates) the user for `email` and returns the same sign-in payload
// the app has always received: { token, user, ownerData }.
async function buildLoginPayload(email) {
    return payloadFor(await findUserByEmail(email) || await createUser({ Email: email, Name: email.split('@')[0] }));
}

async function payloadFor(userRecord) {
    const userId = userRecord.id;

    const ownerData = { isOwner: false, ownerDashboardId: null, ownedStoreId: null };
    const ownedStoreId = userRecord.fields.OwnedStore?.[0];
    const sessionIds = userRecord.fields['Associated Sessions'] || [];
    const idsQuery = formula => `${ITEMS_TABLE}?filterByFormula=${encodeURIComponent(formula)}&fields[]=`;
    const [storeRes, sessionsRes, likedRes, rsvpRes] = await Promise.all([
        ownedStoreId ? airtable(`Stores/${ownedStoreId}`) : null,
        sessionIds.length
            ? airtable(`${encodeURIComponent(SESSIONS_TABLE)}?fields[]=Name&filterByFormula=${encodeURIComponent(`OR(${sessionIds.map(id => `RECORD_ID()='${id}'`).join(',')})`)}`)
            : null,
        airtable(idsQuery(`FIND('${userId}', ARRAYJOIN({Liked By Users}))`)),
        airtable(idsQuery(`FIND('${userId}', ARRAYJOIN({RSVPs}))`)),
    ]);
    if (ownedStoreId) {
        ownerData.ownedStoreId = ownedStoreId;
        if (storeRes?.ok) {
            const store = await storeRes.json();
            if (store.fields?.OwnerDashboardID) {
                ownerData.isOwner = true;
                ownerData.ownerDashboardId = store.fields.OwnerDashboardID;
            }
        }
    }
    const ids = async res => (res?.ok ? ((await res.json()).records || []).map(record => record.id) : []);
    const associatedSessions = sessionsRes?.ok
        ? ((await sessionsRes.json()).records || []).map(rec => ({ id: rec.id, name: rec.fields.Name || 'Unnamed Session' }))
        : [];

    const token = jwt.sign(
        { userId, name: userRecord.fields.Name, email: userRecord.fields.Email, isOwner: ownerData.isOwner },
        process.env.JWT_SECRET,
        { expiresIn: '30d' },
    );
    return {
        token,
        user: {
            id: userId,
            name: userRecord.fields.Name,
            email: userRecord.fields.Email,
            phoneNumber: userRecord.fields.Phone || '',
            notificationFrequency: userRecord.fields.NotificationFrequency || null,
            likedItemIds: await ids(likedRes),
            rsvpdItemIds: await ids(rsvpRes),
            associatedSessions,
        },
        ownerData,
    };
}

module.exports = {
    MAX_CODE_ATTEMPTS, REQUEST_TTL_MS, mostAttempts, payloadFor, findUserByEmail, loadUser, createUser, saveUserEmail, buildLoginPayload, confirmByToken, createSignInRequest, hash, isChannelId, pollRequest, verifyCode,
};

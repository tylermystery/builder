// Email sign-in (magic link + 6-digit code) helpers shared by auth-start,
// auth-confirm and auth-email.
//
// A request is created when someone asks for a sign-in email. The email carries
// both a link and a 6-digit code. The requesting browser tab gets back a channel
// id (for the real-time Pusher notification) and a private poll key. It is
// signed in by whichever arrives first:
//   - the link is opened (anywhere) → the request is confirmed, Pusher notifies
//     the tab, and the tab's polling picks it up even if that message was missed;
//   - the code is typed into the tab.
// Only hashes of the token, code and poll key are stored.
const crypto = require('crypto');
const fetch = require('node-fetch');
const jwt = require('jsonwebtoken');

const REQUEST_TTL_MS = 15 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const USERS_TABLE = 'Users';
const SESSIONS_TABLE = 'Sessions';
const ITEMS_TABLE = 'tblUA4uuS8IYlhKpD';

const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const sameHash = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
    crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const isChannelId = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
const isPollKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{20,100}$/.test(value);
const normalizeCode = value => String(value ?? '').replace(/\D/g, '');

function getPool() {
    const { getDatabase } = require('@netlify/database');
    return getDatabase().pool;
}

async function createSignInRequest(email, pool = getPool()) {
    const token = crypto.randomBytes(24).toString('hex');
    const channelId = crypto.randomBytes(12).toString('hex');
    const pollKey = crypto.randomBytes(24).toString('base64url');
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(Date.now() + REQUEST_TTL_MS);
    await pool.query(
        `INSERT INTO email_sign_in_requests (channel_id, email, token_hash, code_hash, poll_key_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [channelId, email, hash(token), hash(`${channelId}:${code}`), hash(pollKey), expiresAt],
    );
    return { token, channelId, pollKey, code, expiresAt };
}

// Marks a link token as confirmed. Returns { status, request } where status is
// 'confirmed' | 'already' | 'expired' | 'unknown'.
async function confirmByToken(token, pool = getPool()) {
    if (typeof token !== 'string' || !/^[a-f0-9]{32,64}$/.test(token)) return { status: 'unknown' };
    const { rows } = await pool.query(
        `UPDATE email_sign_in_requests SET confirmed_at = COALESCE(confirmed_at, now())
         WHERE token_hash = $1 AND expires_at > now() AND confirmed_at IS NULL AND delivered_at IS NULL
         RETURNING id, channel_id, email`,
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
        'SELECT id, email, poll_key_hash, code_hash, code_attempts, expires_at, confirmed_at, delivered_at FROM email_sign_in_requests WHERE channel_id = $1',
        [channelId],
    );
    const row = rows[0];
    return row && sameHash(row.poll_key_hash, hash(pollKey)) ? row : null;
}

// Hands the session to the requesting browser exactly once.
async function markDelivered(id, pool) {
    const { rows } = await pool.query(
        `UPDATE email_sign_in_requests SET delivered_at = now(), confirmed_at = COALESCE(confirmed_at, now())
         WHERE id = $1 AND delivered_at IS NULL RETURNING email`,
        [id],
    );
    return rows[0]?.email || null;
}

// Polling from the requesting tab. Returns { status, email? } where status is
// 'pending' | 'confirmed' | 'used' | 'expired' | 'unknown'.
async function pollRequest(channelId, pollKey, pool = getPool()) {
    const row = await loadForBrowser(channelId, pollKey, pool);
    if (!row) return { status: 'unknown' };
    if (row.delivered_at) return { status: 'used' };
    if (!row.confirmed_at) return { status: new Date(row.expires_at) > new Date() ? 'pending' : 'expired' };
    const email = await markDelivered(row.id, pool);
    return email ? { status: 'confirmed', email } : { status: 'used' };
}

// Code entry from the requesting tab. Returns { status, email?, attemptsLeft? }
// where status is 'ok' | 'wrong' | 'locked' | 'expired' | 'used' | 'unknown'.
async function verifyCode(channelId, pollKey, code, pool = getPool()) {
    const digits = normalizeCode(code);
    const row = await loadForBrowser(channelId, pollKey, pool);
    if (!row) return { status: 'unknown' };
    if (row.delivered_at) return { status: 'used' };
    if (new Date(row.expires_at) <= new Date()) return { status: 'expired' };
    // Count the attempt atomically before comparing, so parallel guesses can't
    // exceed the limit.
    const { rows } = await pool.query(
        `UPDATE email_sign_in_requests SET code_attempts = code_attempts + 1
         WHERE id = $1 AND delivered_at IS NULL AND code_attempts < $2 RETURNING code_attempts`,
        [row.id, MAX_CODE_ATTEMPTS],
    );
    if (!rows[0]) return { status: 'locked' };
    if (digits.length !== 6 || !sameHash(row.code_hash, hash(`${channelId}:${digits}`))) {
        const attemptsLeft = MAX_CODE_ATTEMPTS - rows[0].code_attempts;
        return attemptsLeft > 0 ? { status: 'wrong', attemptsLeft } : { status: 'locked' };
    }
    const email = await markDelivered(row.id, pool);
    return email ? { status: 'ok', email } : { status: 'used' };
}

async function airtable(path, init = {}) {
    const { AIRTABLE_PAT, BASE_ID } = process.env;
    return fetch(`https://api.airtable.com/v0/${BASE_ID}/${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${AIRTABLE_PAT}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    });
}

// Finds (or creates) the user for `email` and returns the same sign-in payload
// the app has always received: { token, user, ownerData }.
async function buildLoginPayload(email) {
    const safeEmail = String(email).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const userRes = await airtable(`${encodeURIComponent(USERS_TABLE)}?filterByFormula=${encodeURIComponent(`AND({Email}='${safeEmail}')`)}`);
    if (!userRes.ok) throw new Error('Could not look up the account.');
    const userData = await userRes.json();
    let userRecord = userData.records?.[0];
    if (!userRecord) {
        const createRes = await airtable(encodeURIComponent(USERS_TABLE), {
            method: 'POST',
            body: JSON.stringify({ records: [{ fields: { Email: email, Name: email.split('@')[0], NotificationFrequency: 'Real-Time' } }] }),
        });
        if (!createRes.ok) throw new Error('Could not create the account.');
        userRecord = (await createRes.json()).records[0];
    }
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
            notificationFrequency: userRecord.fields.NotificationFrequency || 'None',
            likedItemIds: await ids(likedRes),
            rsvpdItemIds: await ids(rsvpRes),
            associatedSessions,
        },
        ownerData,
    };
}

module.exports = {
    MAX_CODE_ATTEMPTS, REQUEST_TTL_MS, buildLoginPayload, confirmByToken, createSignInRequest, hash, isChannelId, pollRequest, verifyCode,
};

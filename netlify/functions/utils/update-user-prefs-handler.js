
const fetch = require('node-fetch');
const jwt = require('jsonwebtoken');
const { isSnapshotFavoriteId, manualFavoriteSnapshot, listManualFavorites, setManualFavorite } = require('./manual-item-favorites');

const { AIRTABLE_PAT, BASE_ID, JWT_SECRET } = process.env;

const USERS_TABLE = 'Users';
const ITEMS_TABLE = 'tblUA4uuS8IYlhKpD';
const LIKED_BY_FIELD = 'Liked By Users';
const NAME_FIELD = 'Name';

// --- Helper: Toggle Like Logic ---
async function requestCatalogFavorites(url, stage, options = {}) {
    try {
        const response = await fetch(url, {
            ...options,
            headers: { Authorization: `Bearer ${AIRTABLE_PAT}`, 'Content-Type': 'application/json' }
        });
        if (!response.ok) throw Object.assign(new Error('Catalog request failed'), { upstreamStatus: response.status });
        return await response.json();
    } catch (error) {
        console.error('[Favorites] Catalog request failed', { stage, status: error.upstreamStatus || 'network-or-response' });
        throw error;
    }
}

async function handleToggleLike(userId, itemId, desiredState) {
    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEMS_TABLE}/${itemId}`;
    const item = await requestCatalogFavorites(url, 'read-item');
    const likedUserIds = item.fields?.[LIKED_BY_FIELD] || [];
    const previouslyLiked = likedUserIds.includes(userId);
    const liked = desiredState ?? !previouslyLiked;
    if (liked !== previouslyLiked) {
        const updatedUserIds = liked ? [...likedUserIds, userId] : likedUserIds.filter(id => id !== userId);
        await requestCatalogFavorites(url, 'write-item', {
            method: 'PATCH',
            body: JSON.stringify({ fields: { [LIKED_BY_FIELD]: updatedUserIds } })
        });
    }
    return { success: true, liked };
}

// --- Account profile: name and email updates ---
const FREQUENCIES = ['Real-Time', 'Digest', 'None'];
const badRequest = message => Object.assign(new Error(message), { status: 400 });

function cleanName(value) {
    const name = typeof value === 'string' ? value.replace(/[\p{C}\s]+/gu, ' ').trim() : '';
    if (!name) throw badRequest('Please enter a name.');
    if (name.length > 60) throw badRequest('Please use a name of 60 characters or fewer.');
    if (/[<>]/.test(name)) throw badRequest('Names can’t include < or >.');
    return name;
}

async function userRecord(userId, init = {}) {
    const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${USERS_TABLE}/${encodeURIComponent(userId)}`, {
        ...init,
        headers: { Authorization: `Bearer ${AIRTABLE_PAT}`, 'Content-Type': 'application/json' }
    });
    if (!response.ok) {
        console.error('[Account] User request failed', { method: init.method || 'GET', status: response.status });
        throw Object.assign(new Error('Could not reach your account settings. Please try again.'), { upstreamStatus: response.status });
    }
    return response.json();
}

// notificationFrequency is null for someone who has never chosen (they get the daily
// digest), so the account window can ask them. The sign-in token carries the name, so a token with an
// outdated name is replaced (its expiry stays the same).
function profileResult(record, claims) {
    // Deleted at their request (account-deletion.mjs): whoever is still signed in with it is signed out.
    if (record.fields?.Name === 'Deleted account' && !record.fields.Email) return { user: { name: '', deleted: true } };
    const name = record.fields?.Name || claims.name || '';
    return {
        user: { name, notificationFrequency: record.fields?.NotificationFrequency || null },
        ...(name !== claims.name && { token: jwt.sign({ ...claims, name }, JWT_SECRET) })
    };
}

// Changes only the settings that were sent.
async function handleUpdatePrefs(claims, { name, frequency, phone }) {
    const fields = {};
    if (name !== undefined) fields.Name = cleanName(name);
    if (frequency !== undefined) {
        if (!FREQUENCIES.includes(frequency)) throw badRequest('Choose how often to get email updates.');
        fields.NotificationFrequency = frequency;
    }
    if (typeof phone === 'string' && phone.trim()) fields.PhoneNumber = phone.trim();
    if (!Object.keys(fields).length) throw badRequest('Nothing to save.');
    const save = extra => userRecord(claims.userId, { method: 'PATCH', body: JSON.stringify({ fields, ...extra }) });
    // Airtable refuses a choice its list doesn't have yet unless it may add it. Only FREQUENCIES get here.
    const record = await save().catch(error => {
        if (error.upstreamStatus !== 422 || frequency === undefined) throw error;
        return save({ typecast: true });
    });
    if (frequency !== undefined) { // they chose, so the app needn't ask (email-updates.mjs)
        await import('./email-updates.mjs').then(({ markAsked }) => markAsked(claims.userId))
            .catch(error => console.warn('[Account] Saved, but may ask again:', error.message));
    }
    return { message: 'Saved.', ...profileResult(record, claims) };
}

// --- NEW HELPER: Get User Data (Likes) ---
async function handleGetUserData(userId) {
    const likedItemIds = [];
    const query = new URLSearchParams({ 'fields[]': LIKED_BY_FIELD, filterByFormula: `COUNTA({${LIKED_BY_FIELD}})>0` });
    let pages = 0;
    do {
        const page = await requestCatalogFavorites(`https://api.airtable.com/v0/${BASE_ID}/${ITEMS_TABLE}?${query}`, 'list');
        pages++;
        for (const record of page.records) {
            const linkedUserIds = record.fields?.[LIKED_BY_FIELD];
            if (Array.isArray(linkedUserIds) && linkedUserIds.includes(userId)) likedItemIds.push(record.id);
        }
        if (page.offset) query.set('offset', page.offset);
        else query.delete('offset');
    } while (query.has('offset'));
    console.log('[Favorites] Catalog favorites loaded', { count: likedItemIds.length, pages });
    return { likedItemIds };
}
// --- END NEW HELPER ---


// --- Main Handler ---
exports.handler = async (event) => {
  console.log(`[func-combo] Handler invoked. Method: ${event.httpMethod}. Path: ${event.path}. Body length: ${event.body ? event.body.length : 'N/A'}`);
  let body;
  try {
      body = JSON.parse(event.body);
  } catch (parseError) {
       // --- MODIFICATION: Handle GET request with no body ---
       if (event.httpMethod === 'GET') {
           body = {}; // Create empty body for GET
       } else {
           console.error('[func-combo] Error parsing request body:', parseError);
           return {
               statusCode: 400,
               headers: { 'Content-Type': 'application/json' },
               body: JSON.stringify({ error: 'Invalid request body.' })
           };
       }
       // --- END MODIFICATION ---
  }

  // --- MODIFICATION: Allow GET requests ---
  if (event.httpMethod !== 'POST' && event.httpMethod !== 'GET') {
    console.log(`[func-combo] Method Not Allowed: ${event.httpMethod}`);
    return { statusCode: 405, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }
  // --- END MODIFICATION ---

  const authHeader = event.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    console.log('[func-combo] Unauthorized: Missing or invalid token format.');
    return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized: Missing or invalid token' }) };
  }
  const token = authHeader.split(' ')[1];
  let userId;
  let claims;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    claims = decoded;
    userId = decoded.userId;
    if (!userId) throw new Error('Invalid token payload (missing userId).');
  } catch (error) {
    console.error('[func-combo] JWT Verification Error:', error.message);
    return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized: Invalid or expired token.' }) };
  }

  try {
    // --- MODIFICATION: Get action from query param for GET, body for POST ---
    let action;
    if (event.httpMethod === 'GET') {
        action = event.queryStringParameters?.action;
    } else {
        action = body.action;
    }
    // --- END MODIFICATION ---
    
    console.log(`[func-combo] Action received: ${action}`);

    let result;

    if (action === 'toggle-like') {
      if (event.httpMethod !== 'POST') throw new Error('toggle-like action requires POST method.');
      const { itemId, liked } = body;
      if (typeof itemId !== 'string' || !/^rec[\w]{1,80}$/.test(itemId) || (liked !== undefined && typeof liked !== 'boolean')) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Invalid catalog favorite.' }) };
      }
      result = await handleToggleLike(userId, itemId, liked);

    } else if (action === 'manual-favorites' && event.httpMethod === 'GET') {
      result = { records: await listManualFavorites(userId) };

    } else if (action === 'manual-favorites' && event.httpMethod === 'POST') {
      const { itemId, liked, record } = body;
      const validId = isSnapshotFavoriteId(itemId);
      const snapshot = liked === true && validId ? manualFavoriteSnapshot(itemId, record) : null;
      if (!validId || typeof liked !== 'boolean' || (liked && !snapshot)) {
        console.warn('[Favorites] Rejected snapshot favorite', { validId, hasSnapshot: !!snapshot });
        return { statusCode: 400, body: JSON.stringify({ error: 'Invalid item snapshot.' }) };
      }
      result = await setManualFavorite(userId, itemId, liked, snapshot);

    } else if (action === 'update-prefs') {
      if (event.httpMethod !== 'POST') throw new Error('update-prefs action requires POST method.');
      result = await handleUpdatePrefs(claims, body);

    } else if (action === 'get-profile' && event.httpMethod === 'GET') {
      result = profileResult(await userRecord(userId), claims);

    // --- MODIFICATION: Add new action handler ---
    } else if (action === 'get-user-data') {
      if (event.httpMethod !== 'GET') throw new Error('get-user-data action requires GET method.');
      result = await handleGetUserData(userId);
    // --- END MODIFICATION ---

    } else {
        console.warn(`[func-combo] Unknown action received: ${action}`);
        throw new Error(`Unknown action: ${action}`);
    }

    console.log(`[func-combo] Action '${action}' processed successfully. Sending response.`);
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        ...(['manual-favorites', 'get-user-data', 'toggle-like', 'get-profile', 'update-prefs'].includes(action) && { 'Cache-Control': 'private, no-store' })
      },
      body: JSON.stringify(result)
    };

  } catch (error) {
    const action = body?.action || event.queryStringParameters?.action;
    if (['manual-favorites', 'get-user-data', 'toggle-like'].includes(action)) {
      const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,30}$/.test(error.code) ? error.code : undefined;
      console.error('[Favorites] Request failed', {
        action, method: event.httpMethod, code,
        ...(action === 'manual-favorites' && { databaseConfigured: Boolean(process.env.NETLIFY_DB_URL) })
      });
      return { statusCode: 500, body: JSON.stringify({ error: 'Could not update or load your favorites. Please try again.' }) };
    }
    console.error(`[func-combo] Handler Error processing action '${body?.action || event.queryStringParameters?.action || 'unknown'}':`, error);
    return {
      statusCode: error.status || 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: error.message || 'An internal server error occurred.' })
    };
  }
};

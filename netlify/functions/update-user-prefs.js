// REPLACE THE ENTIRE CONTENTS of netlify/functions/update-user-prefs.js with this:

const fetch = require('node-fetch');
const jwt = require('jsonwebtoken');
const { isSnapshotFavoriteId, manualFavoriteSnapshot, listManualFavorites, setManualFavorite } = require('./utils/manual-item-favorites');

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

// --- Helper: Update Prefs Logic ---
async function handleUpdatePrefs(userId, phone, frequency) {
     console.log(`[func-combo] handleUpdatePrefs: User ${userId} updating prefs. Freq: ${frequency}, Phone: ${phone}`);
    console.log(`[func-combo] handleUpdatePrefs: Using BASE_ID: ${BASE_ID}`);
    console.log(`[func-combo] handleUpdatePrefs: Using USERS_TABLE: ${USERS_TABLE}`);
    const maskedPAT = AIRTABLE_PAT ? `${AIRTABLE_PAT.substring(0, 5)}...${AIRTABLE_PAT.substring(AIRTABLE_PAT.length - 5)}` : 'undefined/missing!';
    console.log(`[func-combo] handleUpdatePrefs: Using AIRTABLE_PAT (masked): ${maskedPAT}`);
     if (!AIRTABLE_PAT || !BASE_ID) console.error("[func-combo] CRITICAL: AIRTABLE_PAT or BASE_ID environment variable is missing!");

    const payload = {
      records: [{
        id: userId,
        fields: {
          'PhoneNumber': phone || null,
          'NotificationFrequency': frequency,
        }
      }]
    };
    console.log('[func-combo] handleUpdatePrefs: Patch payload:', JSON.stringify(payload));

    const patchUrl = `https://api.airtable.com/v0/${BASE_ID}/${USERS_TABLE}`;
    console.log(`[func-combo] handleUpdatePrefs: Patching user URL: ${patchUrl}`);

    let response;
    try {
        response = await fetch(patchUrl, {
          method: 'PATCH',
          headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
    } catch (fetchError) {
         console.error(`[func-combo] handleUpdatePrefs: Network error during patch user: ${fetchError.message}`);
        throw new Error(`Network error patching user ${userId} preferences: ${fetchError.message}`);
    }

    if (!response.ok) {
      const errorStatus = response.status;
      const errorData = await response.json();
      console.error(`[func-combo] handleUpdatePrefs: Airtable patch user failed. Status: ${errorStatus}`, errorData);
      const message = errorData?.error?.message || `Airtable API Error: ${response.statusText}`;
      throw new Error(message);
    }

    console.log(`[func-combo] handleUpdatePrefs: Successfully patched user ${userId}. Status: ${response.status}`);
    const responseData = await response.json();
    if (!responseData.records || responseData.records.length === 0) {
        console.error('[func-combo] handleUpdatePrefs: Airtable PATCH response did not contain updated records:', responseData);
        throw new Error('Failed to retrieve updated user preferences from Airtable response.');
    }
    const updatedUser = responseData.records[0];

    return {
        message: 'Preferences updated successfully.',
        user: {
            phoneNumber: updatedUser.fields?.PhoneNumber || '',
            notificationFrequency: updatedUser.fields?.NotificationFrequency || 'None'
        }
    };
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
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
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
      const { phone, frequency } = body;
       if (!['Real-Time', 'Digest', 'None'].includes(frequency)) {
          throw new Error(`Invalid frequency value: ${frequency}`);
       }
      result = await handleUpdatePrefs(userId, phone, frequency);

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
        ...(['manual-favorites', 'get-user-data', 'toggle-like'].includes(action) && { 'Cache-Control': 'private, no-store' })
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
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: error.message || 'An internal server error occurred.' })
    };
  }
};

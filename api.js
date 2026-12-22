// FILE: api.js (REPLACE ENTIRE FILE)

import { state, invalidateRecordsIndex, getRecordById } from './state.js';
import { paymentTotal, preserveManualPayments } from './utils/paymentHistory.mjs';
import { isLocalManualItem } from './utils/storeTaxonomy.mjs';
import { upsertProjectTask, removeProjectTask, rehomeProjectTask } from './utils/projectTasks.js';
import { planOnlyTaskItemId } from './utils/taskItemIds.mjs';
import { getOpenConversationSnapshotForSave } from './utils/openConversations.js';
import { mergeSessionData, safeClone, deepEqual, describePlanChanges, hasMeaningfulDifference } from './utils/planMerge.js';
import { isPlanReadOnly, blockIfReadOnly } from './utils/planAccess.js';
import { isPlanItemInstanceId, refreshPlanItemInstanceOptions, setCatalogOptions, setPlanOnlyOptions } from './utils/planItemInstances.js';
import { isSavedPlanBlank } from './utils/planBlank.js';
import { planWriteError, planWriteFetch as fetch } from './utils/planWriteFetch.js';
import { CONSTANTS, CLOUDINARY_CLOUD_NAME } from './config.js';
import { parseOptions, getShopUrlParam } from './utils.js';
import { log } from './utils/debug.js';
import { debugLog } from './utils/debug-panel.js';
import { serializeIterations, deserializeIterations } from './components/refinementHandler.js';
// Conversations are components of a plan, so the background needs to know which ones exist.
// planAtmosphere pulls in nothing from api.js, so this import introduces no cycle.
import {
    registerChatThread,
    syncChatThreadsFromMessages,
    scheduleAtmosphereRefresh,
} from './components/planAtmosphere.js';
import {
    cacheItems, getCachedItems,
    cacheStores, getCachedStores,
    cacheSession, getCachedSession,
    enqueueWrite, setAirtableStatus, isAirtableOnline,
    startHealthChecks, onAirtableStatusChange,
    checkAirtableHealth, getPendingWriteCount,
    getCacheInfo, flushWriteQueue
} from './utils/airtableCache.js';

// Re-export cache utilities for use by main.js and other modules
export { isAirtableOnline, onAirtableStatusChange, getCacheInfo, getPendingWriteCount, flushWriteQueue };

const PERSONAL_ACCESS_TOKEN = 'patI1bum8NZvXmYV5.9961c676b00f5e5a9f006c6c26d1ba93ecde2b489f419a68d2a1cb43ff781c57';
const BASE_ID = 'app5yTznb3R5YNUFw';
const TABLE_ID = 'tblUA4uuS8IYlhKpD'; // Items Table
const SESSIONS_TABLE_NAME = 'Sessions';
const STORES_TABLE_NAME = 'Stores';
const ITEM_MESSAGES_TABLE_NAME = 'Messages'; // Renamed from ItemMessages for clarity with CRM

// --- NEW AI-RELATED CONSTANTS (Defined Once) ---
const IMAGE_GALLERY_TABLE_NAME = 'Image_Gallery';
const HISTORICAL_PRODUCTS_TABLE_NAME = 'Historical_Products';
// --------------------------------

// --- PHASE 3: TASKS TABLE ---
const TASKS_TABLE_NAME = 'Tasks';
// --------------------------------

// --- API Timeout Configuration ---
const API_TIMEOUT_MS = 15000; // 15 second timeout for API calls

/**
 * Fetch with timeout wrapper to prevent indefinite hangs
 * @param {string} url - The URL to fetch
 * @param {Object} options - Fetch options
 * @param {number} timeoutMs - Timeout in milliseconds (default: API_TIMEOUT_MS)
 * @returns {Promise<Response>} - Fetch response
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = API_TIMEOUT_MS) {
    // Defensive: validate inputs
    if (!url || typeof url !== 'string') {
        throw new Error('fetchWithTimeout: Invalid URL provided');
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
        console.warn(`[API DEBUG] Fetch timeout after ${timeoutMs}ms for URL: ${url.substring(0, 100)}...`);
        controller.abort();
    }, timeoutMs);

    try {
        const response = await fetch(url, {
            ...options,
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        return response;
    } catch (error) {
        clearTimeout(timeoutId);
        if (error.name === 'AbortError') {
            console.error(`[API DEBUG] Request aborted due to timeout: ${url.substring(0, 100)}...`);
            throw new Error(`Request timed out after ${timeoutMs}ms`);
        }
        throw error;
    }
}
// --------------------------------

/**
 * Fetch wrapper with automatic retry + exponential backoff for 429 rate limit responses.
 * Used by client-side AI function callers to gracefully handle server-side rate limits.
 * Does NOT retry if the server signals quota exhaustion (quotaExhausted: true).
 * @param {string} url - The URL to fetch
 * @param {object} options - Fetch options
 * @param {number} maxRetries - Maximum number of retries (default: 1)
 * @returns {Promise<Response>}
 */
async function fetchWithClientRetry(url, options, maxRetries = 1) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const response = await fetch(url, options);
        if (response.status === 429 && attempt < maxRetries) {
            // Check if server says quota is exhausted (don't retry)
            try {
                const cloned = response.clone();
                const data = await cloned.json();
                if (data.quotaExhausted) {
                    log('API', `Quota exhausted on ${url}. Not retrying.`);
                    return response;
                }
            } catch (e) { /* ignore parse errors, fall through to retry */ }
            const backoffMs = Math.min(2000 * Math.pow(2, attempt) + Math.random() * 1000, 6000);
            log('API', `Rate limited (429) on ${url}. Retry ${attempt + 1}/${maxRetries} after ${Math.round(backoffMs)}ms`);
            await new Promise(resolve => setTimeout(resolve, backoffMs));
            continue;
        }
        return response;
    }
}

// --- Airtable fetch with retry for transient 500 errors ---
/**
 * Fetch wrapper that retries on Airtable 500 (SERVER_ERROR) responses with exponential backoff.
 * Airtable occasionally returns transient 500s that resolve on retry.
 * @param {string} url - The URL to fetch
 * @param {object} options - Fetch options
 * @param {number} maxRetries - Maximum retries on 500 (default: 3)
 * @returns {Promise<Response>}
 */
async function fetchWithAirtableRetry(url, options, maxRetries = 2) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const response = await fetch(url, options);
        if (response.status === 500 && attempt < maxRetries) {
            const backoffMs = Math.min(1000 * Math.pow(2, attempt) + Math.random() * 500, 5000);
            console.warn(`[AIRTABLE RETRY] 500 error on attempt ${attempt + 1}/${maxRetries + 1}. Retrying in ${Math.round(backoffMs)}ms... URL: ${url.substring(0, 80)}...`);
            await new Promise(resolve => setTimeout(resolve, backoffMs));
            continue;
        }
        if (attempt > 0 && response.ok) {
            console.log(`[AIRTABLE RETRY] ✅ Succeeded on attempt ${attempt + 1} for: ${url.substring(0, 80)}...`);
        }
        return response;
    }
}
// --------------------------------

export async function fetchPlansForUser(userId, includeFullDetails = false) {
    console.log(`[PLANS-FETCH] ========== fetchPlansForUser START ==========`);
    console.log(`[PLANS-FETCH] userId: ${userId}, includeFullDetails: ${includeFullDetails}`);
    if (!userId) {
        console.log(`[PLANS-FETCH] No userId provided, returning empty array.`);
        return [];
    }

    // Check if user is a store owner
    const isStoreOwner = state.session.user.isOwner;
    const ownedStoreId = state.session.user.ownedStoreId;

    let formula;
    if (isStoreOwner && ownedStoreId) {
        // If user is a store owner, fetch plans where:
        // 1. User is a collaborator OR
        // 2. Plan belongs to their store
        formula = `OR(FIND('${userId}', ARRAYJOIN({Collaborators})), FIND('${ownedStoreId}', ARRAYJOIN({Stores})))`;
        log('API', `Fetching plans for store owner: collaborator plans + store plans (Store ID: ${ownedStoreId})`);
    } else {
        // Regular user: only fetch plans where they are a collaborator
        formula = `FIND('${userId}', ARRAYJOIN({Collaborators}))`;
        log('API', `Fetching plans for regular user: collaborator plans only`);
    }

    const encodedFormula = encodeURIComponent(formula);
    let url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}?filterByFormula=${encodedFormula}`;

    if (!includeFullDetails) {
        url += '&fields%5B%5D=Name'; // Only fetch Name for dropdown
    }
    // If includeFullDetails is true, fetch all fields for catalog display

    try {
        // Airtable returns at most 100 records per page. Follow the offset cursor so users with
        // many plans still see their newest ones (previously anything past page 1 went missing).
        const data = { records: [] };
        let offset = null;
        let pages = 0;
        do {
            const pageUrl = offset ? `${url}&offset=${encodeURIComponent(offset)}` : url;
            const response = await fetch(pageUrl, {
                headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
            });
            if (!response.ok) {
                const errorText = await response.text();
                console.error('Airtable Error fetching plans:', errorText);
                throw new Error('Failed to fetch user plans from Airtable.');
            }
            const page = await response.json();
            data.records.push(...(page.records || []));
            offset = page.offset || null;
            pages++;
        } while (offset && pages < 20);
        // Sort by creation time, newest first
        data.records.sort((a, b) => new Date(b.createdTime) - new Date(a.createdTime));
        console.log(`[PLANS-FETCH] Fetched ${data.records.length} plans for user ${userId}:`);
        data.records.forEach((plan, i) => {
            console.log(`[PLANS-FETCH]   ${i + 1}. "${plan.fields?.Name}" (${plan.id}) - Collaborators: [${(plan.fields?.Collaborators || []).join(', ')}]`);
        });
        console.log(`[PLANS-FETCH] ========== fetchPlansForUser END ==========`);
        log('API', `Fetched ${data.records.length} plans for user ${userId}`);
        return data.records;
    } catch (error) {
        console.error("Error fetching user plans:", error);
        return [];
    }
}

/**
 * Fetch specific sessions by their IDs.
 * Used to hydrate recently-visited plans stored in localStorage.
 * @param {string[]} sessionIds - Array of Airtable record IDs
 * @returns {Promise<Array>} - Array of session records
 */
export async function fetchSessionsByIds(sessionIds) {
    if (!sessionIds || sessionIds.length === 0) return [];

    // Airtable RECORD_ID() formula to match specific IDs
    const orClauses = sessionIds.map(id => `RECORD_ID()='${id}'`).join(',');
    const formula = encodeURIComponent(`OR(${orClauses})`);
    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}?filterByFormula=${formula}`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });
        if (!response.ok) {
            console.error('[API] fetchSessionsByIds error:', await response.text());
            return [];
        }
        const data = await response.json();
        return data.records || [];
    } catch (error) {
        console.error('[API] fetchSessionsByIds failed:', error);
        return [];
    }
}

/**
 * Plans the user has taken part in by chatting (messages, replies, comments), with the time
 * of their latest message in each. Used by the hamburger plan list so a plan someone only
 * chatted in still counts as theirs, on every device. Messages are the source of truth, so
 * this also covers chats sent before this was tracked.
 * @param {string} userId
 * @returns {Promise<Map<string, string>>} sessionId -> ISO time of the user's latest message
 */
export async function fetchChatParticipation(userId) {
    const result = new Map();
    if (!userId || typeof userId !== 'string' || !/^rec[A-Za-z0-9]+$/.test(userId)) return result;
    const formula = encodeURIComponent(`{SenderID}='${userId}'`);
    const base = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}?filterByFormula=${formula}&fields%5B%5D=SessionID&pageSize=100`;
    try {
        let offset = null;
        let pages = 0;
        do {
            const pageUrl = offset ? `${base}&offset=${encodeURIComponent(offset)}` : base;
            const response = await fetch(pageUrl, { headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` } });
            if (!response.ok) {
                console.warn('[PLANS-FETCH] Could not read chat participation:', await response.text());
                break;
            }
            const page = await response.json();
            for (const record of page.records || []) {
                const time = record.createdTime || null;
                for (const sessionId of record.fields?.SessionID || []) {
                    if (typeof sessionId !== 'string' || !sessionId.startsWith('rec')) continue;
                    const prev = result.get(sessionId);
                    if (!prev || (time && time > prev)) result.set(sessionId, time);
                }
            }
            offset = page.offset || null;
            pages++;
        } while (offset && pages < 10);
    } catch (error) {
        console.warn('[PLANS-FETCH] Chat participation lookup failed:', error.message);
    }
    return result;
}

/**
 * The signed-in user just sent a message in a plan. Make sure they are on the plan's
 * Collaborators (in case joining on open failed) and tell the plan list right away.
 */
function notePlanParticipation(sessionId, senderId) {
    const user = state.session?.user;
    if (!user?.isAuthenticated || !user.id || senderId !== user.id) return;
    if (!sessionId || typeof sessionId !== 'string' || !sessionId.startsWith('rec')) return;
    try {
        globalThis.dispatchEvent?.(new CustomEvent('plan-participation', { detail: { sessionId, userId: user.id, at: new Date().toISOString() } }));
    } catch { /* non-browser */ }
    if (sessionId !== state.session.id) return;
    const known = state.session.loadedCollaborators || [];
    if (known.includes(user.id)) return;
    associateSessionWithUser(sessionId, user.id).then(ok => {
        if (ok && !known.includes(user.id)) known.push(user.id);
        state.session.loadedCollaborators = known;
    }).catch(() => { /* best-effort; the message itself is saved */ });
}

/**
 * Fetch project hierarchy for authenticated user
 * Returns all sessions/projects the user has access to with hierarchical data
 * @param {string} userId - The authenticated user's ID
 * @returns {Promise<Array>} - Array of project records
 */
export async function fetchProjectHierarchy(userId) {
    if (!userId) {
        log('API', 'fetchProjectHierarchy called without userId');
        return [];
    }

    log('API', `Fetching project hierarchy for user: ${userId}`);

    // Check if user is a store owner
    const isStoreOwner = state.session.user.isOwner;
    const ownedStoreId = state.session.user.ownedStoreId;

    let formula;
    if (isStoreOwner && ownedStoreId) {
        // Store owners see their collaborator plans + all plans for their store
        formula = `OR(FIND('${userId}', ARRAYJOIN({Collaborators})), FIND('${ownedStoreId}', ARRAYJOIN({Stores})))`;
        log('API', `Fetching projects for store owner: user plans + store plans (Store ID: ${ownedStoreId})`);
    } else {
        // Regular users only see plans they collaborate on
        formula = `FIND('${userId}', ARRAYJOIN({Collaborators}))`;
        log('API', `Fetching projects for regular user: collaborator plans only`);
    }

    const encodedFormula = encodeURIComponent(formula);

    // Request fields needed for project hierarchy display
    const fieldsQuery = [
        'Name',
        'Date',
        'Guest Count',
        'Goals',
        'Stores',
        'Collaborators',
        'Parent_Session',
        'Items with Variations',
        'Cart Type'
    ].map(field => `fields%5B%5D=${encodeURIComponent(field)}`).join('&');

    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}?filterByFormula=${encodedFormula}&${fieldsQuery}`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error fetching project hierarchy:', errorText);
            throw new Error('Failed to fetch project hierarchy from Airtable.');
        }

        const data = await response.json();

        // Sort by creation time, newest first
        data.records.sort((a, b) => new Date(b.createdTime) - new Date(a.createdTime));

        // Plans nobody has added anything to yet stay out of plan lists (the open plan and
        // projects that other plans sit under are always kept).
        const parentIds = new Set(data.records.flatMap(r => r.fields?.Parent_Session || []));
        const records = data.records.filter(r =>
            r.id === state.session.id || parentIds.has(r.id) || !isSavedPlanBlank(r));

        log('API', `Fetched ${records.length} projects for user ${userId} (${data.records.length - records.length} blank hidden)`);
        return records;
    } catch (error) {
        console.error("Error fetching project hierarchy:", error);
        return [];
    }
}

export async function fetchSessionsWithDatesForStore(storeId) {
    console.log('[FETCH SESSIONS] ========== fetchSessionsWithDatesForStore START ==========');
    console.log('[FETCH SESSIONS] Requested storeId:', storeId);

    if (!storeId) {
        console.log('[FETCH SESSIONS] ⚠️ No storeId provided, returning empty array');
        return [];
    }

    console.log('[FETCH SESSIONS] Building Airtable query...');

    // Create formula to filter sessions that:
    // 1. Have the specified store ID in their Stores field
    // 2. Have a non-empty Date field
    // Using OR to try both approaches: FIND in ARRAYJOIN or direct field check
    const formula = `AND(OR(FIND('${storeId}', ARRAYJOIN({Stores})), FIND('${storeId}', {Stores}&'')), {Date} != '')`;
    const encodedFormula = encodeURIComponent(formula);
    console.log('[FETCH SESSIONS] Airtable formula:', formula);
    console.log('[FETCH SESSIONS] Encoded formula:', encodedFormula);

    // Request specific fields needed for calendar display
    const fieldsQuery = [
        'Name',
        'Date',
        'Guest Count',
        'Goals',
        'Stores',
        'Collaborators'
    ].map(field => `fields%5B%5D=${encodeURIComponent(field)}`).join('&');

    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}?filterByFormula=${encodedFormula}&${fieldsQuery}`;
    console.log('[FETCH SESSIONS] Full API URL:', url);

    try {
        console.log('[FETCH SESSIONS] Making fetch request...');
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        console.log('[FETCH SESSIONS] Response status:', response.status, response.statusText);

        if (!response.ok) {
            const errorText = await response.text();
            console.error('[FETCH SESSIONS] ⚠️ Airtable Error response:', errorText);
            throw new Error('Failed to fetch sessions with dates from Airtable.');
        }

        const data = await response.json();

        if (data.records && data.records.length > 0) {
            return data.records;
        } else {
            // Fallback: Try to fetch ALL sessions with dates and filter manually
            const fallbackFormula = `{Date} != ''`;
            const fallbackEncodedFormula = encodeURIComponent(fallbackFormula);
            const fallbackUrl = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}?filterByFormula=${fallbackEncodedFormula}&${fieldsQuery}`;

            try {
                const fallbackResponse = await fetch(fallbackUrl, {
                    headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
                });

                if (fallbackResponse.ok) {
                    const fallbackData = await fallbackResponse.json();
                    if (fallbackData.records && fallbackData.records.length > 0) {
                        // Filter manually to sessions that match the storeId
                        const matchingSessions = fallbackData.records.filter(record => {
                            const stores = record.fields.Stores;
                            if (!stores) return false;
                            if (Array.isArray(stores)) return stores.includes(storeId);
                            return stores === storeId;
                        });
                        return matchingSessions;
                    }
                }
            } catch (fallbackError) {
                console.error('[Calendar API] Fallback query failed:', fallbackError);
            }
        }

        return [];
    } catch (error) {
        console.error("[Calendar API] Error fetching sessions with dates:", error);
        return [];
    }
}


export async function associateSessionWithUser(sessionId, userId) {
    console.log(`[PLAN-ASSOC] ========== associateSessionWithUser START ==========`);
    console.log(`[PLAN-ASSOC] sessionId: ${sessionId}, userId: ${userId}`);
    if (!sessionId || !userId) {
        console.warn(`[PLAN-ASSOC] Missing sessionId or userId, aborting association`);
        return false;
    }
    log('API', `Associating session ${sessionId} with user ${userId}`);

    const sessionUrl = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
    const userUrl = `https://api.airtable.com/v0/${BASE_ID}/Users/${userId}`;

    try {
        // Fetch existing records to get current links
        console.log(`[PLAN-ASSOC] Fetching session and user records...`);
        const [sessionRes, userRes] = await Promise.all([
            fetch(sessionUrl, { headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` } }),
            fetch(userUrl, { headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` } })
        ]);

        if (!sessionRes.ok) throw new Error(`Could not fetch session ${sessionId}. Status: ${sessionRes.status}`);
        if (!userRes.ok) throw new Error(`Could not fetch user ${userId}. Status: ${userRes.status}`);

        const sessionRecord = await sessionRes.json();
        const userRecord = await userRes.json();
        console.log(`[PLAN-ASSOC] Session "${sessionRecord.fields?.Name}" - current Collaborators:`, sessionRecord.fields.Collaborators || []);
        console.log(`[PLAN-ASSOC] User record fields available:`, Object.keys(userRecord.fields || {}));

        // Update Session with User collaborator
        const currentCollaborators = sessionRecord.fields.Collaborators || [];
        if (!currentCollaborators.includes(userId)) {
            const updatedCollaborators = [...currentCollaborators, userId];
            const sessionPayload = { fields: { 'Collaborators': updatedCollaborators } };
            console.log(`[PLAN-ASSOC] Adding user to session Collaborators. Was: [${currentCollaborators}], Now: [${updatedCollaborators}]`);
            const patchSessionRes = await fetch(sessionUrl, {
                method: 'PATCH',
                headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(sessionPayload)
            });
            if (!patchSessionRes.ok) {
                const errText = await patchSessionRes.text();
                console.error(`[PLAN-ASSOC] Failed to update session collaborators:`, errText);
                throw new Error(`Airtable API Error updating session collaborators: ${errText}`);
            }
            console.log(`[PLAN-ASSOC] Successfully added user ${userId} to session ${sessionId} collaborators.`);
            log('API', `Successfully added user ${userId} to session ${sessionId} collaborators.`);
        } else {
            console.log(`[PLAN-ASSOC] User ${userId} already a collaborator on session ${sessionId}. No update needed.`);
            log('API', `User ${userId} already a collaborator on session ${sessionId}.`);
        }

        // Update User with Associated Session
        // Field name: 'Associated Sessions' (matches auth-verify.js)
        const currentSessions = userRecord.fields['Associated Sessions'] || [];
        console.log(`[PLAN-ASSOC] User's current Associated Sessions:`, currentSessions);
        if (!currentSessions.includes(sessionId)) {
            const updatedSessions = [...currentSessions, sessionId];
            const userPayload = { fields: { 'Associated Sessions': updatedSessions } };
            console.log(`[PLAN-ASSOC] Adding session to user's Associated Sessions. Was: [${currentSessions}], Now: [${updatedSessions}]`);
            const patchUserRes = await fetch(userUrl, {
                 method: 'PATCH',
                 headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
                 body: JSON.stringify(userPayload)
            });
            // Log error but don't throw, as login can still proceed
            if (!patchUserRes.ok) {
                const errText = await patchUserRes.text();
                console.error(`[PLAN-ASSOC] Failed to update user Associated Sessions:`, errText);
            } else {
                console.log(`[PLAN-ASSOC] Successfully added session ${sessionId} to user ${userId}'s Associated Sessions.`);
                log('API', `Successfully added session ${sessionId} to user ${userId}'s associated sessions.`);
            }
        } else {
            console.log(`[PLAN-ASSOC] Session ${sessionId} already in user ${userId}'s Associated Sessions. No update needed.`);
            log('API', `Session ${sessionId} already associated with user ${userId}.`);
        }
        console.log(`[PLAN-ASSOC] ========== associateSessionWithUser END (SUCCESS) ==========`);
        return true;

    } catch (error) {
        // Don't block login flow for this, just log the error
        console.error("[PLAN-ASSOC] Failed to associate session with user:", error);
        log('API', `Failed to associate session: ${error.message}`);
        console.log(`[PLAN-ASSOC] ========== associateSessionWithUser END (ERROR) ==========`);
        return false;
    }
}


/**
 * Apply a plan's saved data ("Items with Variations" JSON) to the in-memory state.
 * Used when a plan is loaded and when a newer version from another device is applied.
 * @param {Object} savedState
 */
async function hydrateSessionState(savedState) {
    state.session.planActivity = (savedState.planActivity && typeof savedState.planActivity === 'object')
        ? savedState.planActivity
        : null;
    // People who chose "Leave Plan" (kept so other collaborators' saves don't add them back).
    state.session.leftCollaborators = Array.isArray(savedState.leftCollaborators)
        ? savedState.leftCollaborators.filter(id => typeof id === 'string')
        : [];
    console.log(`[SESSION-LOAD] Parsed session data - eventDetails keys: ${Object.keys(savedState.eventDetails || {}).join(', ')}`);

    state.cart.items = new Map(Object.entries(savedState.ideasItems || savedState.favoritedItems || {}));
    state.cart.lockedItems = new Map(Object.entries(savedState.lockedInItems || {}));
    const planRecords = state.records.all.filter(record => !isPlanItemInstanceId(record.id) ||
        state.cart.items.has(record.id) || state.cart.lockedItems.has(record.id));
    if (planRecords.length !== state.records.all.length) {
        state.records.all = planRecords;
        invalidateRecordsIndex();
    }

    // Plans saved before item versions existed carry no variationId.
    // They were built from the original version of each item, so
    // stamp them as such rather than letting them drift onto a newer
    // version the owner never chose.
    for (const lockedInfo of state.cart.lockedItems.values()) {
        if (lockedInfo && typeof lockedInfo === 'object' && !('variationId' in lockedInfo)) {
            lockedInfo.variationId = null;
        }
    }

    const reactionsObject = savedState.itemReactions || {};
    state.session.reactions = new Map();
    console.log('[REACTIONS-DEBUG] Loading reactions from saved state. Keys found:', Object.keys(reactionsObject));
    for (const reactionKey in reactionsObject) {
        // Reverse any prior "::original" normalization so runtime lookups
        // using plain recordId work correctly. Photo compound keys (::photo::)
        // are preserved as-is for future Phase 5 support.
        let finalKey = reactionKey;
        if (reactionKey.endsWith('::original')) {
            finalKey = reactionKey.replace('::original', '');
            console.log(`[REACTIONS-DEBUG] De-normalized key "${reactionKey}" -> "${finalKey}"`);
        }
        const userReactionsRaw = reactionsObject[reactionKey];
        const userReactionsMap = new Map();
        for (const [userId, emojiData] of Object.entries(userReactionsRaw)) {
            // Support both legacy (string) and new (array) format
            if (Array.isArray(emojiData)) {
                userReactionsMap.set(userId, new Set(emojiData));
            } else if (typeof emojiData === 'string') {
                // Migrate legacy single-emoji to Set with one element
                userReactionsMap.set(userId, new Set([emojiData]));
            }
        }
        // If finalKey already exists (e.g. both "rec123" and "rec123::original"
        // are present), merge the user reactions rather than overwriting
        if (state.session.reactions.has(finalKey)) {
            const existingMap = state.session.reactions.get(finalKey);
            for (const [userId, emojiSet] of userReactionsMap.entries()) {
                if (existingMap.has(userId)) {
                    const existing = existingMap.get(userId);
                    for (const e of emojiSet) existing.add(e);
                } else {
                    existingMap.set(userId, emojiSet);
                }
            }
            console.log(`[REACTIONS-DEBUG] Merged duplicate key "${finalKey}"`);
        } else {
            state.session.reactions.set(finalKey, userReactionsMap);
        }
        console.log(`[REACTIONS-DEBUG] Loaded reaction key="${finalKey}", users=${(state.session.reactions.get(finalKey))?.size || 0}`);
    }

    state.session.userProfiles = new Map(Object.entries(savedState.userProfiles || {}));

    // Normalize eventDetails keys to handle legacy format
    // Legacy keys: 'Event Name', 'Goals', 'Date' -> New keys: 'eventName', 'goals', 'date'
    const rawEventDetails = savedState.eventDetails || savedState.favoritedDetails || {};
    const normalizedEventDetails = {};

    // Key normalization mapping (legacy -> current)
    const keyMapping = {
        'Event Name': CONSTANTS.DETAIL_TYPES.EVENT_NAME,  // 'eventName'
        'Goals': CONSTANTS.DETAIL_TYPES.GOALS,            // 'goals'
        'Date': CONSTANTS.DETAIL_TYPES.DATE,              // 'date'
        // Also handle already-correct camelCase keys
        'eventName': CONSTANTS.DETAIL_TYPES.EVENT_NAME,
        'goals': CONSTANTS.DETAIL_TYPES.GOALS,
        'date': CONSTANTS.DETAIL_TYPES.DATE,
        'guestCount': CONSTANTS.DETAIL_TYPES.GUEST_COUNT,
        'specialRequests': CONSTANTS.DETAIL_TYPES.SPECIAL_REQUESTS,
        'dateEnd': CONSTANTS.DETAIL_TYPES.DATE_END,
        'startTime': CONSTANTS.DETAIL_TYPES.START_TIME,
        'endTime': CONSTANTS.DETAIL_TYPES.END_TIME,
        'duration': CONSTANTS.DETAIL_TYPES.DURATION
    };

    for (const [key, value] of Object.entries(rawEventDetails)) {
        const normalizedKey = keyMapping[key] || key; // Use mapping if exists, otherwise keep original
        normalizedEventDetails[normalizedKey] = value;
    }

    state.eventDetails.combined = new Map(Object.entries(normalizedEventDetails));
    console.log('[SESSION-LOAD DEBUG] Event details loaded:', Object.fromEntries(state.eventDetails.combined));
    console.log('[SESSION-LOAD DEBUG] Date value:', state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.DATE));

    state.session.itemPositions = new Map(Object.entries(savedState.itemPositions || {}));

    // Restore plan item organization
    state.session.planItemOrder = savedState.planItemOrder || [];
    state.session.archivedItems = new Set(savedState.archivedItems || []);
    state.session.completedItems = new Set(savedState.completedItems || []);
    state.session.goalItems = new Set(savedState.goalItems || []);

    // Background seed. Absent on plans saved before this existed, in which case
    // planAtmosphere derives it from the session id instead.
    const savedSeed = savedState.background?.seed;
    state.session.backgroundSeed =
        typeof savedSeed === 'number' && isFinite(savedSeed) ? savedSeed : null;
    state.session.chatThreads = new Set(
        Array.isArray(savedState.background?.chatThreads) ? savedState.background.chatThreads : []
    );
    state.session.openConversationsSnapshot =
        savedState.openConversations && typeof savedState.openConversations === 'object'
            ? savedState.openConversations : null;
    // Set once someone sends an email invite, so the plan counts as in use.
    state.session.invitesSent = !!savedState.invitesSent;

    // Restore combined items: Object<targetId, { sources: Array, hybridData: Object }> -> Map<targetId, { sources: Set, hybridData: Object }>
    if (savedState.combinedItems && typeof savedState.combinedItems === 'object') {
        state.session.combinedItems = new Map(
            Object.entries(savedState.combinedItems).map(([target, entry]) => {
                // Handle both old format (plain array) and new format (object with sources + hybridData)
                if (Array.isArray(entry)) {
                    return [target, { sources: new Set(entry), hybridData: null }];
                }
                const sources = Array.isArray(entry.sources) ? new Set(entry.sources) : new Set();
                return [target, { sources, hybridData: entry.hybridData || null }];
            })
        );
        console.log('[SESSION-LOAD DEBUG] Restored combinedItems:', {
            size: state.session.combinedItems.size,
            entries: Array.from(state.session.combinedItems.entries()).map(([t, s]) => [t, Array.from(s)])
        });
    } else {
        state.session.combinedItems = new Map();
    }

    // Restore related groups (grouped options)
    state.session.relatedGroups = Array.isArray(savedState.relatedGroups) ? savedState.relatedGroups : [];
    console.log('[SESSION-LOAD DEBUG] Restored relatedGroups:', state.session.relatedGroups);

    // Restore item iterations / variations (Decision 1C: Hybrid storage)
    if (savedState.itemIterations && typeof savedState.itemIterations === 'object') {
        const activeIndices = savedState.activeVariationIndices || {};
        for (const [recordId, iterData] of Object.entries(savedState.itemIterations)) {
            const activeIndex = activeIndices[recordId] || 0;
            deserializeIterations(recordId, iterData, activeIndex);
        }
        console.log(`[SESSION-LOAD DEBUG] Restored iterations for ${Object.keys(savedState.itemIterations).length} items`);
    }

    // DEBUG: Log restored archived/completed items
    console.log('[SESSION-LOAD DEBUG] Restored archivedItems:', {
        rawData: savedState.archivedItems,
        setSize: state.session.archivedItems.size,
        items: Array.from(state.session.archivedItems)
    });
    console.log('[SESSION-LOAD DEBUG] Restored completedItems:', {
        rawData: savedState.completedItems,
        setSize: state.session.completedItems.size,
        items: Array.from(state.session.completedItems)
    });

    log('API', `Parsed session data: ${state.cart.items.size} ideas, ${state.cart.lockedItems.size} locked items, ${state.eventDetails.combined.size} details.`);

    // Restore custom records from saved session data
    // These are items that were created via AI parsing or manually added, and don't exist in Airtable
    // Includes: AI-generated items (ai-*), manually added items (manual-add-*, manual-presentation-*),
    // and solution items (solution-*)
    if (savedState.aiRecords && Object.keys(savedState.aiRecords).length > 0) {
        const customRecordsToRestore = Object.values(savedState.aiRecords);
        const restoredWithCategorization = customRecordsToRestore.filter(r => r && r._categorization);
        console.log('[SESSION-LOAD DEBUG] Restoring custom records', {
            total: customRecordsToRestore.length,
            withCategorization: restoredWithCategorization.length,
            sample: restoredWithCategorization.slice(0, 5).map(r => ({
                recordId: r.id,
                recordName: r.fields?.Name,
                baseCategories: r._categorization?.baseCategories || [],
                tagsCount: r._categorization?.tags?.length || 0
            }))
        });
        for (const customRecord of customRecordsToRestore) {
            if (isPlanItemInstanceId(customRecord.id)) {
                if (!state.cart.items.has(customRecord.id) && !state.cart.lockedItems.has(customRecord.id)) continue;
                const recordIndex = state.records.all.findIndex(record => record.id === customRecord.id);
                const instance = { ...customRecord, fields: { ...customRecord.fields } };
                if (recordIndex === -1) state.records.all.push(instance);
                else state.records.all[recordIndex] = instance;
                invalidateRecordsIndex();
                continue;
            }
            const existingRecord = state.records.all.find(record => record.id === customRecord.id);
            if (existingRecord && isLocalManualItem(customRecord) && customRecord._categorization) {
                existingRecord._categorization = customRecord._categorization;
            }
            if (!existingRecord) {
                // Preserve the isManual flag for manual items
                if (customRecord.isManual) {
                    customRecord.isManual = true;
                }
                // Preserve solution item flags and data
                if (customRecord.isSolution) {
                    customRecord.isSolution = true;
                    // Restore to solution records registry for sidebar rendering
                    if (!window._solutionRecords) {
                        window._solutionRecords = new Map();
                    }
                    window._solutionRecords.set(customRecord.id, customRecord);
                    log('API', `Restored solution record to registry: ${customRecord.id}`);
                }
                state.records.all.push(customRecord);
                invalidateRecordsIndex();
            }
        }
        log('API', `Restored ${customRecordsToRestore.length} custom items from session data`);
        console.log(`[SESSION-LOAD] Restored ${customRecordsToRestore.length} custom items (AI + manual + solution)`);
    }

    // Fetch ghost items (archived/deleted items in the plan)
    const allItemIds = [
        ...Array.from(state.cart.lockedItems.keys()),
        ...Array.from(state.cart.items.keys())
    ];
    const instanceRecords = allItemIds.filter(isPlanItemInstanceId).map(getRecordById).filter(Boolean);
    const sourceIds = instanceRecords.map(record => record.planSourceId).filter(Boolean);
    const missingItemIds = [...new Set([...allItemIds, ...sourceIds])].filter(id =>
        !getRecordById(id) &&
        id.startsWith('rec') // Only fetch real Airtable IDs, not custom items (ai-*, manual-*)
    );

    let ghostItems = [];
    if (missingItemIds.length > 0) {
        log('API', `Found ${missingItemIds.length} ghost items in session, fetching...`);
        ghostItems = await fetchGhostItems(missingItemIds);
        setState({ records: { ...state.records, archive: ghostItems } });
        log('API', `Stored ${ghostItems.length} ghost items in state.records.archive`);
    }

    for (const instance of instanceRecords) {
        const source = getRecordById(instance.planSourceId) || ghostItems.find(record => record.id === instance.planSourceId);
        const itemInfo = state.cart.lockedItems.get(instance.id) || state.cart.items.get(instance.id);
        refreshPlanItemInstanceOptions(instance, source, itemInfo);
    }

    // Restore generated options to record objects from itemInfo
    // This allows AI-generated options to persist across page reloads
    const restoreGeneratedOptions = (itemsMap) => {
        for (const [recordId, itemInfo] of itemsMap.entries()) {
            if (typeof itemInfo.generatedOptions === 'string') {
                // Find the record in state.records.all or state.records.archive
                let record = state.records.all.find(r => r.id === recordId);
                if (!record) {
                    record = state.records.archive?.find(r => r.id === recordId);
                }
                if (record) {
                    setPlanOnlyOptions(record, itemInfo.generatedOptions);
                    log('API', `Restored generated options for item ${recordId}`);
                }
            }
        }
    };

    restoreGeneratedOptions(state.cart.lockedItems);
    restoreGeneratedOptions(state.cart.items);
}

export async function loadSessionFromAirtable(sessionId) {
    console.log('[SESSION-LOAD] ========== START ==========');
    console.log(`[SESSION-LOAD] Loading session: ${sessionId}`);

    if (!sessionId) {
         console.log('[SESSION-LOAD] ❌ No sessionId provided');
         log('API', 'loadSessionFromAirtable called with no sessionId.');
         return;
    }
    // Avoid reloading if already loaded
    if (state.session.id === sessionId) {
        console.log(`[SESSION-LOAD] Session ${sessionId} already loaded`);
        log('API', `Session ${sessionId} is already loaded.`);
        if (state.cart.lockedItems.size > 0 || state.eventDetails.combined.size > 0) {
             console.log('[SESSION-LOAD] Firing sessionReady event');
             document.dispatchEvent(new CustomEvent('sessionReady'));
        }
        console.log('[SESSION-LOAD] ========== END (already loaded) ==========');
        return;
    }

    state.session.id = sessionId;
    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
    log('API', `Loading session from URL: ${url}`);

    let record;
    let loadedFromCache = false;

    // Step 1: Fetch session record from Airtable (or fall back to cache)
    try {
        const response = await fetch(url, { headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` } });
        console.log(`[SESSION-LOAD] Airtable response: ${response.status}`);
        if (!response.ok) {
            const errorData = await response.json();
            console.error('[SESSION-LOAD] ❌ Airtable error:', errorData);
            throw new Error(`Could not fetch session data. Status: ${response.status}`);
        }
        record = await response.json();

        // Cache session for offline access
        cacheSession(sessionId, record);

        console.log(`[SESSION-LOAD] ✅ Session loaded: "${record.fields?.Name}" (${record.id})`);
        console.log(`[SESSION-LOAD] Plan details - Date: ${record.fields.Date}, Goals: ${record.fields.Goals?.substring(0, 50)}...`);
        log('API', `Session loaded: ${record.fields.Name || 'Unnamed Session'} (ID: ${sessionId})`);
    } catch (fetchError) {
        // Attempt to load session from local cache when Airtable is unreachable
        const cached = getCachedSession(sessionId);
        if (cached) {
            console.warn(`[SESSION-LOAD] ⚠️ Airtable unreachable, loading session from local cache (cached ${new Date(cached.timestamp).toLocaleString()})`);
            record = cached.record;
            loadedFromCache = true;
            setAirtableStatus(false);
            startHealthChecks(PERSONAL_ACCESS_TOKEN, BASE_ID);
        } else {
            console.error('[SESSION-LOAD] ❌ Error loading session (no cache available):', fetchError.message);
            log('API', `Failed to load session: ${fetchError.message}`);
            state.session.id = null;
            alert("Could not load the shared session. It might have been deleted or there was a network issue.");
            window.history.replaceState({}, document.title, window.location.pathname + window.location.search.replace(/&?session=[^&]+/, ''));
            console.log('[SESSION-LOAD] ========== END (error) ==========');
            return;
        }
    }

    // Step 2: Process the session record (whether from Airtable or cache)
    try {

        // Reset parts of state before loading new session data
        state.cart.items = new Map();
        state.cart.lockedItems = new Map();
        state.session.reactions = new Map();
        state.session.userProfiles = new Map();
        state.eventDetails.combined = new Map();
        state.session.storeId = null;
        state.session.storeIds = Array.isArray(record.fields.Stores) ? record.fields.Stores : [];
        state.session.planActivity = null;
        state.session.contentFingerprint = null;
        state.session.syncBase = null;
        state.session.syncBaseRaw = null;
        state.session.loadedCollaborators = Array.isArray(record.fields.Collaborators) ? [...record.fields.Collaborators] : [];
        state.session.leftCollaborators = [];
        state.session.archived = !!record.fields.Archived;
        state.session.user.amountReceived = 0;
        state.session.user.paymentHistory = [];


        // --- THIS IS THE FIX for "Shop Link" ---
        // Check for the field name from the error log.
        // If it's different (e.g., "Store"), change "Shop Link" to "Store"
        if (record.fields['Stores'] && record.fields['Stores'].length > 0) { 
            state.session.storeId = record.fields['Stores'][0];
            log('API', `Session belongs to Store ID: ${state.session.storeId}`);
        } else {
             log('API', 'Session not linked to a specific store (Shop Link field is empty).');
        }

        // If user is authenticated, check if they are a collaborator or owner.
        // If not authenticated, they are a guest with no ownership.
        if (state.session.user.isAuthenticated && state.session.user.id) {
            const isCollaborator = (record.fields.Collaborators || []).includes(state.session.user.id);
            const isStoreOwner = state.session.user.isOwner;
            const ownedStoreId = state.session.user.ownedStoreId;
            const planStoreId = state.session.storeId;
            const isOwnerOfPlanStore = isStoreOwner && ownedStoreId && planStoreId === ownedStoreId;
            state.session.isOwned = isCollaborator || isOwnerOfPlanStore;
            console.log(`[SESSION-LOAD] Authenticated user ${state.session.user.id}: isCollaborator=${isCollaborator}, isOwnerOfPlanStore=${isOwnerOfPlanStore}, isOwned=${state.session.isOwned}`);
            console.log(`[SESSION-LOAD] Session Collaborators:`, record.fields.Collaborators || []);
            log('API', `Authenticated user. Access level (isOwned): ${state.session.isOwned}`);

            // Auto-associate authenticated user as collaborator when opening a plan
            // This ensures the plan appears in their plans list immediately
            // Skip when loaded from cache (Airtable is unreachable)
            if (!isCollaborator && !loadedFromCache) {
                console.log(`[SESSION-LOAD] User ${state.session.user.id} not yet collaborator on session ${sessionId}, adding...`);
                // Await the association to ensure plan appears in wtfplans list immediately
                try {
                    const joined = await associateSessionWithUser(sessionId, state.session.user.id);
                    if (joined && !state.session.loadedCollaborators.includes(state.session.user.id)) {
                        state.session.loadedCollaborators.push(state.session.user.id);
                    }
                    console.log('[SESSION-LOAD] Successfully associated user with session');
                } catch (err) {
                    console.error('[SESSION-LOAD] Failed to auto-associate user with session:', err.message);
                }
            }
        } else {
            state.session.isOwned = false;
            log('API', `Unauthenticated user. Access level (isOwned): false`);
        }

        applySessionPayments(record.fields);
        log('API', `Loaded Amount Received: ${state.session.user.amountReceived}`);

        const sessionDataString = record.fields['Items with Variations'];
        if (sessionDataString && sessionDataString.trim() !== '') {
            try {
                const savedState = JSON.parse(sessionDataString);
                await hydrateSessionState(savedState);
                state.session.syncBaseRaw = sessionDataString;

            } catch (jsonError) {
                log('API', `Failed to parse session JSON for ${sessionId}: ${jsonError.message}`);
                console.error("Session Data String:", sessionDataString);
                 state.cart.items = new Map();
                 state.cart.lockedItems = new Map();
                 state.session.reactions = new Map();
                 state.session.userProfiles = new Map();
                 state.eventDetails.combined = new Map();
                state.session.itemPositions = new Map();
                state.session.planItemOrder = [];
                state.session.archivedItems = new Set();
                state.session.completedItems = new Set();
                state.session.combinedItems = new Map();
                state.session.relatedGroups = [];
                state.session.backgroundSeed = null;
                state.session.chatThreads = new Set();
                state.session.openConversationsSnapshot = null;
                state.session.invitesSent = false;
            }
        } else {
             log('API', `Session ${sessionId} has no 'Items with Variations' data.`);
        }

        if (state.session.user.isAuthenticated && state.session.user.id && !state.session.userProfiles.has(state.session.user.id)) {
             state.session.userProfiles.set(state.session.user.id, state.session.user.name || 'User');
             log('API', 'Added current authenticated user to session profiles.');
        }

        console.log(`[SESSION-LOAD] ✅ Session ready - items: ${state.cart.items.size}, locked: ${state.cart.lockedItems.size}, details: ${state.eventDetails.combined.size}`);
        if (loadedFromCache) {
            console.log('[SESSION-LOAD] ⚠️ Session loaded from OFFLINE CACHE — some data may be outdated');
        }
        // Snapshot the loaded plan content so later saves can tell a real edit apart from
        // incidental saves (presence/profile updates) made just by viewing the plan.
        state.session.contentFingerprint = computePlanContentFingerprint();
        // Remember the plan as loaded: later saves apply only this device's changes on
        // top of the latest stored version (see utils/planMerge.js).
        state.session.syncBase = loadedFromCache ? null : safeClone(buildSessionData());
        if (loadedFromCache) state.session.syncBaseRaw = null;
        else if (state.session.syncBaseRaw == null) state.session.syncBaseRaw = record.fields['Items with Variations'] || '';

        console.log('[SESSION-LOAD] Dispatching sessionReady event...');
        document.dispatchEvent(new CustomEvent('sessionReady'));
        log('API', `Finished loading session ${sessionId}. Fired sessionReady event.`);
        console.log('[SESSION-LOAD] ========== END (success) ==========');

    } catch (processError) {
        console.error('[SESSION-LOAD] ❌ Error processing session data:', processError.message);
        log('API', `Failed to process session: ${processError.message}`);
        state.session.id = null;
        alert("Could not process the session data. Please try refreshing the page.");
        console.log('[SESSION-LOAD] ========== END (process error) ==========');
    }
}


function applySessionPayments(fields) {
    let history = [];
    try {
        const entries = JSON.parse(fields.PaymentHistory || '[]');
        if (Array.isArray(entries)) history = entries.filter(payment => payment && typeof payment === 'object');
    } catch {}
    state.session.user.paymentHistory = history;
    state.session.user.amountReceived = history.length ? paymentTotal(history) : (fields['Amount Received'] || 0);
}

export async function refreshSessionPayments(sessionId) {
    const record = await fetchLatestSessionRecord(sessionId);
    if (!record || state.session.id !== sessionId) return false;
    applySessionPayments(record.fields);
    return true;
}

export async function updatePaymentHistory(sessionId, paymentHistory) {
    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
    log('API', `Updating payment history for session ${sessionId}`);

    try {
        const latest = await fetchLatestSessionRecord(sessionId);
        const latestHistory = JSON.parse(latest?.fields?.PaymentHistory || '[]');
        const historyArray = preserveManualPayments(paymentHistory, latestHistory);
        const newTotal = paymentTotal(historyArray);
        const payload = { fields: { 'Amount Received': newTotal, PaymentHistory: JSON.stringify(historyArray, null, 2) } };
        const response = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });
        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(`Airtable API Error updating payment history: ${errorData?.error?.message || response.statusText}`);
        }
        log('API', `Successfully updated payment history for session ${sessionId}. New total: ${newTotal}`);
        const record = await response.json();
        if (state.session.id === sessionId) applySessionPayments(record.fields);
        return record;
    } catch (error) {
        console.error("Failed to update payment history:", error);
        log('API', `Failed to update payment history: ${error.message}`);
        return null;
    }
}

/**
 * Hash of the user-meaningful plan content (items, plan details, ordering, groupings,
 * variations). Excludes presence-ish data (user profiles, reactions, positions, background)
 * so that simply opening a plan never counts as editing it.
 * @returns {string|null} Fingerprint, or null if it could not be computed
 */
function computePlanContentFingerprint() {
    try {
        const seen = new WeakSet();
        const replacer = (key, value) => {
            if (key === 'parentConceptRecord') return undefined;
            if (value instanceof Set) return Array.from(value);
            if (value instanceof Map) return Array.from(value.entries());
            if (typeof value === 'object' && value !== null) {
                if (seen.has(value)) return undefined;
                seen.add(value);
            }
            return value;
        };
        const content = JSON.stringify({
            ideas: Array.from(state.cart.items.entries()),
            locked: Array.from(state.cart.lockedItems.entries()),
            details: Array.from(state.eventDetails.combined.entries()),
            order: state.session.planItemOrder || [],
            archived: Array.from(state.session.archivedItems || []),
            completed: Array.from(state.session.completedItems || []),
            goals: Array.from(state.session.goalItems || []),
            combined: state.session.combinedItems ? Array.from(state.session.combinedItems.keys()) : [],
            groups: state.session.relatedGroups || [],
            iterations: serializeAllIterations()
        }, replacer);
        // djb2 hash keeps the stored baseline small
        let hash = 5381;
        for (let i = 0; i < content.length; i++) {
            hash = ((hash << 5) + hash + content.charCodeAt(i)) | 0;
        }
        return `${content.length}:${hash >>> 0}`;
    } catch (e) {
        console.warn('[PLAN-ACTIVITY] Could not compute plan content fingerprint:', e?.message);
        return null;
    }
}

/**
 * Build the next `planActivity` block persisted in the session JSON.
 * Records the creator, every authenticated user who actually edited the plan, and when the
 * plan was last edited. Used by the hamburger plan list for "mine vs shared" and sorting.
 * @param {{ isCreate: boolean, isEdit: boolean }} opts
 * @returns {Object} planActivity
 */
function buildNextPlanActivity({ isCreate, isEdit }) {
    const userId = state.session.user.isAuthenticated ? state.session.user.id : null;
    const prev = (!isCreate && state.session.planActivity) || {};
    const activity = {
        createdBy: prev.createdBy || null,
        editors: Array.isArray(prev.editors) ? [...prev.editors] : [],
        lastEditedAt: prev.lastEditedAt || null,
        lastEditedBy: prev.lastEditedBy || null
    };

    if (!activity.createdBy) {
        if (isCreate) {
            activity.createdBy = userId;
        } else {
            // Legacy plan without activity data: the first collaborator is the original creator.
            const legacyCreator = (state.session.loadedCollaborators || [])[0];
            activity.createdBy = legacyCreator || null;
        }
    }

    if (isEdit) {
        activity.lastEditedAt = new Date().toISOString();
        if (userId) {
            activity.lastEditedBy = userId;
            if (!activity.editors.includes(userId)) activity.editors.push(userId);
        }
    }
    return activity;
}

/**
 * Serialize all item iterations for session persistence (Decision 1C: Hybrid storage).
 * Returns item-level iteration data stored within the session JSON.
 * @returns {Object} Map of recordId -> serialized iteration data
 */
function serializeAllIterations() {
    const result = {};
    for (const [recordId, iterData] of state.session.itemIterations.entries()) {
        const serialized = serializeIterations(recordId);
        if (serialized) {
            result[recordId] = serialized;
        }
    }
    return result;
}

/**
 * Get the session-level active variation index for each item (Decision 1C: Hybrid).
 * Each session can have a different variation selected for the same item.
 * @returns {Object} Map of recordId -> active iteration index
 */
function getActiveVariationIndices() {
    const result = {};
    for (const [recordId, iterData] of state.session.itemIterations.entries()) {
        result[recordId] = iterData.currentIndex || 0;
    }
    return result;
}


/**
 * Build the plan's saved data ("Items with Variations" JSON) from the in-memory state.
 * Excludes planActivity and stream metadata, which the save adds.
 * @returns {Object}
 */
function buildSessionData() {
    const reactionsForSaving = {};
    for (const [recordId, userReactionsMap] of state.session.reactions.entries()) {
        const userObj = {};
        for (const [userId, emojiData] of userReactionsMap.entries()) {
            // Save Sets as arrays; preserve legacy strings for backward compat
            if (emojiData instanceof Set) {
                userObj[userId] = Array.from(emojiData);
            } else if (typeof emojiData === 'string') {
                // Legacy: wrap single string in array for forward compat
                userObj[userId] = [emojiData];
            } else {
                userObj[userId] = emojiData;
            }
        }
        reactionsForSaving[recordId] = userObj;
    }
    console.log('[REACTIONS-DEBUG] Saving reactions. Keys:', Object.keys(reactionsForSaving), 'Total keys:', Object.keys(reactionsForSaving).length);

    // Collect custom item records that are in the cart (ideas or locked)
    // These need to be persisted since they don't exist in Airtable
    // Includes: AI-generated items (ai-*), manually added items (manual-add-*, manual-presentation-*),
    // and solution items (solution-*)
    const allCartItemIds = [
        ...Array.from(state.cart.items.keys()),
        ...Array.from(state.cart.lockedItems.keys())
    ];
    const customRecordsToSave = {};
    let customCategorizationCount = 0;
    for (const itemId of allCartItemIds) {
        // Custom items include AI-generated items, manually added items, and solution items
        const isCustomItem = itemId.startsWith('ai-') || itemId.startsWith('manual-') || itemId.startsWith('solution-') || isPlanItemInstanceId(itemId);
        if (isCustomItem) {
            // Look in state.records.all first
            let customRecord = state.records.all.find(r => r.id === itemId);

            // For solution items, also check the solution records registry
            if (!customRecord && itemId.startsWith('solution-') && window._solutionRecords) {
                customRecord = window._solutionRecords.get(itemId);
            }

            if (customRecord) {
                if (customRecord._categorization) {
                    customCategorizationCount += 1;
                    console.log('[SESSION-SAVE DEBUG] Custom record categorization detected', {
                        recordId: customRecord.id,
                        recordName: customRecord.fields?.Name,
                        baseCategories: customRecord._categorization.baseCategories || [],
                        tagsCount: customRecord._categorization.tags?.length || 0,
                        fieldsCategories: customRecord.fields?.Categories,
                        fieldsCategory: customRecord.fields?.Category
                    });
                }
                customRecordsToSave[itemId] = {
                    id: customRecord.id,
                    fields: customRecord.fields,
                    _categorization: isLocalManualItem(customRecord) ? customRecord._categorization : undefined,
                    planSourceId: customRecord.planSourceId,
                    isAI: itemId.startsWith('ai-'),
                    isManual: itemId.startsWith('manual-') || customRecord.isManual === true,
                    isSolution: itemId.startsWith('solution-') || customRecord.isSolution === true,
                    parentConceptId: customRecord.parentConceptId || customRecord.parentConceptRecord?.id,
                    solutionData: customRecord.solutionData,
                    // Preserve research data for solution items that have been "dug"
                    _researchData: customRecord._researchData,
                    _aiConfidence: customRecord._aiConfidence
                };
            }
        }
    }

    const categorizationRecords = state.records.all.filter(r => r && r._categorization);
    if (categorizationRecords.length > 0) {
        const nonCustomCategorized = categorizationRecords.filter(r => !(r.id || '').startsWith('ai-') && !(r.id || '').startsWith('manual-') && !(r.id || '').startsWith('solution-'));
        console.log('[SESSION-SAVE DEBUG] Records with _categorization in state', {
            total: categorizationRecords.length,
            customCount: customCategorizationCount,
            nonCustomCount: nonCustomCategorized.length,
            nonCustomSample: nonCustomCategorized.slice(0, 5).map(r => ({
                recordId: r.id,
                recordName: r.fields?.Name,
                fieldsCategories: r.fields?.Categories,
                fieldsCategory: r.fields?.Category
            }))
        });
    }

    const sessionData = {
        // Per-plan background seed. Rides in this existing JSON blob, so there is no schema
        // change and no migration. Only written once the session has an id, so a brand-new
        // plan cannot persist the placeholder seed; the next save fills it in.
        background: state.session.id
            ? {
                seed: typeof state.session.backgroundSeed === 'number' ? state.session.backgroundSeed : undefined,
                // Which conversations exist on this plan. Persisted so the background is
                // already right the moment a plan opens, before chat history is fetched.
                chatThreads: Array.from(state.session.chatThreads || []),
            }
            : undefined,
        // Open chat/task count snapshot, read by the plans list for plans that aren't open.
        openConversations: getOpenConversationSnapshotForSave(),
        ideasItems: Object.fromEntries(state.cart.items),
        lockedInItems: Object.fromEntries(state.cart.lockedItems),
        itemReactions: reactionsForSaving,
        userProfiles: Object.fromEntries(state.session.userProfiles),
        eventDetails: Object.fromEntries(state.eventDetails.combined),
        itemPositions: Object.fromEntries(state.session.itemPositions),
        // Plan item organization for presentation view
        planItemOrder: state.session.planItemOrder || [],
        archivedItems: Array.from(state.session.archivedItems || []),
        completedItems: Array.from(state.session.completedItems || []),
        goalItems: Array.from(state.session.goalItems || []),
        // Combined items: Map<targetId, { sources: Set, hybridData: Object }> -> Object<targetId, { sources: Array, hybridData: Object }>
        combinedItems: state.session.combinedItems
            ? Object.fromEntries(
                Array.from(state.session.combinedItems.entries()).map(([target, entry]) => {
                    // Handle both old Set format and new object format
                    if (entry instanceof Set) {
                        return [target, { sources: Array.from(entry), hybridData: null }];
                    }
                    const sources = entry.sources instanceof Set ? Array.from(entry.sources) : (Array.isArray(entry.sources) ? entry.sources : []);
                    return [target, { sources, hybridData: entry.hybridData || null }];
                })
            )
            : {},
        // Related groups (grouped options)
        relatedGroups: state.session.relatedGroups || [],
        // Store full custom record data for persistence across refreshes
        // Uses 'aiRecords' key for backward compatibility with existing sessions
        // Contains both AI-generated items and manually added items
        aiRecords: customRecordsToSave,
        // Item iterations / variations (Decision 1C: Hybrid - item-level data + session-level active indices)
        itemIterations: serializeAllIterations(),
        // Session-level active variation indices (which variation is selected per item in this session)
        activeVariationIndices: getActiveVariationIndices()
    };
    // Only written when someone has left, so plans without it keep their exact shape.
    // Saving the plan yourself means you're back, so you drop off the list.
    const selfId = state.session.user.isAuthenticated ? state.session.user.id : null;
    const leftCollaborators = (state.session.leftCollaborators || []).filter(id => id && id !== selfId);
    if (leftCollaborators.length > 0) sessionData.leftCollaborators = leftCollaborators;
    // Only written once an invite has gone out (keeps the plan in the plans list).
    if (state.session.invitesSent) sessionData.invitesSent = true;
    return sessionData;
}

/** Read the stored plan record directly (no caches), for merging and freshness checks. */
async function fetchLatestSessionRecord(sessionId) {
    if (!sessionId || !String(sessionId).startsWith('rec')) return null;
    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
    const response = await fetch(url, { headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` } });
    if (!response.ok) throw new Error(`Could not read the latest plan (${response.status})`);
    return response.json();
}

function ensureCurrentUserProfile() {
    if (state.session.user.isAuthenticated && state.session.user.id && !state.session.userProfiles.has(state.session.user.id)) {
        state.session.userProfiles.set(state.session.user.id, state.session.user.name || 'User');
    }
}

function planItemName(id, data) {
    return getRecordById(id)?.fields?.Name || data?.aiRecords?.[id]?.fields?.Name || 'an item';
}

function announcePlanEvent(type, detail) {
    try { window.dispatchEvent(new CustomEvent(type, { detail })); } catch (e) { /* non-browser */ }
}

/**
 * Bookkeeping after a successful save: remember what is now stored, apply other
 * devices' changes that the merge folded in, and announce the save (live refresh
 * for collaborators + Plan History).
 */
async function afterPlanSaved({ isCreateSave, syncBase, localSnapshot, payloadData, mergeOutcome, serializedSessionData }) {
    try {
        const sessionId = state.session.id;
        const before = syncBase || {};
        const changes = isCreateSave ? [] : describePlanChanges(before, localSnapshot || {}, id => planItemName(id, localSnapshot));
        const remoteChanged = !!mergeOutcome?.remoteChanged;
        const editedMeanwhile = state.ui.saveState !== 'SAVING';

        state.session.syncBaseRaw = serializedSessionData;
        if (remoteChanged && !editedMeanwhile) {
            await hydrateSessionState(safeClone(payloadData));
            ensureCurrentUserProfile();
            state.session.syncBase = safeClone(buildSessionData());
            state.session.contentFingerprint = computePlanContentFingerprint();
            announcePlanEvent('plan-remote-applied', { sessionId, reason: 'merge' });
        } else if (remoteChanged) {
            // New edits started during this save: keep them, and let the next save
            // merge again. Forget the stored copy so the screen refreshes after that.
            state.session.syncBase = localSnapshot;
            state.session.syncBaseRaw = null;
        } else {
            state.session.syncBase = localSnapshot || safeClone(payloadData);
        }

        if (!isCreateSave && (changes.length || remoteChanged)) {
            announcePlanEvent('plan-saved', { sessionId, changes, merged: remoteChanged });
        }
    } catch (error) {
        console.warn('[SESSION-SAVE] Post-save sync step failed:', error.message);
    }
}

let refreshInFlight = null;

/**
 * Bring this device up to date with the stored plan if another device changed it.
 * Skipped while this device has unsaved edits (their save merges instead), unless
 * `force` is set (used to undo changes a view-only visitor made on screen).
 * @returns {Promise<boolean>} whether newer data was applied
 */
export function refreshSessionFromRemote({ force = false, reason = 'check' } = {}) {
    if (refreshInFlight) return refreshInFlight;
    const sessionId = state.session?.id;
    const busy = () => ['MODIFIED', 'SAVING'].includes(state.ui.saveState);
    if (!sessionId || state.ui.isInitializing || (!force && busy())) return Promise.resolve(false);
    refreshInFlight = (async () => {
        try {
            const latest = await fetchLatestSessionRecord(sessionId);
            if (!latest || state.session.id !== sessionId) return false;
            const raw = latest.fields?.['Items with Variations'] || '';
            if (!raw || (!force && raw === state.session.syncBaseRaw)) return false;
            if (!force && busy()) return false; // an edit started meanwhile; its save merges
            const latestData = JSON.parse(raw);
            if (!force && state.session.syncBase && !hasMeaningfulDifference(latestData, state.session.syncBase)) {
                state.session.syncBaseRaw = raw; // only bookkeeping changed; nothing to show
                return false;
            }
            await hydrateSessionState(latestData);
            ensureCurrentUserProfile();
            const known = state.session.loadedCollaborators || [];
            for (const id of latest.fields?.Collaborators || []) if (!known.includes(id)) known.push(id);
            state.session.loadedCollaborators = known;
            state.session.syncBaseRaw = raw;
            state.session.syncBase = safeClone(buildSessionData());
            state.session.contentFingerprint = computePlanContentFingerprint();
            if (force && busy()) state.ui.saveState = 'SAVED';
            announcePlanEvent('plan-remote-applied', { sessionId, reason });
            return true;
        } catch (error) {
            console.warn('[PLAN-SYNC] Could not refresh the plan:', error.message);
            return false;
        } finally {
            refreshInFlight = null;
        }
    })();
    return refreshInFlight;
}

export async function saveSessionToAirtable() {
    const hasPlanData = state.cart.items.size > 0 || state.cart.lockedItems.size > 0;
    const hasDetails = state.eventDetails.combined.size > 0;
    const hasReactions = state.session.reactions.size > 0;
    const needsInitialSave = !state.session.id;
    const hasInvites = !!state.session.invitesSent;

    if (!hasPlanData && !hasDetails && !hasReactions && !needsInitialSave && !hasInvites) {
        log('API', 'saveSessionToAirtable: No changes or data to save, skipping.');
        state.ui.saveState = 'SAVED';
        // Check if ui.updateSaveShareButton exists before calling
        if (typeof ui !== 'undefined' && ui.updateSaveShareButton) {
            ui.updateSaveShareButton();
        }
        return false;
    }

    // Signed-out visitors can view, but not change, plans that signed-in people work on.
    if (isPlanReadOnly()) {
        log('API', 'saveSessionToAirtable: plan is view-only for signed-out visitors; not saving.');
        state.ui.saveState = 'SAVED';
        // Background saves from just viewing (presence, profiles) are skipped quietly;
        // an actual change on screen is undone and the visitor is asked to sign in.
        const contentChanged = computePlanContentFingerprint() !== state.session.contentFingerprint ||
            !deepEqual(safeClone(buildSessionData().itemReactions) || {}, state.session.syncBase?.itemReactions || {});
        if (contentChanged) {
            blockIfReadOnly('save changes');
            try { window.dispatchEvent(new CustomEvent('plan-readonly-revert')); } catch (e) { /* non-browser */ }
        }
        return false;
    }

    const sessionStatus = state.session.id ? `UPDATE (id: ${state.session.id})` : 'CREATE (new session)';
    log('API', `saveSessionToAirtable: Triggered for ${sessionStatus}`);
    state.ui.saveState = 'SAVING';
    if (typeof ui !== 'undefined' && ui.updateSaveShareButton) ui.updateSaveShareButton();

    const sessionData = buildSessionData();

    // Plan activity (creator / editors / last edited) for the hamburger plan list.
    const isCreateSave = !state.session.id;
    const contentFingerprint = computePlanContentFingerprint();
    const isEditSave = isCreateSave || contentFingerprint === null || contentFingerprint !== state.session.contentFingerprint;
    const nextPlanActivity = buildNextPlanActivity({ isCreate: isCreateSave, isEdit: isEditSave });
    sessionData.planActivity = nextPlanActivity;
    console.log(`[PLAN-ACTIVITY] Save is ${isEditSave ? 'an EDIT' : 'not a content edit'} (editors: [${nextPlanActivity.editors}])`);

    // v3.8: Preserve _streamMeta during session saves so viewer page stream detection works.
    // Without this, session saves overwrite the field and destroy stream metadata.
    if (state.stream?.isActive && state.stream?.channelName) {
        sessionData._streamMeta = {
            active: true,
            hostUserId: state.stream.hostUserId || state.session.user?.id || null,
            startedAt: state.stream.startedAtIso || new Date(state.stream.startedAt || Date.now()).toISOString(),
            channelName: state.stream.channelName,
        };
    }

    // DEBUG: Log what's being saved for archived/completed items
    console.log('[SESSION-SAVE DEBUG] Saving archivedItems:', sessionData.archivedItems);
    console.log('[SESSION-SAVE DEBUG] Saving completedItems:', sessionData.completedItems);

    // Merge onto the latest stored plan: apply only what this device changed since it
    // last loaded/saved, so an older copy (e.g. a dormant tab) never reverts newer edits.
    const syncBase = state.session.syncBase;
    const localSnapshot = safeClone(sessionData);
    let payloadData = sessionData;
    let mergeOutcome = null;
    if (!isCreateSave && syncBase && localSnapshot) {
        try {
            const latest = await fetchLatestSessionRecord(state.session.id);
            if (latest) {
                const known = state.session.loadedCollaborators || [];
                for (const id of latest.fields?.Collaborators || []) {
                    if (!known.includes(id)) known.push(id);
                }
                state.session.loadedCollaborators = known;
                const remoteRaw = latest.fields?.['Items with Variations'] || '';
                if (remoteRaw && remoteRaw !== state.session.syncBaseRaw) {
                    mergeOutcome = mergeSessionData(syncBase, localSnapshot, JSON.parse(remoteRaw));
                    payloadData = mergeOutcome.merged;
                    console.log(`[SESSION-SAVE] Plan changed elsewhere since this device loaded it; merged this device's changes onto the latest version.`);
                }
            }
        } catch (mergeError) {
            console.warn('[SESSION-SAVE] Could not check the latest plan before saving:', mergeError.message);
        }
    }
    const savedDetails = new Map(Object.entries(payloadData.eventDetails || {}));

    const sessionName = savedDetails.get(CONSTANTS.DETAIL_TYPES.EVENT_NAME) || `New Plan - ${new Date().toLocaleDateString()}`;
    const dateValue = savedDetails.get(CONSTANTS.DETAIL_TYPES.DATE);
    let formattedDate = null;
    if (dateValue) {
        const dateToFormat = Array.isArray(dateValue) ? dateValue[0] : dateValue;
        const dateObj = new Date(dateToFormat);
        if (!isNaN(dateObj.getTime())) {
             formattedDate = dateObj.toISOString().split('T')[0];
        }
    }

    const allUserIds = Array.from(state.session.userProfiles.keys());
    const validCollaboratorIds = allUserIds.filter(id => id && typeof id === 'string' && id.startsWith('rec'));
     if (state.session.user.isAuthenticated && state.session.user.id && !validCollaboratorIds.includes(state.session.user.id)) {
          validCollaboratorIds.push(state.session.user.id);
     }
    // Never drop collaborators that were already on the record (e.g. people who joined via a
    // shared link but are not in this browser's userProfiles). Dropping them made the plan
    // vanish from their hamburger plan list after someone else edited it.
    if (!isCreateSave) {
        const existing = (state.session.loadedCollaborators || []).filter(id => id && typeof id === 'string' && id.startsWith('rec'));
        for (let i = existing.length - 1; i >= 0; i--) {
            if (!validCollaboratorIds.includes(existing[i])) validCollaboratorIds.unshift(existing[i]);
        }
    }
    // ...except people who left the plan on purpose.
    const leftIds = Array.isArray(payloadData.leftCollaborators) ? payloadData.leftCollaborators : [];
    if (leftIds.length > 0) {
        const selfId = state.session.user.isAuthenticated ? state.session.user.id : null;
        for (let i = validCollaboratorIds.length - 1; i >= 0; i--) {
            if (validCollaboratorIds[i] !== selfId && leftIds.includes(validCollaboratorIds[i])) validCollaboratorIds.splice(i, 1);
        }
    }

    const storesValue = state.ui.activeShopId ? [state.ui.activeShopId] : null;

    // Safely serialize session data, handling potential circular references
    let serializedSessionData;
    try {
        serializedSessionData = JSON.stringify(payloadData, null, 2);
    } catch (stringifyError) {
        console.error('[SESSION-SAVE] JSON.stringify failed, attempting safe serialization:', stringifyError.message);
        // Use a replacer to break circular references
        const seen = new WeakSet();
        serializedSessionData = JSON.stringify(payloadData, (key, value) => {
            // Skip parentConceptRecord to avoid circular references
            if (key === 'parentConceptRecord') return undefined;
            if (typeof value === 'object' && value !== null) {
                if (seen.has(value)) return undefined;
                seen.add(value);
            }
            return value;
        }, 2);
    }

    const fields = {
        "Name": sessionName,
        "Items with Variations": serializedSessionData,
        "Collaborators": validCollaboratorIds,
        "Guest Count": parseInt(savedDetails.get(CONSTANTS.DETAIL_TYPES.GUEST_COUNT), 10) || null,
        "Goals": savedDetails.get(CONSTANTS.DETAIL_TYPES.GOALS) || null,
        "Stores": storesValue
    };
    if (formattedDate) {
        fields["Date"] = formattedDate;
    }

    const payload = { fields };
    const isUpdate = state.session.id !== null;
    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}` + (isUpdate ? `/${state.session.id}` : '');
    const method = isUpdate ? 'PATCH' : 'POST';
    const operationId = crypto.randomUUID();
    console.log(`[SESSION-SAVE] Mode: ${isUpdate ? 'UPDATE' : 'CREATE'}, SessionId: ${state.session.id}, Collaborators: [${validCollaboratorIds}]`);

    try {
        const response = await fetch(url, {
            method: method,
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(isUpdate ? payload : { records: [payload] })
        }, operationId);

        if (!response.ok) throw await planWriteError(response);

        const result = await response.json();

        state.session.planActivity = payloadData.planActivity || nextPlanActivity;
        state.session.contentFingerprint = contentFingerprint;
        state.session.loadedCollaborators = [...validCollaboratorIds];
        state.session.storeIds = storesValue || [];
        await afterPlanSaved({ isCreateSave, syncBase, localSnapshot, payloadData, mergeOutcome, serializedSessionData });

        if (!isUpdate && result.records && result.records.length > 0) {
            const newSessionId = result.records[0].id;

            state.session.id = newSessionId;
            state.session.isOwned = true;
            window.history.replaceState({}, document.title, `?session=${newSessionId}${state.ui.activeShopId ? `&${getShopUrlParam(state.ui.activeShopId, state.stores.all)}` : ''}`);
            log('API', `New session created with ID: ${newSessionId}`);
            console.log(`[SESSION-SAVE] New session created: ${newSessionId}. User authenticated: ${state.session.user.isAuthenticated}, userId: ${state.session.user.id}`);
            if(state.session.user.isAuthenticated && state.session.user.id) {
                console.log(`[SESSION-SAVE] Associating new session ${newSessionId} with user ${state.session.user.id}...`);
                 await associateSessionWithUser(newSessionId, state.session.user.id);
                 console.log(`[SESSION-SAVE] Association complete for new session.`);
            } else {
                console.log(`[SESSION-SAVE] User not authenticated. New session ${newSessionId} will NOT be associated with any user yet.`);
            }
            document.dispatchEvent(new CustomEvent('sessionReady'));
            document.dispatchEvent(new CustomEvent('planCreated'));
        } else if (isUpdate) {
             log('API', `Successfully updated session ${state.session.id}`);
        }

        state.ui.saveState = 'SAVED';
        if (typeof ui !== 'undefined' && ui.updateSaveShareButton) ui.updateSaveShareButton();
        return true;

    } catch (error) {
        log('API', `Failed to save session: ${error.message}`);

        // If this is a server error or network error, queue the write for later
        const isServerOrNetworkError = error.status >= 500 || /failed to fetch|networkerror|timed out/i.test(error.message);

        if (isUpdate && isServerOrNetworkError) {
            // Queue the session update for when Airtable comes back
            const requestBody = JSON.stringify(payload);
            enqueueWrite({
                type: 'session_save',
                operationId,
                actorId: state.session.user?.isAuthenticated ? state.session.user.id : null,
                url: url,
                method: method,
                headers: { 'Content-Type': 'application/json' },
                body: requestBody
            });
            setAirtableStatus(false);
            startHealthChecks(PERSONAL_ACCESS_TOKEN, BASE_ID);
            state.ui.saveState = 'QUEUED';
            if (typeof ui !== 'undefined' && ui.updateSaveShareButton) ui.updateSaveShareButton();
            console.warn('[SESSION-SAVE] ⚠️ Save queued for when Airtable comes back online');
            return true; // Return true so the app doesn't show an error to the user
        }

        state.ui.saveState = 'ERROR';
        if (typeof ui !== 'undefined' && ui.updateSaveShareButton) ui.updateSaveShareButton();
        alert(`Could not save your plan: ${error.message}.`);
        return false;
    }
}

/**
 * Triggers a debounced plan save via window.triggerSave if available,
 * or saves immediately via saveSessionToAirtable.
 */
export function triggerSave() {
    if (typeof window !== 'undefined' && typeof window.triggerSave === 'function') {
        return window.triggerSave();
    }
    return saveSessionToAirtable();
}

/**
 * Phase 5: Add an item to a specific session/project
 * Used for cross-project "Add to Project" functionality
 * @param {string} sessionId - The target session/project ID
 * @param {string} itemId - The item record ID to add
 * @param {Object} itemInfo - Item info (quantity, selections, note)
 * @returns {Promise<boolean>} - Success status
 */
export async function addItemToSession(sessionId, itemId, itemInfo = {}) {
    if (!sessionId || !itemId) {
        console.error('[API] addItemToSession: Missing sessionId or itemId');
        return false;
    }

    log('API', `Adding item ${itemId} to session ${sessionId}`);

    try {
        // First, fetch the current session data
        const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
        const response = await fetch(url, {
            headers: {
                'Authorization': `Bearer ${AIRTABLE_API_KEY}`,
                'Content-Type': 'application/json'
            }
        });

        if (!response.ok) {
            throw new Error(`Failed to fetch session: ${response.status}`);
        }

        const sessionRecord = await response.json();
        let sessionData = {};

        // Parse existing Items with Variations data
        const existingData = sessionRecord.fields?.['Items with Variations'];
        if (existingData) {
            try {
                sessionData = JSON.parse(existingData);
            } catch (e) {
                console.error('[API] Failed to parse existing session data:', e);
                sessionData = { lockedInItems: {}, ideasItems: {} };
            }
        } else {
            sessionData = { lockedInItems: {}, ideasItems: {} };
        }

        // Add the item to lockedInItems (the plan)
        if (!sessionData.lockedInItems) {
            sessionData.lockedInItems = {};
        }

        // Check if item already exists
        if (sessionData.lockedInItems[itemId]) {
            log('API', `Item ${itemId} already exists in session ${sessionId}`);
            return true; // Already there, consider success
        }

        // Add the item with default info
        sessionData.lockedInItems[itemId] = {
            quantity: itemInfo.quantity || 1,
            selectedOptionIndex: itemInfo.selectedOptionIndex || 0,
            selections: itemInfo.selections || {},
            note: itemInfo.note || ''
        };

        // If this is an AI-generated item, also save its full record data
        // so it persists in the target session
        if (itemId.startsWith('ai-')) {
            const aiRecord = state.records.all.find(r => r.id === itemId);
            if (aiRecord) {
                if (!sessionData.aiRecords) {
                    sessionData.aiRecords = {};
                }
                sessionData.aiRecords[itemId] = {
                    id: aiRecord.id,
                    fields: aiRecord.fields,
                    isAI: true
                };
                log('API', `Also saving AI record data for ${itemId} to session ${sessionId}`);
            }
        }

        // Update the session in Airtable
        const updateUrl = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
        const updateResponse = await fetch(updateUrl, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${AIRTABLE_API_KEY}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                fields: {
                    'Items with Variations': JSON.stringify(sessionData)
                }
            })
        });

        if (!updateResponse.ok) {
            throw new Error(`Failed to update session: ${updateResponse.status}`);
        }

        log('API', `Successfully added item ${itemId} to session ${sessionId}`);
        return true;

    } catch (error) {
        console.error('[API] Error adding item to session:', error);
        return false;
    }
}

// --- Server-side backup helpers (Netlify Blobs) ---
let _serverBackupCache = null; // In-memory cache to avoid duplicate fetches within same page load

/**
 * Trigger a server-side backup of Airtable data to Netlify Blobs.
 * Called after successful Airtable fetches (fire-and-forget, non-blocking).
 */
function _triggerServerBackup() {
    // Fire-and-forget — don't await, don't block the UI
    fetch('/api/airtable-backup', { method: 'POST' })
        .then(res => {
            if (res.ok) {
                console.log('[BACKUP] ✅ Server-side Airtable backup triggered successfully');
            } else {
                console.warn('[BACKUP] Server backup trigger returned:', res.status);
            }
        })
        .catch(err => {
            console.warn('[BACKUP] Failed to trigger server backup (non-critical):', err.message);
        });
}

/**
 * Fetch backed-up catalog data from the server-side Netlify Blobs backup.
 * Used as a last resort when both Airtable and localStorage cache are unavailable.
 * @returns {Promise<{items: Array, stores: Array, backupTimestamp: number, backupAge: number} | null>}
 */
async function _fetchFromServerBackup() {
    // Return cached result if we already fetched this page load
    if (_serverBackupCache) {
        console.log('[BACKUP] Returning in-memory cached backup data');
        return _serverBackupCache;
    }

    try {
        console.log('[BACKUP] Fetching from /api/airtable-backup...');
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        const response = await fetch('/api/airtable-backup', {
            signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (!response.ok) {
            // Try to read the error body for diagnostic info
            let errorDetail = '';
            try {
                const errorBody = await response.json();
                errorDetail = JSON.stringify(errorBody);
            } catch (_) {
                try { errorDetail = await response.text(); } catch (_2) { /* ignore */ }
            }
            console.warn(`[BACKUP] Server backup returned: ${response.status} ${response.statusText}`, errorDetail ? `| Detail: ${errorDetail}` : '');
            return null;
        }

        const data = await response.json();
        _serverBackupCache = data;
        console.log(`[BACKUP] Retrieved server backup: ${data.items?.length || 0} items, ${data.stores?.length || 0} stores, age: ${data.backupAge ? Math.round(data.backupAge / 60000) + 'm' : 'unknown'}`);
        return data;
    } catch (err) {
        console.warn('[BACKUP] Failed to fetch server backup:', err.message);
        return null;
    }
}
// --- End server-side backup helpers ---

// REPLACE this function in api.js (around line 348)

export async function fetchAllRecords() {
    console.log('[FETCH DEBUG] ========== fetchAllRecords CALLED ==========');
    let allRecords = [];
    let offset = null;

    // --- List ALL fields needed - MAKE SURE THESE MATCH AIRTABLE EXACTLY ---
    const fieldsToFetch = [
        'Name',
        'Price',
        'Description',
        'Options',
        'Parent Item',
        'Status',
        'Pricing Type',
        'Headcount min',
        'Media Tags',
        'Curated Images',
        'Categories',
        'Subcategories',
        'iCal URL',
        'Lead Time (days)',
        'Item Type',
        'Stores',
        'RSVPs',
        'RSVPMaybe',
        'RSVPNo',
        'Date',
        'Time',
        'Chat Enabled',
        'Duration',
        'Capacity',
        'Location Details',
        'Additional Information',
        'Rankings',
        'AI_Profile',
        'LinkedSession'
    ];
    // --- END OF FIELD LIST ---
    console.log('[FETCH DEBUG] Fields to fetch:', fieldsToFetch.length, 'fields including Item Type and LinkedSession');

    // --- Build the fields query parameter ---
    const fieldsQuery = fieldsToFetch.map(field => `fields%5B%5D=${encodeURIComponent(field)}`).join('&');

    // --- FIX: Add fieldsQuery *after* the question mark ---
    const baseUrl = `https://api.airtable.com/v0/${BASE_ID}/${TABLE_ID}?${fieldsQuery}`;
    // --- END FIX ---
    console.log('[FETCH DEBUG] Base URL for Items table:', baseUrl.substring(0, 100) + '...');
    console.log('[FETCH DEBUG] TABLE_ID:', TABLE_ID);

    log('API', `Fetching items URL (with fields): ${baseUrl}`); // Log the full URL

    try {
        do {
            let url = baseUrl; // Start with base URL including fields
            if (offset) {
                // Append offset correctly
                url += `&offset=${offset}`;
            }

            console.log(`[FETCH DEBUG] Requesting URL (page ${allRecords.length > 0 ? Math.ceil(allRecords.length / 100) + 1 : 1}):`, url.substring(0, 100) + '...');

            const response = await fetchWithAirtableRetry(url, {
                headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
            });

            if (!response.ok) {
                // Log status and potentially body for debugging
                const errorText = await response.text();
                console.error(`[FETCH DEBUG] Airtable Error fetching items: Status ${response.status}`, errorText);
                console.error(`[FETCH DEBUG] Response headers:`, Object.fromEntries([...response.headers.entries()].filter(([k]) => k.startsWith('x-') || k === 'content-type')));
                throw new Error(`Failed to fetch items from Airtable. Status: ${response.status}`);
            }
            const data = await response.json();
            console.log(`[FETCH DEBUG] Page fetched: ${data.records.length} records`);
            allRecords = allRecords.concat(data.records);
            offset = data.offset;
        } while (offset);

        console.log('[FETCH DEBUG] ========== ANALYZING FETCHED RECORDS ==========');
        console.log('[FETCH DEBUG] Total item records fetched:', allRecords.length);

        // Analyze records by Item Type
        const itemTypeStats = {};
        const packagesFound = [];
        allRecords.forEach(record => {
            const itemType = record.fields['Item Type'] || 'Undefined';
            itemTypeStats[itemType] = (itemTypeStats[itemType] || 0) + 1;

            // Specifically track packages
            if (itemType === 'Package') {
                packagesFound.push({
                    id: record.id,
                    name: record.fields.Name,
                    status: record.fields.Status,
                    linkedSession: record.fields.LinkedSession
                });
            }
        });
        console.log('[FETCH DEBUG] Item types breakdown:', JSON.stringify(itemTypeStats, null, 2));
        console.log('[FETCH DEBUG] Packages found:', packagesFound.length);
        if (packagesFound.length > 0) {
            console.log('[FETCH DEBUG] Package details:', JSON.stringify(packagesFound, null, 2));
        }

        log('API', `Total item records fetched: ${allRecords.length}`);
        if (allRecords.length > 0) {
            // Log the actual fields received for the first record
            console.log('[FETCH DEBUG] Fields received for first record:', Object.keys(allRecords[0].fields));
        } else {
            console.log('[FETCH DEBUG] No records received from Airtable.');
        }

        // Filter and return
        const filteredRecords = allRecords.filter(record => record.fields && record.fields.Name);
        console.log('[FETCH DEBUG] Records after Name filter:', filteredRecords.length);

        // Check if any packages were filtered out
        const filteredPackages = filteredRecords.filter(r => r.fields['Item Type'] === 'Package');
        console.log('[FETCH DEBUG] Packages after Name filter:', filteredPackages.length);

        console.log('[FETCH DEBUG] ========== fetchAllRecords COMPLETE ==========');

        // Cache successfully fetched records for offline fallback
        setAirtableStatus(true);
        cacheItems(filteredRecords);

        // Trigger server-side backup in the background (fire-and-forget)
        _triggerServerBackup();

        return filteredRecords;
    } catch (error) {
        console.error("[FETCH DEBUG] Error fetching all item records:", error);

        // Tier 2: Attempt to serve from localStorage cache
        console.warn('[FETCH DEBUG] ⏳ Tier 2: Checking localStorage cache for items...');
        const cached = getCachedItems();
        if (cached) {
            setAirtableStatus(false);
            startHealthChecks(PERSONAL_ACCESS_TOKEN, BASE_ID);
            console.warn(`[FETCH DEBUG] ✅ Tier 2 SUCCESS: Serving ${cached.records.length} items from local cache (cached ${cached.isStale ? 'STALE - ' : ''}${new Date(cached.timestamp).toLocaleString()})`);
            return cached.records;
        }
        console.warn('[FETCH DEBUG] ❌ Tier 2 FAILED: No local cache available');

        // Tier 3: Attempt to serve from server-side Netlify Blobs backup
        console.warn('[FETCH DEBUG] ⏳ Tier 3: Trying server-side Netlify Blobs backup...');
        try {
            const backup = await _fetchFromServerBackup();
            if (backup && backup.items && backup.items.length > 0) {
                setAirtableStatus(false);
                startHealthChecks(PERSONAL_ACCESS_TOKEN, BASE_ID);
                // Also populate localStorage cache from the backup for future use
                cacheItems(backup.items);
                console.warn(`[FETCH DEBUG] ✅ Tier 3 SUCCESS: Serving ${backup.items.length} items from server backup (backed up ${backup.backupAge ? Math.round(backup.backupAge / 60000) + 'm ago' : 'unknown time ago'})`);
                return backup.items;
            }
            console.warn('[FETCH DEBUG] ❌ Tier 3 FAILED: No backup data available (backup may not have been seeded yet)');
        } catch (backupError) {
            console.warn('[FETCH DEBUG] ❌ Tier 3 ERROR:', backupError.message);
        }

        throw error; // All fallbacks exhausted, re-throw
    }
}

export async function fetchAllStores() {
    let records = [];
    let offset = null;
    const baseUrl = `https://api.airtable.com/v0/${BASE_ID}/${STORES_TABLE_NAME}?`;
    log('API', `Fetching stores from base URL: ${baseUrl}`);
    try {
        do {
            const url = offset ? `${baseUrl}&offset=${offset}` : baseUrl;
            const response = await fetchWithAirtableRetry(url, {
                headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
            });
            if (!response.ok) {
                const errorText = await response.text();
                console.error('[FETCH DEBUG] Airtable Error fetching stores: Status', response.status, errorText);
                console.error(`[FETCH DEBUG] Response headers:`, Object.fromEntries([...response.headers.entries()].filter(([k]) => k.startsWith('x-') || k === 'content-type')));
                throw new Error(`Failed to fetch stores from Airtable. Status: ${response.status}`);
            }
            const data = await response.json();
            records = records.concat(data.records);
            offset = data.offset;
        } while (offset);
        log('API', `Total stores fetched: ${records.length}`);
        const filteredStores = records.filter(record => record.fields && record.fields.Name);

        // Cache successfully fetched stores for offline fallback
        setAirtableStatus(true);
        cacheStores(filteredStores);

        return filteredStores;
    } catch (error) {
        console.error("Error fetching all stores:", error);

        // Tier 2: Attempt to serve from localStorage cache
        console.warn('[FETCH DEBUG] ⏳ Tier 2: Checking localStorage cache for stores...');
        const cached = getCachedStores();
        if (cached) {
            setAirtableStatus(false);
            startHealthChecks(PERSONAL_ACCESS_TOKEN, BASE_ID);
            console.warn(`[FETCH DEBUG] ✅ Tier 2 SUCCESS: Serving ${cached.records.length} stores from local cache (cached ${cached.isStale ? 'STALE - ' : ''}${new Date(cached.timestamp).toLocaleString()})`);
            return cached.records;
        }
        console.warn('[FETCH DEBUG] ❌ Tier 2 FAILED: No local store cache available');

        // Tier 3: Attempt to serve from server-side Netlify Blobs backup
        console.warn('[FETCH DEBUG] ⏳ Tier 3: Trying server-side Netlify Blobs backup for stores...');
        try {
            const backup = await _fetchFromServerBackup();
            if (backup && backup.stores && backup.stores.length > 0) {
                setAirtableStatus(false);
                startHealthChecks(PERSONAL_ACCESS_TOKEN, BASE_ID);
                cacheStores(backup.stores);
                console.warn(`[FETCH DEBUG] ✅ Tier 3 SUCCESS: Serving ${backup.stores.length} stores from server backup (backed up ${backup.backupAge ? Math.round(backup.backupAge / 60000) + 'm ago' : 'unknown time ago'})`);
                return backup.stores;
            }
            console.warn('[FETCH DEBUG] ❌ Tier 3 FAILED: No backup store data available');
        } catch (backupError) {
            console.warn('[FETCH DEBUG] ❌ Tier 3 ERROR:', backupError.message);
        }

        throw error; // All fallbacks exhausted, re-throw
    }
}

// In: api.js (Add this function near fetchAllStores)

/**
 * Fetches name and relevant title information for a given array of store IDs.
 * @param {string[]} storeIds - Array of Airtable Store record IDs.
 * @returns {Promise<Array<Object>>} A promise that resolves to an array of store objects.
 */
export async function fetchStoreDetailsByIds(storeIds) {
    if (!storeIds || storeIds.length === 0) {
        return [];
    }

    const formula = `OR(${storeIds.map(id => `RECORD_ID()='${id}'`).join(',')})`;
    const encodedFormula = encodeURIComponent(formula);
    // Fetch only the Name and Shop Title
    const fieldsQuery = `fields%5B%5D=Name&fields%5B%5D=Shop%20Title`; 
    
    const url = `https://api.airtable.com/v0/${BASE_ID}/${STORES_TABLE_NAME}?filterByFormula=${encodedFormula}&${fieldsQuery}`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });
        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error fetching store details:', errorText);
            throw new Error('Failed to fetch store details from Airtable.');
        }
        const data = await response.json();
        log('API', `Fetched ${data.records.length} store details.`);
        return data.records.map(record => ({
            id: record.id,
            name: record.fields.Name,
            shopTitle: record.fields['Shop Title']
        }));
    } catch (error) {
        console.error("Error fetching store details:", error);
        return [];
    }
}

const pendingCalendarRequests = new Map();

export async function fetchCalendarForRecord(record) {
    if (!record || !record.fields) return [];
    const icalUrl = record.fields[CONSTANTS.FIELD_NAMES.ICAL_URL];
    const recordName = record.fields.Name || record.id;
    if (!icalUrl) return [];

    if (state.calendar.busyTimes.has(icalUrl)) {
        return state.calendar.busyTimes.get(icalUrl);
    }

    if (pendingCalendarRequests.has(icalUrl)) {
        return pendingCalendarRequests.get(icalUrl);
    }

    console.log(`[ICAL] Fetching calendar for "${recordName}"...`);

    const promise = (async () => {
        try {
            const proxyUrl = `/api/calendar?url=${encodeURIComponent(icalUrl)}&debug=1`;
            const response = await fetch(proxyUrl);
            if (!response.ok) {
                throw new Error(`Calendar proxy error: ${response.status} ${response.statusText}`);
            }
            const data = await response.json();
            // The calendar function returns a plain array by default, or
            // { busyTimes, meta } when ?debug=1 is requested. Support both so a
            // shape change can never break availability handling.
            const busyTimes = Array.isArray(data) ? data : (data.busyTimes || []);
            const meta = Array.isArray(data) ? null : data.meta;
            console.log(`[ICAL] "${recordName}" received ${busyTimes.length} busy times`);
            if (meta) {
                console.log(`[ICAL] "${recordName}" server classification:`, meta.counts, `(window ${meta.window?.start} .. ${meta.window?.end})`);
                if (meta.standaloneIncluded?.length) {
                    console.log(`[ICAL] "${recordName}" single events included:`, meta.standaloneIncluded);
                }
                if (meta.standaloneOutOfWindow?.length) {
                    console.log(`[ICAL] "${recordName}" single events EXCLUDED by window:`, meta.standaloneOutOfWindow);
                }
                if (meta.dropped?.length) {
                    console.warn(`[ICAL] "${recordName}" events DROPPED (unparseable):`, meta.dropped);
                }
            }
            if (busyTimes.length > 0) {
                console.log(`[ICAL] "${recordName}" ALL busy times: ${JSON.stringify(busyTimes)}`);
            }
            state.calendar.busyTimes.set(icalUrl, busyTimes);
            return busyTimes;
        } catch (error) {
            console.error(`[ICAL] "${recordName}" fetch error:`, error.message);
            state.calendar.busyTimes.set(icalUrl, []);
            return [];
        } finally {
            pendingCalendarRequests.delete(icalUrl);
        }
    })();

    pendingCalendarRequests.set(icalUrl, promise);
    return promise;
}


// In: api.js
// REPLACE the fetchImagesByTags function (around line 520)

// Client-side request deduplication and persistent tag cache to prevent repeat calls
const pendingImageRequests = new Map();
const resolvedTagCache = new Map();

// Generate a cache key for image requests
function getImageRequestKey(tags) {
    if (Array.isArray(tags)) {
        return `multi:${tags.map(t => String(t).trim()).filter(Boolean).sort().join(',')}`;
    }
    return `single:${String(tags).trim()}`;
}

export async function fetchImagesByTags(tags, retries = 2) {
    // === IMAGE DEBUG: Log entry to fetchImagesByTags ===
    console.log('[IMAGE DEBUG] fetchImagesByTags CALLED with:', {
        tags: tags,
        tagsType: typeof tags,
        isArray: Array.isArray(tags),
        retriesRemaining: retries
    });

    if (!tags || (Array.isArray(tags) && tags.length === 0) || (typeof tags === 'string' && !tags.trim())) {
        log('API', 'fetchImagesByTags: No valid tags provided.');
        console.log('[IMAGE DEBUG] fetchImagesByTags: No valid tags - returning empty array');
        return [];
    }

    // Generate a unique key for this request
    const requestKey = getImageRequestKey(tags);

    // Check persistent session cache first
    if (resolvedTagCache.has(requestKey)) {
        return resolvedTagCache.get(requestKey);
    }

    // Check for pending request with same key (deduplication)
    if (pendingImageRequests.has(requestKey)) {
        log('API', `Deduplicating image request for ${requestKey}`);
        try {
            return await pendingImageRequests.get(requestKey);
        } catch (e) {
            // If pending request fails, continue to make new request
        }
    }

    // Create the request promise
    const requestPromise = (async () => {
        try {
            let payload;
            if (Array.isArray(tags)) {
                const validTags = tags.map(t => String(t).trim()).filter(Boolean);
                if (validTags.length === 0) return [];
                // Cloudinary Search API uses tags:"value" syntax
                payload = { expression: validTags.map(tag => `tags:"${tag}"`).join(' AND ') };
                log('API', `Fetching images by expression: ${payload.expression}`);
            } else {
                const tagName = String(tags).trim();
                if (!tagName) return [];

                // Use exact tag matching - treat the entire tag string as one tag
                // This ensures "segway kart" matches only media tagged with "segway kart",
                // not media tagged with just "segway" or just "kart"
                payload = { expression: `tags:"${tagName}"` };
                log('API', `Fetching images by exact tag: ${tagName}`);
                console.log('[IMAGE DEBUG] Exact tag search:', {
                    tagName: tagName,
                    expression: payload.expression
                });
            }

            const queryParam = payload.expression ? `?expression=${encodeURIComponent(payload.expression)}` : '';
            const response = await fetch(`/.netlify/functions/cloudinary${queryParam}`, {
                method: 'GET',
                headers: { 'Accept': 'application/json' }
            });

            if ((response.status === 429 || response.status === 420) && retries > 0) {
                log('API', `Cloudinary rate limit hit, retrying in 1000ms... (${retries} retries left)`);
                // Clean up deduplication before retry
                pendingImageRequests.delete(requestKey);
                await new Promise(res => setTimeout(res, 1000));
                return fetchImagesByTags(tags, retries - 1);
            }

            if (!response.ok) {
                console.warn(`Cloudinary proxy function error: ${response.status} ${response.statusText}`);
                try { console.warn('Cloudinary error body:', await response.text()); } catch (e) {}
                return [];
            }

            const data = await response.json();
            // === IMAGE DEBUG: Log Cloudinary response ===
            console.log('[IMAGE DEBUG] Cloudinary response data:', {
                hasResources: !!data.resources,
                resourceCount: data.resources ? data.resources.length : 0,
                fullResponse: JSON.stringify(data).substring(0, 500) + '...'
            });

            if (!data.resources || data.resources.length === 0) {
                 log('API', 'No Cloudinary resources found for the given tags/expression.');
                 console.log('[IMAGE DEBUG] No Cloudinary resources found - returning empty array');
                return [];
            }

            const imageUrls = data.resources.map(image => {
                 // --- THIS IS THE FIX ---
                 // We force the format to JPG (f_jpg) instead of auto (f_auto).
                 // This ensures HEIC and other formats are converted.
                 // We also keep the GIF-specific rule.
                 let transformations = 'c_fill,g_auto,w_600,h_520,f_jpg'; // Changed f_auto to f_jpg
                 if (image.format === 'gif') {
                     transformations = 'c_fit,w_600,h_520';
                 }
                 // --- END FIX ---

                 const urlParts = image.secure_url.split('/upload/');
                 if (urlParts.length === 2) {
                    return `${urlParts[0]}/upload/${transformations}/${urlParts[1]}`;
                 }
                 return image.secure_url;
            });

            log('API', `Found ${imageUrls.length} images from Cloudinary.`);
            if (imageUrls.length > 0) {
                resolvedTagCache.set(requestKey, imageUrls);
            }
            return imageUrls;

        } catch (error) {
            console.error('Failed to fetch from Cloudinary via proxy:', error);
            return [];
        }
    })();

    // Store the promise for deduplication
    pendingImageRequests.set(requestKey, requestPromise);

    try {
        return await requestPromise;
    } finally {
        // Clean up the pending request after completion
        pendingImageRequests.delete(requestKey);
    }
}


// In: api.js
// REPLACE the fetchCuratedImagesByRecord function (around line 580)

export async function fetchCuratedImagesByRecord(record) {
    const curatedLinks = record.fields[CONSTANTS.FIELD_NAMES.CURATED_IMAGES_LINK];

    if (!curatedLinks || !Array.isArray(curatedLinks) || curatedLinks.length === 0) {
        log('API', `Safety Exit: No curated image links found for item ${record.id}.`);
        return [];
    }

    // First check if curatedLinks already contains Airtable attachment objects or direct URL strings
    const directUrls = curatedLinks
        .map(item => {
            if (typeof item === 'string' && (item.startsWith('http://') || item.startsWith('https://'))) {
                return item;
            }
            if (item && typeof item === 'object') {
                return item.url || item.thumbnails?.large?.url || item.thumbnails?.full?.url || null;
            }
            return null;
        })
        .filter(Boolean);

    if (directUrls.length > 0) {
        log('API', `Directly extracted ${directUrls.length} curated image URLs for item ${record.id}`);
        return directUrls.map(url => {
            if (url.includes('res.cloudinary.com') && url.includes('/upload/')) {
                const parts = url.split('/upload/');
                if (parts.length === 2 && !parts[1].startsWith('f_auto/')) {
                    const transformations = 'c_fill,g_auto,w_600,h_520,f_jpg';
                    return `${parts[0]}/upload/${transformations}/${parts[1]}`;
                }
            }
            return url;
        });
    }

    // Fallback: If curatedLinks is an array of Airtable record IDs, query Image_Gallery
    const recordIds = curatedLinks.filter(id => typeof id === 'string' && id.startsWith('rec'));
    if (recordIds.length === 0) {
        return [];
    }

    log('API', `Fetching ${recordIds.length} curated images for item ${record.id}`);

    const formula = `OR(${recordIds.map(id => `RECORD_ID()='${id}'`).join(',')})`;
    const sortParams = `&sort%5B0%5D%5Bfield%5D=isBestOf&sort%5B0%5D%5Bdirection%5D=desc`;
    const encodedFormula = encodeURIComponent(formula);
    const url = `https://api.airtable.com/v0/${BASE_ID}/${IMAGE_GALLERY_TABLE_NAME}?filterByFormula=${encodedFormula}${sortParams}&fields[]=ImageURL`;

    try {
        const response = await fetch(url, { headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` } });
        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(`Airtable fetch error for curated images: ${errorData?.error?.message || response.statusText}`);
        }

        const data = await response.json();
        if (!data.records || data.records.length === 0) {
             log('API', 'No matching records found in Image_Gallery for curated links.');
             return [];
        }

        const imageUrls = data.records
            .map(r => r.fields.ImageURL)
            .filter(Boolean)
            .map(url => {
                if (url.includes('res.cloudinary.com') && url.includes('/upload/')) {
                    const parts = url.split('/upload/');
                    if (parts.length === 2 && !parts[1].startsWith('f_auto/')) {
                         // --- THIS IS THE FIX ---
                         // Changed f_auto to f_jpg to force conversion of HEIC/other files
                         const transformations = 'c_fill,g_auto,w_600,h_520,f_jpg';
                         // --- END FIX ---
                         return `${parts[0]}/upload/${transformations}/${parts[1]}`;
                     }
                }
                return url;
            });

         log('API', `Successfully fetched and processed ${imageUrls.length} curated image URLs.`);
        return imageUrls;

    } catch (error) {
        console.error(`Error fetching curated images for item ${record.id}:`, error.message);
        return [];
    }
}

// In: api.js
// Enhanced fetchImagesForRecord with multi-tier fallback for AI items

// Track image loading status for real-time UI updates
export const imageLoadingStatus = new Map();

/**
 * Updates the image loading status for a record and dispatches a custom event
 * This allows the UI to show real-time progress
 */
function updateImageStatus(recordId, status, message) {
    const statusData = { status, message, timestamp: Date.now() };
    imageLoadingStatus.set(recordId, statusData);

    // Dispatch custom event that UI can listen for
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('imageLoadingStatus', {
            detail: { recordId, ...statusData }
        }));
    }

    console.log(`[IMAGE STATUS] ${recordId}: ${status} - ${message}`);
}

/**
 * Attempts to fetch an image by scraping a website for og:image/meta images
 * @param {string} websiteUrl - The URL to scrape
 * @param {string} businessName - The business name for fallback searches
 * @param {string} imageKeywords - Keywords to search for images
 * @returns {Promise<{success: boolean, imageUrl: string|null, source: string|null}>}
 */
async function fetchWebsiteImage(websiteUrl, businessName, imageKeywords) {
    if (!websiteUrl) {
        return { success: false, imageUrl: null, source: null };
    }

    try {
        const response = await fetch('/.netlify/functions/fetch-website-image', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ websiteUrl, businessName, imageKeywords })
        });

        if (!response.ok) {
            console.log('[IMAGE DEBUG] fetch-website-image returned error:', response.status);
            return { success: false, imageUrl: null, source: null };
        }

        const result = await response.json();
        return result;
    } catch (error) {
        console.log('[IMAGE DEBUG] fetchWebsiteImage error:', error.message);
        return { success: false, imageUrl: null, source: null };
    }
}

/**
 * Generates a deterministic placeholder URL based on the item name
 * Uses Cloudinary's text overlay on a colored background
 */
function getDeterministicPlaceholder(record) {
    const name = record.fields?.Name || 'Unknown Item';
    const keywords = record.fields?.[CONSTANTS.FIELD_NAMES.MEDIA_TAGS] || '';

    // Generate a color based on the name (for visual variety)
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
        hash = ((hash << 5) - hash) + name.charCodeAt(i);
        hash = hash & hash;
    }

    // Muted color palette for professional look
    const colors = ['2C3E50', '34495E', '7F8C8D', '95A5A6', '1ABC9C', '16A085', '2980B9', '8E44AD'];
    const bgColor = colors[Math.abs(hash) % colors.length];

    // Shortened name for overlay (first 20 chars)
    const shortName = name.length > 20 ? name.substring(0, 20) + '...' : name;
    const encodedName = encodeURIComponent(shortName);

    // Cloudinary placeholder with item name overlay
    const placeholderPublicID = 'ww71meppejsewxsxr4x7';
    return `https://res.cloudinary.com/${CLOUDINARY_CLOUD_NAME}/image/upload/w_600,h_520,c_fill,b_rgb:${bgColor}/l_text:Arial_36_bold:${encodedName},co_rgb:FFFFFF,g_center/${placeholderPublicID}.jpg`;
}

/**
 * Generates an AI-approximated placeholder image with distinct visual styling
 * Uses Cloudinary transformations to create a sketch/pencil-style effect
 * indicating this is an AI approximation that may improve with "Dig Into"
 */
function getAIApproximatedPlaceholder(record) {
    const name = record.fields?.Name || 'Unknown Item';
    const mediaKeywords = record.fields?.[CONSTANTS.FIELD_NAMES.MEDIA_TAGS] || '';
    const category = record.fields?.Category || '';
    const confidence = record.fields?._aiConfidence ?? record._aiConfidence ?? null;

    // Generate a color based on the name (for visual variety)
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
        hash = ((hash << 5) - hash) + name.charCodeAt(i);
        hash = hash & hash;
    }

    // Purple/blue gradient palette for AI items (reflects AI theme)
    const aiColors = ['667eea', '764ba2', '6c5ce7', '74b9ff', '81ecec', 'a29bfe', 'fd79a8', 'fdcb6e'];
    const bgColor = aiColors[Math.abs(hash) % aiColors.length];

    // Shortened name for overlay (first 18 chars to leave room for AI badge)
    const shortName = name.length > 18 ? name.substring(0, 18) + '...' : name;
    const encodedName = encodeURIComponent(shortName);

    // Cloudinary placeholder with AI-specific styling
    // Uses cartoonify effect for a sketched/draft look that indicates AI approximation
    const placeholderPublicID = 'ww71meppejsewxsxr4x7';

    // Apply visual effect based on confidence level
    let effectTransform = 'e_cartoonify:30'; // Default sketchy effect
    if (confidence !== null) {
        if (confidence >= 0.75) {
            effectTransform = 'e_improve'; // Cleaner look for higher confidence
        } else if (confidence >= 0.5) {
            effectTransform = 'e_cartoonify:15,e_sharpen:50'; // Semi-polished
        } else {
            effectTransform = 'e_cartoonify:50,e_grayscale'; // Very sketchy for low confidence
        }
    }

    return `https://res.cloudinary.com/${CLOUDINARY_CLOUD_NAME}/image/upload/w_600,h_520,c_fill,${effectTransform},b_rgb:${bgColor}/l_text:Arial_32_bold:${encodedName},co_rgb:FFFFFF,g_center/${placeholderPublicID}.jpg`;
}

export async function fetchImagesForRecord(record, allRecords, imageCache) {
    // === IMAGE DEBUG: Log entry to fetchImagesForRecord ===
    const isAIRecord = record?.id?.startsWith('ai-child-') || record?.id?.startsWith('ai-search-') || record?.id?.startsWith('ai-presentation-') || record?.isAI === true;
    console.log('[IMAGE DEBUG] fetchImagesForRecord CALLED for:', {
        recordId: record?.id,
        recordName: record?.fields?.Name,
        mediaTags: record?.fields?.['Media Tags'],
        mediaTagsType: typeof record?.fields?.['Media Tags'],
        curatedImages: record?.fields?.['Curated Images'],
        aiWebsite: record?.fields?.['_aiWebsite'],
        isAIRecord: isAIRecord
    });

    if (!record || !record.id) return { imageUrls: [], status: 'error' };

    const cacheKey = record.id;
    if (imageCache.has(cacheKey)) {
        return { imageUrls: imageCache.get(cacheKey), status: 'cached' };
    }

    let imageUrls = [];
    let imageSource = null;

    // ============================================================
    // STEP 0: Check for custom user-uploaded images first (highest priority)
    // ============================================================
    const customImages = record.fields?._customImages;

    // DEBUG: Log the raw custom images data
    console.log('[AI IMAGE DEBUG API] === Checking custom images for record ===');
    console.log('[AI IMAGE DEBUG API] Record ID:', record.id);
    console.log('[AI IMAGE DEBUG API] record.fields._customImages exists:', !!customImages);
    console.log('[AI IMAGE DEBUG API] record.fields._customImages type:', typeof customImages);
    console.log('[AI IMAGE DEBUG API] record.fields._customImages is Array:', Array.isArray(customImages));
    console.log('[AI IMAGE DEBUG API] record.fields._customImages length:', customImages?.length || 0);
    console.log('[AI IMAGE DEBUG API] record.fields._customImages raw:', JSON.stringify(customImages));
    console.log('[AI IMAGE DEBUG API] record.fields._hasAIGeneratedImage:', record.fields?._hasAIGeneratedImage);

    if (customImages && Array.isArray(customImages) && customImages.length > 0) {
        // Check if any of the custom images are AI-generated
        const hasAIGeneratedImage = customImages.some(img => img.isAIGenerated === true);

        console.log('[AI IMAGE DEBUG API] Processing custom images:', {
            recordId: record.id,
            customImageCount: customImages.length,
            hasAIGeneratedImage: hasAIGeneratedImage,
            images: customImages.map(img => ({
                url: (img.url || img).substring(0, 80) + '...',
                isAIGenerated: img.isAIGenerated
            }))
        });

        imageUrls = customImages.map(img => img.url || img);
        // Use 'ai_generated' source if all images are AI-generated, otherwise 'custom_upload'
        imageSource = hasAIGeneratedImage && customImages.every(img => img.isAIGenerated)
            ? 'ai_generated'
            : (hasAIGeneratedImage ? 'mixed_ai_custom' : 'custom_upload');

        console.log('[AI IMAGE DEBUG API] Image source determined:', imageSource);
        console.log('[AI IMAGE DEBUG API] Image URLs:', imageUrls);

        imageCache.set(cacheKey, imageUrls);
        const returnValue = {
            imageUrls,
            status: imageSource, // Use the image source as status for consistency with other return paths
            source: imageSource,
            isAIGenerated: hasAIGeneratedImage,
            // Return the full custom images array for components that need AI metadata
            customImagesData: customImages
        };
        console.log('[AI IMAGE DEBUG API] Returning:', JSON.stringify(returnValue));
        return returnValue;
    } else {
        console.log('[AI IMAGE DEBUG API] No custom images found for record', record.id);
    }

    // ============================================================
    // STEP 1: For AI-sourced items, try website scraping first
    // ============================================================
    if (isAIRecord) {
        const websiteUrl = record.fields?.['_aiWebsite'];
        const businessName = record.fields?.Name;
        const imageKeywords = record.fields?.[CONSTANTS.FIELD_NAMES.MEDIA_TAGS];

        if (websiteUrl) {
            let websiteHostname = websiteUrl;
            try { websiteHostname = new URL(websiteUrl).hostname; } catch (_e) { /* invalid URL, use raw string */ }
            updateImageStatus(record.id, 'trying_website', `Checking ${websiteHostname}...`);

            console.log('[IMAGE DEBUG] AI Record - trying website scrape:', {
                recordId: record.id,
                websiteUrl,
                businessName
            });

            const websiteResult = await fetchWebsiteImage(websiteUrl, businessName, imageKeywords);

            if (websiteResult.success && websiteResult.imageUrl) {
                imageUrls = [websiteResult.imageUrl];
                imageSource = websiteResult.source || 'website';
                updateImageStatus(record.id, 'found_website', `Found image from ${websiteResult.source}`);

                console.log('[IMAGE DEBUG] AI Record - website scrape SUCCESS:', {
                    recordId: record.id,
                    imageUrl: websiteResult.imageUrl,
                    source: websiteResult.source
                });
            } else {
                console.log('[IMAGE DEBUG] AI Record - website scrape FAILED:', {
                    recordId: record.id,
                    attempts: websiteResult.attempts
                });
                updateImageStatus(record.id, 'website_failed', 'No website image found, trying other sources...');
            }
        } else {
            updateImageStatus(record.id, 'no_website', 'No website URL available, trying catalog...');
        }
    }

    // ============================================================
    // STEP 2: Try Curated Images (linked from Airtable)
    // ============================================================
    if (!imageUrls || imageUrls.length === 0) {
        if (isAIRecord) {
            updateImageStatus(record.id, 'trying_curated', 'Checking curated images...');
        }

        imageUrls = await fetchCuratedImagesByRecord(record);
        console.log('[IMAGE DEBUG] Step 2 - Curated Images result:', {
            recordId: record.id,
            curatedImagesCount: imageUrls?.length || 0,
            curatedImagesUrls: imageUrls
        });

        if (imageUrls && imageUrls.length > 0) {
            imageSource = 'curated';
            if (isAIRecord) {
                updateImageStatus(record.id, 'found_curated', 'Using curated image');
            }
        }
    }

    // ============================================================
    // STEP 3: Try Media Tags (Cloudinary search)
    // ============================================================
    if (!imageUrls || imageUrls.length === 0) {
        log('API', `No curated images found for ${record.id}, falling back to Media Tags.`);
        const mediaTagsValue = record.fields[CONSTANTS.FIELD_NAMES.MEDIA_TAGS];

        if (isAIRecord && mediaTagsValue) {
            updateImageStatus(record.id, 'trying_tags', `Searching for "${mediaTagsValue}"...`);
        }

        console.log('[IMAGE DEBUG] Step 3 - About to call fetchImagesByTags with Media Tags:', {
            recordId: record.id,
            mediaTagsValue: mediaTagsValue,
            mediaTagsType: typeof mediaTagsValue,
            FIELD_NAME_USED: CONSTANTS.FIELD_NAMES.MEDIA_TAGS
        });

        imageUrls = await fetchImagesByTags(mediaTagsValue);

        console.log('[IMAGE DEBUG] Step 3 - fetchImagesByTags result:', {
            recordId: record.id,
            resultCount: imageUrls?.length || 0,
            resultUrls: imageUrls
        });

        if (imageUrls && imageUrls.length > 0) {
            imageSource = 'media_tags';
            if (isAIRecord) {
                updateImageStatus(record.id, 'found_tags', `Found ${imageUrls.length} matching image(s)`);
            }
        }
    }

    // ============================================================
    // STEP 4: Use deterministic placeholder as final fallback
    // ============================================================
    if (!imageUrls || imageUrls.length === 0) {
        log('API', `No images found for ${record.id} after all checks, using placeholder.`);

        if (isAIRecord) {
            updateImageStatus(record.id, 'using_ai_placeholder', 'Using AI approximated image');
            // Use AI-specific placeholder with visual styling
            imageUrls = [getAIApproximatedPlaceholder(record)];
            imageSource = 'ai_approximation';
            console.log('[IMAGE DEBUG] Step 4 - Using AI approximated placeholder:', {
                recordId: record.id,
                placeholderUrl: imageUrls[0]
            });
        } else {
            updateImageStatus(record.id, 'using_placeholder', 'Using placeholder image');
            imageUrls = [getDeterministicPlaceholder(record)];
            imageSource = 'placeholder';
            console.log('[IMAGE DEBUG] Step 4 - Using deterministic placeholder:', {
                recordId: record.id,
                placeholderUrl: imageUrls[0]
            });
        }
    }

    console.log('[IMAGE DEBUG] fetchImagesForRecord COMPLETE:', {
        recordId: record.id,
        finalImageCount: imageUrls.length,
        imageSource: imageSource,
        finalImageUrls: imageUrls
    });

    imageCache.set(cacheKey, imageUrls);

    // Final status update
    if (isAIRecord) {
        updateImageStatus(record.id, 'complete', `Image loaded from ${imageSource}`);
    }

    return { imageUrls, status: imageSource };
}

// Read the full conversation so older tasks keep replies beyond the first page.
async function readChatMessagePages(url, response) {
    const records = [];
    const offsets = new Set();
    while (true) {
        if (!response.ok) throw new Error('Unable to load conversations');
        const data = await response.json();
        if (!Array.isArray(data.records)) throw new Error('Invalid conversation response');
        records.push(...data.records);
        if (!data.offset) break;
        if (offsets.has(data.offset)) throw new Error('Invalid conversation pagination');
        offsets.add(data.offset);
        const next = new URL(url);
        next.searchParams.set('offset', data.offset);
        response = await fetch(next.toString(), {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });
    }
    return { records: [...new Map(records.map(record => [record.id, record])).values()] };
}

export async function fetchChatMessages(sessionId, { throwOnError = false } = {}) {
    if (!sessionId || !sessionId.startsWith('rec')) {
         log('API', 'fetchChatMessages: Invalid or missing sessionId.');
         return [];
    }

    // First, try filtering server-side with SessionID_Rollup (if it exists in Airtable)
    const formula = `FIND('${sessionId}', {SessionID_Rollup})`;
    const encodedFormula = encodeURIComponent(formula);
    // Sort by timestamp ascending (oldest first)
    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}?filterByFormula=${encodedFormula}&sort%5B0%5D%5Bfield%5D=Timestamp&sort%5B0%5D%5Bdirection%5D=asc`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        // If the filter failed (likely because SessionID_Rollup field doesn't exist),
        // fall back to fetching all messages and filtering client-side
        if (!response.ok) {
            console.log('[CHAT DEBUG] Server-side filter failed, falling back to client-side filtering...');
            return await fetchChatMessagesWithClientSideFilter(sessionId, { throwOnError });
        }

        const data = await readChatMessagePages(url, response);
        log('API', `Fetched ${data.records.length} chat messages for session ${sessionId}.`);
        // A full fetch of the plan's messages is the authoritative answer to "which
        // conversations exist", so deleted threads stop counting against the background.
        syncChatThreadsFromMessages(sessionId, data.records);
        globalThis.dispatchEvent?.(new CustomEvent('plan-messages-loaded', { detail: { sessionId, records: data.records } })); // open chat/task counts
        return data.records;
    } catch (error) {
        log('API', `Error fetching chat messages: ${error.message}`);
        console.log('[CHAT DEBUG] Falling back to client-side filtering after error...');
        return await fetchChatMessagesWithClientSideFilter(sessionId, { throwOnError });
    }
}

// Tell everyone who has the plan open about a saved change (components/collab/liveUpdates.js).
function announceLive(change) {
    globalThis.dispatchEvent?.(new CustomEvent('plan-live-change', { detail: change }));
}

/**
 * Fallback function to fetch all messages and filter client-side by SessionID
 * Used when the server-side filter doesn't work (e.g., SessionID_Rollup field doesn't exist)
 * @param {string} sessionId - The session ID to filter by
 * @returns {Promise<Array>} - Array of message records for this session
 */
async function fetchChatMessagesWithClientSideFilter(sessionId, { throwOnError = false } = {}) {
    const startedAt = Date.now();
    console.log('[CHAT DEBUG] ========== CLIENT-SIDE FILTER ==========');
    console.log('[CHAT DEBUG] Fetching all messages and filtering client-side for session:', sessionId);

    // Fetch all messages without a filter, sorted by timestamp
    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}?sort%5B0%5D%5Bfield%5D=Timestamp&sort%5B0%5D%5Bdirection%5D=asc`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('[CHAT DEBUG] Client-side filter fetch failed:', errorText);
            throw new Error('Unable to load conversations');
        }

        const data = await readChatMessagePages(url, response);
        console.log('[CHAT DEBUG] Total messages in table:', data.records.length);

        // Filter client-side by checking if SessionID array contains our sessionId
        const filteredMessages = data.records.filter(record => {
            const sessionIds = record.fields.SessionID || [];
            return sessionIds.includes(sessionId);
        });

        console.log('[CHAT DEBUG] Messages matching session after client-side filter:', filteredMessages.length);
        log('API', `Fetched ${filteredMessages.length} chat messages for session ${sessionId} (client-side filter).`);

        syncChatThreadsFromMessages(sessionId, filteredMessages);
        globalThis.dispatchEvent?.(new CustomEvent('plan-messages-loaded', { detail: { sessionId, records: filteredMessages, startedAt } })); // open chat/task counts
        return filteredMessages;
    } catch (error) {
        console.error('[CHAT DEBUG] Client-side filter error:', error.message);
        if (throwOnError) throw new Error('Unable to load task discussion. Please retry.');
        return [];
    }
}


/**
 * Event types for plan history tracking
 */
export const PLAN_EVENT_TYPES = {
    PLAN_CREATED: 'plan_created',
    AI_INTERPRETATION: 'ai_interpretation',
    PLAN_UPDATED: 'plan_updated',
    TASK_ADDED: 'task_added',
    ITEM_ADDED: 'item_added',
    COLLABORATOR_JOINED: 'collaborator_joined'
};

/**
 * Posts a plan event to the Messages table for history tracking.
 * Events are stored as system messages with EventType field to distinguish from chat messages.
 * @param {string} sessionId - The session/plan ID
 * @param {string} eventType - The type of event (from PLAN_EVENT_TYPES)
 * @param {object} eventData - Additional data about the event
 * @returns {Promise<object|null>} The created record or null on failure
 */
export async function postPlanEvent(sessionId, eventType, eventData = {}) {
    if (!sessionId || !sessionId.startsWith('rec')) {
        log('API', `postPlanEvent: Invalid sessionId provided: "${sessionId}"`);
        return null;
    }

    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}`;

    // Format the event content as JSON string for storage
    const eventContent = JSON.stringify({
        type: eventType,
        data: eventData,
        timestamp: new Date().toISOString()
    });

    const payload = {
        records: [{
            fields: {
                SessionID: [sessionId],
                SenderID: 'system',
                SenderName: 'System',
                Content: eventContent
                // Note: EventType is stored in Content JSON, not as a separate field
            }
        }]
    };

    try {
        log('API', `Posting plan event: ${eventType} to session ${sessionId}`);
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            const errorData = await response.json();
            // Don't throw - event logging is non-critical
            log('API', `Failed to post plan event: ${errorData?.error?.message || response.statusText}`);
            return null;
        }

        const result = await response.json();
        log('API', `Plan event saved: ${eventType} with record ID: ${result.records[0].id}`);
        return result.records[0];
    } catch (error) {
        log('API', `Error posting plan event: ${error.message}`);
        return null;
    }
}

export async function postChatMessage(sessionId, senderId, senderName, content, itemId = null, { notify = true } = {}) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('send messages')) return null; // view-only for signed-out visitors
    if (!sessionId || !sessionId.startsWith('rec')) {
        log('API', `postChatMessage: Invalid sessionId provided: "${sessionId}". Cannot save message.`);
        return null;
    }
     if (!content || !content.trim()) {
         log('API', 'postChatMessage: Attempted to send empty message.');
         return null;
     }

    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}`;
    const fields = {
        SessionID: [sessionId],
        SenderID: senderId,
        SenderName: senderName,
        Content: content.trim(),
    };

    // Add Item Link if itemId is provided (for component affiliation)
    if (itemId && itemId.startsWith('rec')) {
        fields['Item Link'] = [itemId];
        log('API', `[DEBUG] postChatMessage: Setting Item Link to [${itemId}] for component affiliation`);
    } else if (itemId) {
        // Custom item IDs (ai-child-*, manual-add-*, manual-presentation-*, solution-*)
        // can't be stored in the Airtable Item Link field (requires rec* IDs).
        // Embed the item reference as a [PLAN_COMMENT:item:ID] prefix in the content,
        // consistent with how postComponentComment handles non-rec item IDs.
        fields.Content = `[PLAN_COMMENT:item:${itemId}] ${fields.Content}`;
        log('API', `[DEBUG] postChatMessage: Non-rec itemId "${itemId}" - embedding as [PLAN_COMMENT:item:] prefix in content`);
    }

    const payload = {
        records: [{
            fields: fields
        }]
    };

    try {
         log('API', `Posting chat message to session ${sessionId} from ${senderName}`);
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });
        if (!response.ok) throw await planWriteError(response);

        const result = await response.json();
        const newMessageRecordId = result.records[0].id;
         log('API', `Chat message saved with record ID: ${newMessageRecordId}`);
        announceLive({ type: 'message', sessionId, record: { ...result.records[0], fields: { ...fields, ...result.records[0].fields } } });

        if (newMessageRecordId && notify) {
            const notificationPromises = [
                fetch('/api/send-notification', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                     body: JSON.stringify({ recordId: newMessageRecordId })
                }).catch(err => console.error("SMS notification trigger failed:", err)),

                fetch('/api/send-email-notification', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                     body: JSON.stringify({ recordId: newMessageRecordId })
                }).catch(err => console.error("Email notification trigger failed:", err)),

                fetch('/api/send-chat-to-admin', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                     body: JSON.stringify({ recordId: newMessageRecordId })
                }).catch(err => console.error("Admin chat notification trigger failed:", err))
            ];
            await Promise.allSettled(notificationPromises);
            log('API', `Triggered all notifications for message ${newMessageRecordId}.`);
        }

        // A message in a conversation that did not exist before adds an open component to the
        // plan; one in an existing thread changes nothing.
        registerChatThread(sessionId, fields);
        notePlanParticipation(sessionId, senderId);

        // Return the new message record ID so caller can update UI
        globalThis.dispatchEvent?.(new CustomEvent('plan-chat-activity')); // refresh open chat/task counts
        return newMessageRecordId;
    } catch (error) {
        console.error("CRITICAL: Failed to save chat message to database.", error);
         if (typeof ui !== 'undefined' && ui.showToast) {
             ui.showToast(`Error: Could not send message. ${error.message}`);
         } else {
             alert(`Could not save message: ${error.message}`);
         }
        return null;
    }
}


export async function banUser(userId) {
    log('API', `[MODERATION] Simulating API call to ban user: ${userId}`);
    state.session.bannedUsers.add(userId);
}

// --- ENHANCED CHAT FEATURES ---

/**
 * Updates a chat message content (for editing)
 * @param {string} messageId - The Airtable record ID of the message
 * @param {string} newContent - The new message content
 * @param {string} senderId - The ID of the user trying to edit (for verification)
 * @returns {Promise<object|null>} The updated record or null on failure
 */
export async function updateChatMessage(messageId, newContent, senderId) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('edit messages')) return null; // view-only for signed-out visitors
    console.log('[updateChatMessage DEBUG] ========== updateChatMessage CALLED ==========');
    console.log('[updateChatMessage DEBUG] messageId:', messageId);
    console.log('[updateChatMessage DEBUG] newContent:', newContent?.substring(0, 50));
    console.log('[updateChatMessage DEBUG] senderId:', senderId);

    if (!messageId || !messageId.startsWith('rec')) {
        log('API', `updateChatMessage: Invalid messageId provided: "${messageId}"`);
        console.log('[updateChatMessage DEBUG] ❌ Invalid messageId - aborting');
        return null;
    }
    if (!newContent || !newContent.trim()) {
        log('API', 'updateChatMessage: Attempted to save empty message.');
        console.log('[updateChatMessage DEBUG] ❌ Empty content - aborting');
        return null;
    }

    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}/${messageId}`;
    console.log('[updateChatMessage DEBUG] PATCH URL:', url);

    // Preserve task affiliation when a chat view edits the visible message text.
    // Task discussions are discovered from this persisted prefix after reload.
    try {
        const originalResponse = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });
        if (!originalResponse.ok) return null;
        const original = await originalResponse.json();
        const prefix = (original.fields?.Content || '').match(/^(?:\[PLAN_COMMENT:item:[^\]]+\]\s*)?\[(?:CHAT_TASK|TASK):[^\]]+\]\s*/)?.[0];
        if (prefix) {
            newContent = prefix + newContent.replace(/^(?:\[PLAN_COMMENT:item:[^\]]+\]\s*)?\[(?:CHAT_TASK|TASK):[^\]]+\]\s*/, '');
        }
    } catch { return null; }

    // Only update the Content field - IsEdited may not exist in all Airtable schemas
    // The field will still show as edited by comparing Content with original
    const payload = {
        fields: {
            Content: newContent.trim()
        }
    };
    console.log('[updateChatMessage DEBUG] Payload:', JSON.stringify(payload));

    try {
        log('API', `Updating message ${messageId}`);
        console.log('[updateChatMessage DEBUG] Sending PATCH request...');
        const response = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });
        console.log('[updateChatMessage DEBUG] Response status:', response.status);

        if (!response.ok) {
            const errorData = await response.json();
            console.log('[updateChatMessage DEBUG] ❌ Error response:', JSON.stringify(errorData));
            log('API', `Failed to update message: ${errorData?.error?.message || response.statusText}`);
            return null;
        }

        const result = await response.json();
        console.log('[updateChatMessage DEBUG] ✅ Update successful:', result.id);
        log('API', `Message ${messageId} updated successfully`);
        announceLive({ type: 'message-fields', id: messageId, fields: { Content: result.fields?.Content ?? payload.fields.Content } });
        return result;
    } catch (error) {
        console.log('[updateChatMessage DEBUG] ❌ Exception:', error.message);
        log('API', `Error updating message: ${error.message}`);
        return null;
    }
}

/**
 * Updates a chat message's Item Link field (for bidirectional task-comment linking)
 * @param {string} messageId - The Airtable record ID of the message
 * @param {string|null} itemId - The record ID to link, or null to clear
 * @returns {Promise<object|null>} The updated record or null on failure
 */
export async function updateChatMessageItemLink(messageId, itemId) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('pin messages')) return null; // view-only for signed-out visitors
    if (!messageId || !messageId.startsWith('rec')) {
        log('API', `updateChatMessageItemLink: Invalid messageId: "${messageId}"`);
        return null;
    }

    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}/${messageId}`;
    const fields = {};
    if (itemId && itemId.startsWith('rec')) {
        fields['Item Link'] = [itemId];
    } else {
        fields['Item Link'] = null;
    }

    try {
        log('API', `Updating Item Link for message ${messageId} to ${itemId}`);
        const response = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields })
        });

        if (!response.ok) {
            const errorData = await response.json();
            log('API', `Failed to update message Item Link: ${errorData?.error?.message || response.statusText}`);
            return null;
        }

        const result = await response.json();
        log('API', `Message ${messageId} Item Link updated successfully`);
        announceLive({ type: 'message-fields', id: messageId, fields: { 'Item Link': fields['Item Link'] } });
        globalThis.dispatchEvent?.(new CustomEvent('plan-chat-activity')); // refresh open chat/task counts
        return result;
    } catch (error) {
        log('API', `Error updating message Item Link: ${error.message}`);
        return null;
    }
}

/**
 * Deletes a chat message (soft delete by marking as deleted)
 * @param {string} messageId - The Airtable record ID of the message
 * @param {string} senderId - The ID of the user trying to delete (for verification)
 * @returns {Promise<boolean>} True if successful, false otherwise
 */
export async function deleteChatMessage(messageId, senderId) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('delete messages')) return false; // view-only for signed-out visitors
    console.log('[deleteChatMessage DEBUG] ========== deleteChatMessage CALLED ==========');
    console.log('[deleteChatMessage DEBUG] messageId:', messageId);
    console.log('[deleteChatMessage DEBUG] senderId:', senderId);

    if (!messageId || !messageId.startsWith('rec')) {
        log('API', `deleteChatMessage: Invalid messageId provided: "${messageId}"`);
        console.log('[deleteChatMessage DEBUG] ❌ Invalid messageId - aborting');
        return false;
    }

    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}/${messageId}`;
    console.log('[deleteChatMessage DEBUG] DELETE URL:', url);

    // Try soft delete first - mark message as deleted
    // Note: We only use IsDeleted since DeletedAt may not exist in the schema
    const payload = {
        fields: {
            IsDeleted: true
        }
    };
    console.log('[deleteChatMessage DEBUG] Payload:', JSON.stringify(payload));

    try {
        log('API', `Soft-deleting message ${messageId}`);
        console.log('[deleteChatMessage DEBUG] Sending PATCH request...');
        const response = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });
        console.log('[deleteChatMessage DEBUG] Response status:', response.status);

        if (!response.ok) {
            const errorData = await response.json();
            console.log('[deleteChatMessage DEBUG] ❌ Error response:', JSON.stringify(errorData));

            // If IsDeleted field doesn't exist, try hard delete
            if (errorData?.error?.type === 'INVALID_REQUEST_UNKNOWN_FIELD_NAME') {
                console.log('[deleteChatMessage DEBUG] IsDeleted field not found, attempting hard DELETE...');
                const deleteResponse = await fetch(url, {
                    method: 'DELETE',
                    headers: {
                        'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`
                    }
                });
                console.log('[deleteChatMessage DEBUG] Hard delete response status:', deleteResponse.status);

                if (deleteResponse.ok) {
                    console.log('[deleteChatMessage DEBUG] ✅ Hard delete successful');
                    log('API', `Message ${messageId} hard-deleted successfully`);
                    announceLive({ type: 'message-fields', id: messageId, fields: { IsDeleted: true } });
                    globalThis.dispatchEvent?.(new CustomEvent('plan-chat-activity')); // refresh open chat/task counts
                    return true;
                } else {
                    const deleteError = await deleteResponse.json();
                    console.log('[deleteChatMessage DEBUG] ❌ Hard delete failed:', JSON.stringify(deleteError));
                    return false;
                }
            }

            log('API', `Failed to delete message: ${errorData?.error?.message || response.statusText}`);
            return false;
        }

        console.log('[deleteChatMessage DEBUG] ✅ Soft delete successful');
        log('API', `Message ${messageId} deleted successfully`);
        announceLive({ type: 'message-fields', id: messageId, fields: { IsDeleted: true } });
        globalThis.dispatchEvent?.(new CustomEvent('plan-chat-activity')); // refresh open chat/task counts
        return true;
    } catch (error) {
        console.log('[deleteChatMessage DEBUG] ❌ Exception:', error.message);
        log('API', `Error deleting message: ${error.message}`);
        return false;
    }
}

/**
 * Bulk delete (soft-delete) all chat messages for a session.
 * Marks each batch of messages as IsDeleted=true via Airtable batch PATCH.
 * @param {string} sessionId - The session whose messages to clear
 * @returns {Promise<{success: number, failed: number}>} Counts of successful and failed deletions
 */
export async function clearChatMessages(sessionId) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('clear the conversation')) return { success: 0, failed: 0 }; // view-only for signed-out visitors
    if (!sessionId) {
        log('API', 'clearChatMessages: No sessionId provided');
        return { success: 0, failed: 0 };
    }

    log('API', `Clearing chat messages for session ${sessionId}`);

    // First fetch all messages for this session
    const messages = await fetchChatMessages(sessionId);
    if (!messages || messages.length === 0) {
        log('API', 'No messages to clear');
        return { success: 0, failed: 0 };
    }

    // Filter to only non-deleted messages with valid IDs
    const messageIds = messages
        .filter(m => m.id && m.id.startsWith('rec') && !m.fields?.IsDeleted)
        .map(m => m.id);

    if (messageIds.length === 0) {
        return { success: 0, failed: 0 };
    }

    let success = 0;
    let failed = 0;
    const batchSize = 10;

    for (let i = 0; i < messageIds.length; i += batchSize) {
        const batch = messageIds.slice(i, i + batchSize);
        const records = batch.map(id => ({
            id,
            fields: { IsDeleted: true }
        }));

        const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}`;

        try {
            const response = await fetch(url, {
                method: 'PATCH',
                headers: {
                    'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ records })
            });

            if (response.ok) {
                success += batch.length;
            } else {
                // If soft delete fails (no IsDeleted field), try hard delete
                const errorData = await response.json().catch(() => ({}));
                if (errorData?.error?.type === 'INVALID_REQUEST_UNKNOWN_FIELD_NAME') {
                    // Hard delete each message in this batch
                    for (const id of batch) {
                        try {
                            const delResp = await fetch(`${url}/${id}`, {
                                method: 'DELETE',
                                headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
                            });
                            if (delResp.ok) success++;
                            else failed++;
                        } catch { failed++; }
                    }
                } else {
                    failed += batch.length;
                }
            }
        } catch (error) {
            console.error('Error clearing chat messages batch:', error);
            failed += batch.length;
        }
    }

    log('API', `Chat clear complete: ${success} succeeded, ${failed} failed`);
    announceLive({ type: 'refresh', sessionId });
    globalThis.dispatchEvent?.(new CustomEvent('plan-chat-activity')); // refresh open chat/task counts
    return { success, failed };
}

/**
 * Bulk delete completed tasks for a project.
 * @param {string} projectId - The project/session ID
 * @returns {Promise<{success: number, failed: number}>} Counts of successful and failed deletions
 */
export async function archiveCompletedTasks(projectId) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('archive tasks')) return { success: 0, failed: 0 }; // view-only for signed-out visitors
    if (!projectId) {
        log('API', 'archiveCompletedTasks: No projectId provided');
        return { success: 0, failed: 0 };
    }

    // Get tasks for this project
    const tasks = await fetchTasks(projectId);
    const completedTasks = tasks.filter(t => t.fields?.Status === TASK_STATUS.COMPLETED);

    if (completedTasks.length === 0) {
        return { success: 0, failed: 0 };
    }

    let success = 0;
    let failed = 0;

    // Delete completed tasks in batches of 10 (Airtable limit)
    const batchSize = 10;
    for (let i = 0; i < completedTasks.length; i += batchSize) {
        const batch = completedTasks.slice(i, i + batchSize);
        const ids = batch.map(t => t.id);

        // Airtable batch delete: DELETE with records[] query param
        const params = ids.map(id => `records[]=${id}`).join('&');
        const url = `https://api.airtable.com/v0/${BASE_ID}/${TASKS_TABLE_NAME}?${params}`;

        try {
            const response = await fetch(url, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
            });

            if (response.ok) {
                success += batch.length;
            } else {
                console.error('Error archiving completed tasks batch:', await response.text());
                failed += batch.length;
            }
        } catch (error) {
            console.error('Error archiving completed tasks batch:', error);
            failed += batch.length;
        }
    }

    log('API', `Archive completed tasks: ${success} succeeded, ${failed} failed`);
    if (success) announceLive({ type: 'refresh', sessionId: projectId });
    return { success, failed };
}

/**
 * Adds or removes a reaction to a message
 * @param {string} messageId - The Airtable record ID of the message
 * @param {string} userId - The user adding/removing the reaction
 * @param {string} emoji - The emoji reaction
 * @param {boolean} add - True to add, false to remove
 * @returns {Promise<object|null>} The updated reactions or null on failure
 */
export async function toggleMessageReaction(messageId, userId, emoji, add = true) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('react to messages')) return null; // view-only for signed-out visitors
    if (!messageId || !messageId.startsWith('rec')) {
        log('API', `toggleMessageReaction: Invalid messageId provided: "${messageId}"`);
        return null;
    }

    // First, fetch the current reactions
    const getUrl = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}/${messageId}`;

    try {
        const getResponse = await fetch(getUrl, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!getResponse.ok) {
            log('API', `Failed to fetch message for reactions`);
            return null;
        }

        const record = await getResponse.json();
        let reactions = {};

        // Parse existing reactions (stored as JSON string)
        if (record.fields.Reactions) {
            try {
                reactions = JSON.parse(record.fields.Reactions);
            } catch (e) {
                reactions = {};
            }
        }

        // Initialize emoji array if needed
        if (!reactions[emoji]) {
            reactions[emoji] = [];
        }

        // Add or remove user from the reaction
        const userIndex = reactions[emoji].indexOf(userId);
        if (add && userIndex === -1) {
            reactions[emoji].push(userId);
        } else if (!add && userIndex !== -1) {
            reactions[emoji].splice(userIndex, 1);
        }

        // Remove emoji key if no users
        if (reactions[emoji].length === 0) {
            delete reactions[emoji];
        }

        // Update the message with new reactions
        const updateUrl = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}/${messageId}`;
        const payload = {
            fields: {
                Reactions: JSON.stringify(reactions)
            }
        };

        const updateResponse = await fetch(updateUrl, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });

        if (!updateResponse.ok) {
            log('API', `Failed to update reactions`);
            return null;
        }

        log('API', `Reaction ${emoji} ${add ? 'added to' : 'removed from'} message ${messageId}`);
        announceLive({ type: 'reactions', id: messageId, reactions });
        return reactions;
    } catch (error) {
        log('API', `Error toggling reaction: ${error.message}`);
        return null;
    }
}

/**
 * Posts a reply to an existing message (threaded reply)
 * @param {string} parentMessageId - The ID of the message being replied to
 * @param {string} sessionId - The session ID (for session chat)
 * @param {string} itemId - The item ID (for item chat)
 * @param {string} senderId - The sender's user ID
 * @param {string} senderName - The sender's display name
 * @param {string} content - The reply content
 * @returns {Promise<object|null>} The created record or null on failure
 */
export async function postReplyMessage(parentMessageId, sessionId, itemId, senderId, senderName, content) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('reply')) return null; // view-only for signed-out visitors
    if (!parentMessageId || !parentMessageId.startsWith('rec')) {
        log('API', `postReplyMessage: Invalid parentMessageId: "${parentMessageId}"`);
        return null;
    }
    if (!content || !content.trim()) {
        log('API', 'postReplyMessage: Attempted to send empty reply.');
        return null;
    }

    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}`;

    const fields = {
        SenderID: senderId,
        SenderName: senderName,
        Content: content.trim(),
        ParentMessageID: parentMessageId
    };

    // Link to session or item
    if (sessionId && sessionId.startsWith('rec')) {
        fields.SessionID = [sessionId];
    }
    if (itemId && itemId.startsWith('rec')) {
        fields['Item Link'] = [itemId];
    }

    const payload = { records: [{ fields }] };

    try {
        log('API', `Posting reply to message ${parentMessageId}`);
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            const errorData = await response.json();
            log('API', `Failed to post reply: ${errorData?.error?.message || response.statusText}`);
            return null;
        }

        const result = await response.json();
        log('API', `Reply posted successfully with ID: ${result.records[0].id}`);
        announceLive({ type: 'message', sessionId, record: { ...result.records[0], fields: { ...fields, ...result.records[0].fields } } });
        notePlanParticipation(sessionId, senderId);
        globalThis.dispatchEvent?.(new CustomEvent('plan-chat-activity')); // refresh open chat/task counts
        return result.records[0];
    } catch (error) {
        log('API', `Error posting reply: ${error.message}`);
        return null;
    }
}

/**
 * Fetches replies to a specific message
 * @param {string} parentMessageId - The ID of the parent message
 * @returns {Promise<Array>} Array of reply records
 */
export async function fetchMessageReplies(parentMessageId) {
    if (!parentMessageId || !parentMessageId.startsWith('rec')) {
        log('API', `fetchMessageReplies: Invalid parentMessageId: "${parentMessageId}"`);
        return [];
    }

    const formula = `{ParentMessageID} = '${parentMessageId}'`;
    const encodedFormula = encodeURIComponent(formula);
    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}?filterByFormula=${encodedFormula}&sort%5B0%5D%5Bfield%5D=Timestamp&sort%5B0%5D%5Bdirection%5D=asc`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            log('API', `Failed to fetch replies for message ${parentMessageId}`);
            return [];
        }

        const data = await response.json();
        log('API', `Fetched ${data.records.length} replies for message ${parentMessageId}`);
        return data.records;
    } catch (error) {
        log('API', `Error fetching replies: ${error.message}`);
        return [];
    }
}

// --- END ENHANCED CHAT FEATURES ---


// --- COMPONENT COMMENTS FEATURE ---
// Comments linked to specific plan components (items, header, etc.) within a session

/**
 * Comment types for different plan components
 */
export const COMPONENT_TYPES = {
    ITEM: 'item',           // Comment on a plan item
    HEADER: 'header',       // Comment on the plan header/details
    REACTIONS: 'reactions', // Comment on the reactions summary
    GENERAL: 'general'      // General plan comment
};

/**
 * Posts a comment to a specific plan component.
 * Item comments are identified by having BOTH SessionID AND Item Link fields populated.
 * Header/general comments use a [PLAN_COMMENT:type] prefix in the Content field.
 * @param {string} sessionId - The session/plan ID
 * @param {string} componentType - The type of component (from COMPONENT_TYPES)
 * @param {string} componentId - The ID of the component (e.g., item recordId)
 * @param {string} senderId - The user ID posting the comment
 * @param {string} senderName - Display name of the sender
 * @param {string} content - The comment content
 * @param {string} [parentCommentId] - Optional parent comment ID for replies
 * @param {Array} [attachments] - Optional array of attachment objects [{url: "...", type: "image"}]
 * @returns {Promise<object|null>} The created record or null on failure
 */
export async function postComponentComment(sessionId, componentType, componentId, senderId, senderName, content, parentCommentId = null, attachments = []) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('comment')) return null; // view-only for signed-out visitors
    console.log('[ComponentComment DEBUG] ========== postComponentComment CALLED ==========');
    console.log('[ComponentComment DEBUG] Params:', { sessionId, componentType, componentId, senderId, senderName, contentLength: content?.length, parentCommentId, attachmentsCount: attachments?.length || 0 });

    if (!sessionId || !sessionId.startsWith('rec')) {
        console.log('[ComponentComment DEBUG] ❌ Invalid sessionId:', sessionId);
        log('API', `postComponentComment: Invalid sessionId: "${sessionId}"`);
        return null;
    }
    // Allow empty content if there are attachments
    const hasContent = content && content.trim();
    const hasAttachments = attachments && attachments.length > 0;
    if (!hasContent && !hasAttachments) {
        console.log('[ComponentComment DEBUG] ❌ Empty content and no attachments');
        log('API', 'postComponentComment: Empty content and no attachments provided.');
        return null;
    }

    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}`;

    // Build fields based on component type
    // Item comments: use SessionID + Item Link (both populated identifies as component comment)
    // Header/general comments: use SessionID + content prefix [PLAN_COMMENT:type]
    const fields = {
        SessionID: [sessionId],
        SenderID: senderId,
        SenderName: senderName
    };

    // Add parent comment ID if this is a reply
    if (parentCommentId && parentCommentId.startsWith('rec')) {
        fields.ParentMessageID = parentCommentId;
        console.log('[ComponentComment DEBUG] Adding ParentMessageID for reply:', parentCommentId);
    }

    // Build the content, embedding attachments within the Content field using a delimiter
    // This is necessary because the Messages table doesn't have a separate Attachments field
    let contentValue = hasContent ? content.trim() : '';

    // Embed attachments in content using [ATTACHMENTS:] delimiter if provided
    if (hasAttachments) {
        contentValue += `[ATTACHMENTS:${JSON.stringify(attachments)}]`;
        console.log('[ComponentComment DEBUG] Embedding attachments in content:', attachments.length);
    }

    if (componentType === COMPONENT_TYPES.ITEM && componentId && componentId.startsWith('rec')) {
        // Item comment: link to both session AND item via Item Link field
        // Having both SessionID and Item Link distinguishes from regular item chat (which has no SessionID)
        fields['Item Link'] = [componentId];
        fields.Content = contentValue;
        console.log('[ComponentComment DEBUG] Creating item comment with SessionID + Item Link');
    } else if (componentType === COMPONENT_TYPES.ITEM && componentId) {
        // Manual item comment (componentId doesn't start with 'rec', e.g., 'manual-presentation-xxx')
        // Use content prefix with the specific componentId to ensure unique identification
        fields.Content = `[PLAN_COMMENT:item:${componentId}] ${contentValue}`;
        console.log('[ComponentComment DEBUG] Creating manual item comment with content prefix + componentId:', componentId);
    } else {
        // Header/general comment: prefix content to identify as plan comment
        fields.Content = `[PLAN_COMMENT:${componentType}] ${contentValue}`;
        console.log('[ComponentComment DEBUG] Creating header/general comment with content prefix');
    }

    const payload = { records: [{ fields }] };
    console.log('[ComponentComment DEBUG] Payload fields:', JSON.stringify(fields, null, 2));
    console.log('[ComponentComment DEBUG] POST URL:', url);

    try {
        console.log('[ComponentComment DEBUG] Sending POST request...');
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });

        console.log('[ComponentComment DEBUG] Response status:', response.status, response.statusText);

        if (!response.ok) {
            const errorData = await response.json();
            console.log('[ComponentComment DEBUG] ❌ Error response:', JSON.stringify(errorData, null, 2));
            log('API', `Failed to post component comment: ${errorData?.error?.message || response.statusText}`);
            return null;
        }

        const result = await response.json();
        const newRecord = result.records[0];
        console.log('[ComponentComment DEBUG] ✅ Comment saved with ID:', newRecord.id);
        log('API', `Component comment saved with ID: ${newRecord.id}`);

        announceLive({ type: 'message', sessionId, record: { ...newRecord, fields: { ...fields, ...newRecord.fields } } });
        // A comment on an item or on the plan header opens a conversation just like a chat
        // message does, so it becomes an open component of the plan.
        registerChatThread(sessionId, fields);
        notePlanParticipation(sessionId, senderId);

        // Trigger notifications for component comments
        if (newRecord.id) {
            const notificationPromises = [
                fetch('/api/send-notification', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ recordId: newRecord.id })
                }).catch(err => console.error("SMS notification trigger failed:", err)),

                fetch('/api/send-email-notification', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ recordId: newRecord.id })
                }).catch(err => console.error("Email notification trigger failed:", err))
            ];
            await Promise.allSettled(notificationPromises);
        }

        globalThis.dispatchEvent?.(new CustomEvent('plan-chat-activity')); // refresh open chat/task counts
        return newRecord;
    } catch (error) {
        console.log('[ComponentComment DEBUG] ❌ Exception:', error.message);
        log('API', `Error posting component comment: ${error.message}`);
        return null;
    }
}

/**
 * Fetches comments for a specific plan component.
 * Item comments are identified by having BOTH SessionID AND Item Link populated.
 * Header/general comments use Content prefix [PLAN_COMMENT:type].
 *
 * NOTE: For item comments, we fetch all comments with Item Link not empty for the session,
 * then filter client-side by componentId. This is because Airtable's {Item Link} & ""
 * returns the display name (primary field), not the record ID, making FIND() unreliable.
 *
 * @param {string} sessionId - The session/plan ID
 * @param {string} componentType - The type of component (from COMPONENT_TYPES)
 * @param {string} componentId - The ID of the component (optional for header/general)
 * @returns {Promise<Array>} Array of comment records sorted by timestamp
 */
export async function fetchComponentComments(sessionId, componentType, componentId = null) {
    console.log('[ComponentComment DEBUG] ========== fetchComponentComments CALLED ==========');
    console.log('[ComponentComment DEBUG] Params:', { sessionId, componentType, componentId });

    if (!sessionId || !sessionId.startsWith('rec')) {
        console.log('[ComponentComment DEBUG] ❌ Invalid sessionId:', sessionId);
        log('API', `fetchComponentComments: Invalid sessionId: "${sessionId}"`);
        return [];
    }

    let formula;
    let needsClientFilter = false;

    if (componentType === COMPONENT_TYPES.ITEM && componentId && componentId.startsWith('rec')) {
        // For item comments: fetch all with SessionID AND Item Link not empty
        // We'll filter by componentId client-side since {Item Link} & "" returns display names, not record IDs
        formula = `AND(FIND('${sessionId}', {SessionID_Rollup}), {Item Link} != '')`;
        needsClientFilter = true;
        console.log('[ComponentComment DEBUG] Fetching item comments with SessionID + Item Link (will filter client-side for componentId)');
    } else if (componentType === COMPONENT_TYPES.ITEM && componentId) {
        // Manual item comments: filter by SessionID AND specific componentId in content prefix
        formula = `AND(FIND('${sessionId}', {SessionID_Rollup}), FIND('[PLAN_COMMENT:item:${componentId}]', {Content}))`;
        console.log('[ComponentComment DEBUG] Fetching manual item comments with content prefix + componentId:', componentId);
    } else {
        // For header/general comments: filter by SessionID AND content prefix
        formula = `AND(FIND('${sessionId}', {SessionID_Rollup}), FIND('[PLAN_COMMENT:${componentType}]', {Content}))`;
        console.log('[ComponentComment DEBUG] Fetching header/general comments with content prefix');
    }

    console.log('[ComponentComment DEBUG] Filter formula:', formula);

    const encodedFormula = encodeURIComponent(formula);
    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}?filterByFormula=${encodedFormula}&sort%5B0%5D%5Bfield%5D=Timestamp&sort%5B0%5D%5Bdirection%5D=asc`;

    try {
        console.log('[ComponentComment DEBUG] Sending GET request...');
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        console.log('[ComponentComment DEBUG] Response status:', response.status, response.statusText);

        if (!response.ok) {
            // If filter failed (likely SessionID_Rollup doesn't exist), fall back to client-side filtering
            console.log('[ComponentComment DEBUG] Server-side filter failed, falling back to client-side filtering...');
            return await fetchComponentCommentsWithClientSideFilter(sessionId, componentType, componentId);
        }

        const data = await response.json();
        console.log('[ComponentComment DEBUG] ✅ Fetched records from Airtable:', data.records.length);

        // For item comments, filter client-side by componentId
        let filteredRecords = data.records;
        if (needsClientFilter && componentId) {
            filteredRecords = data.records.filter(record => {
                const itemLinks = record.fields['Item Link'];
                // Item Link is an array of record IDs
                return itemLinks && itemLinks.includes(componentId);
            });
            console.log('[ComponentComment DEBUG] ✅ After client-side filter for', componentId, ':', filteredRecords.length, 'records');
        }

        log('API', `Fetched ${filteredRecords.length} comments for ${componentType}:${componentId || 'all'}`);
        return filteredRecords;
    } catch (error) {
        console.log('[ComponentComment DEBUG] ❌ Exception:', error.message);
        console.log('[ComponentComment DEBUG] Falling back to client-side filtering after error...');
        return await fetchComponentCommentsWithClientSideFilter(sessionId, componentType, componentId);
    }
}

/**
 * Fallback function to fetch component comments with client-side filtering.
 * Used when SessionID_Rollup field doesn't exist in Airtable.
 */
async function fetchComponentCommentsWithClientSideFilter(sessionId, componentType, componentId = null) {
    console.log('[ComponentComment DEBUG] ========== CLIENT-SIDE FILTER ==========');
    console.log('[ComponentComment DEBUG] Fetching all messages and filtering client-side for session:', sessionId);

    // Fetch all messages without a filter, sorted by timestamp
    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}?sort%5B0%5D%5Bfield%5D=Timestamp&sort%5B0%5D%5Bdirection%5D=asc`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            console.error('[ComponentComment DEBUG] Client-side filter fetch failed');
            return [];
        }

        const data = await response.json();
        console.log('[ComponentComment DEBUG] Total messages in table:', data.records.length);

        // Filter client-side by SessionID
        let filteredRecords = data.records.filter(record => {
            const sessionIds = record.fields.SessionID || [];
            return sessionIds.includes(sessionId);
        });

        // Further filter by component type and ID
        if (componentType === COMPONENT_TYPES.ITEM && componentId && componentId.startsWith('rec')) {
            // Item comments: must have Item Link containing componentId
            filteredRecords = filteredRecords.filter(record => {
                const itemLinks = record.fields['Item Link'] || [];
                return itemLinks.includes(componentId);
            });
        } else if (componentType === COMPONENT_TYPES.ITEM && componentId) {
            // Manual item comments: content must contain [PLAN_COMMENT:item:componentId]
            filteredRecords = filteredRecords.filter(record => {
                const content = record.fields.Content || '';
                return content.includes(`[PLAN_COMMENT:item:${componentId}]`);
            });
        } else {
            // Header/general comments: content must contain [PLAN_COMMENT:componentType]
            filteredRecords = filteredRecords.filter(record => {
                const content = record.fields.Content || '';
                return content.includes(`[PLAN_COMMENT:${componentType}]`);
            });
        }

        console.log('[ComponentComment DEBUG] Messages matching filter after client-side filter:', filteredRecords.length);
        log('API', `Fetched ${filteredRecords.length} component comments (client-side filter).`);

        return filteredRecords;
    } catch (error) {
        console.error('[ComponentComment DEBUG] Client-side filter error:', error.message);
        return [];
    }
}

/**
 * Fetches all component comments for a session (for batch loading).
 * Component comments are identified by:
 * - Item comments: have both SessionID AND Item Link populated
 * - Header/general comments: have [PLAN_COMMENT:] prefix in Content
 * @param {string} sessionId - The session/plan ID
 * @returns {Promise<Array>} Array of all component comment records
 */
export async function fetchAllComponentComments(sessionId) {
    console.log('[ComponentComment DEBUG] ========== fetchAllComponentComments CALLED ==========');
    console.log('[ComponentComment DEBUG] sessionId:', sessionId);

    if (!sessionId || !sessionId.startsWith('rec')) {
        console.log('[ComponentComment DEBUG] ❌ Invalid sessionId:', sessionId);
        log('API', `fetchAllComponentComments: Invalid sessionId: "${sessionId}"`);
        return [];
    }

    // Fetch messages that are component comments:
    // - Have SessionID matching AND have an Item Link (item component comments)
    // - OR have SessionID AND content starts with [PLAN_COMMENT: (header/general comments)
    // We use OR to get both types in a single query
    const formula = `AND(FIND('${sessionId}', {SessionID_Rollup}), OR({Item Link} != '', FIND('[PLAN_COMMENT:', {Content}) > 0))`;
    console.log('[ComponentComment DEBUG] Filter formula:', formula);

    const encodedFormula = encodeURIComponent(formula);
    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}?filterByFormula=${encodedFormula}&sort%5B0%5D%5Bfield%5D=Timestamp&sort%5B0%5D%5Bdirection%5D=asc`;

    try {
        console.log('[ComponentComment DEBUG] Sending GET request for all comments...');
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        console.log('[ComponentComment DEBUG] Response status:', response.status, response.statusText);

        if (!response.ok) {
            // If filter failed (likely SessionID_Rollup doesn't exist), fall back to client-side filtering
            console.log('[ComponentComment DEBUG] Server-side filter failed, falling back to client-side filtering...');
            return await fetchAllComponentCommentsWithClientSideFilter(sessionId);
        }

        const data = await response.json();
        console.log('[ComponentComment DEBUG] ✅ Total records fetched:', data.records.length);
        log('API', `Fetched ${data.records.length} total component comments for session ${sessionId}`);
        return data.records;
    } catch (error) {
        console.log('[ComponentComment DEBUG] ❌ Exception:', error.message);
        console.log('[ComponentComment DEBUG] Falling back to client-side filtering after error...');
        return await fetchAllComponentCommentsWithClientSideFilter(sessionId);
    }
}

/**
 * Fallback function to fetch all component comments with client-side filtering.
 * Used when SessionID_Rollup field doesn't exist in Airtable.
 */
async function fetchAllComponentCommentsWithClientSideFilter(sessionId) {
    console.log('[ComponentComment DEBUG] ========== CLIENT-SIDE FILTER FOR ALL ==========');
    console.log('[ComponentComment DEBUG] Fetching all messages and filtering client-side for session:', sessionId);

    // Fetch all messages without a filter, sorted by timestamp
    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}?sort%5B0%5D%5Bfield%5D=Timestamp&sort%5B0%5D%5Bdirection%5D=asc`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            console.error('[ComponentComment DEBUG] Client-side filter fetch failed');
            return [];
        }

        const data = await response.json();
        console.log('[ComponentComment DEBUG] Total messages in table:', data.records.length);

        // Filter client-side: SessionID matches AND (has Item Link OR has PLAN_COMMENT prefix)
        const filteredRecords = data.records.filter(record => {
            const sessionIds = record.fields.SessionID || [];
            if (!sessionIds.includes(sessionId)) return false;

            const itemLinks = record.fields['Item Link'] || [];
            const content = record.fields.Content || '';
            return itemLinks.length > 0 || content.includes('[PLAN_COMMENT:');
        });

        console.log('[ComponentComment DEBUG] Component comments matching filter after client-side filter:', filteredRecords.length);
        log('API', `Fetched ${filteredRecords.length} total component comments (client-side filter).`);

        return filteredRecords;
    } catch (error) {
        console.error('[ComponentComment DEBUG] Client-side filter error:', error.message);
        return [];
    }
}

/**
 * Deletes a component comment (soft delete).
 * Uses the existing deleteChatMessage function.
 * @param {string} commentId - The comment record ID
 * @param {string} userId - The user attempting to delete
 * @returns {Promise<boolean>} Success status
 */
export async function deleteComponentComment(commentId, userId) {
    return await deleteChatMessage(commentId, userId);
}

/**
 * Updates a component comment.
 * Uses the existing updateChatMessage function.
 * @param {string} commentId - The comment record ID
 * @param {string} newContent - The new comment content
 * @param {string} userId - The user attempting to edit
 * @returns {Promise<object|null>} Updated record or null
 */
export async function updateComponentComment(commentId, newContent, userId) {
    return await updateChatMessage(commentId, newContent, userId);
}

/**
 * Adds a reaction to a component comment.
 * Uses the existing toggleMessageReaction function.
 * @param {string} commentId - The comment record ID
 * @param {string} userId - The user toggling the reaction
 * @param {string} emoji - The emoji to toggle
 * @param {boolean} add - Whether to add or remove the reaction
 * @returns {Promise<object|null>} Updated reactions or null
 */
export async function toggleComponentCommentReaction(commentId, userId, emoji, add) {
    return await toggleMessageReaction(commentId, userId, emoji, add);
}

// --- END COMPONENT COMMENTS FEATURE ---


export async function updateUserFlagStatus(userId, isFlagged) {
    log('API', `[MODERATION] Simulating API call to update flag for user: ${userId} to ${isFlagged}`);
    if (isFlagged) {
        state.session.flaggedUsers.add(userId);
    } else {
        state.session.flaggedUsers.delete(userId);
    }
}


export async function fetchRecentChats(userId, limit = 10) {
    if (!userId) {
        log('API', 'fetchRecentChats: No userId provided.');
        return [];
    }

    // Fetch messages where the user participated (either as sender or in conversations they're part of)
    const formula = `{SenderID} = '${userId}'`;
    const encodedFormula = encodeURIComponent(formula);
    const url = `https://api.airtable.com/v0/${BASE_ID}/${ITEM_MESSAGES_TABLE_NAME}?filterByFormula=${encodedFormula}&sort%5B0%5D%5Bfield%5D=Timestamp&sort%5B0%5D%5Bdirection%5D=desc&maxRecords=100`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });
        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(`Failed to fetch recent chats: ${errorData?.error?.message || response.statusText}`);
        }
        const data = await response.json();
        log('API', `Fetched ${data.records.length} messages for recent chats.`);

        // Group messages by conversation (SessionID or Item Link)
        const conversationsMap = new Map();

        for (const record of data.records) {
            const fields = record.fields;
            const sessionIds = fields.SessionID || [];
            const itemLinks = fields['Item Link'] || [];

            let conversationId = null;
            let conversationType = null;

            if (sessionIds.length > 0) {
                conversationId = sessionIds[0];
                conversationType = 'session';
            } else if (itemLinks.length > 0) {
                conversationId = itemLinks[0];
                conversationType = 'item';
            }

            if (conversationId && !conversationsMap.has(conversationId)) {
                conversationsMap.set(conversationId, {
                    id: conversationId,
                    type: conversationType,
                    lastMessage: fields.Content || '',
                    lastMessageTime: fields.Timestamp || new Date().toISOString(),
                    senderName: fields.SenderName || 'Unknown'
                });
            }
        }

        // Convert to array and limit results
        const recentChats = Array.from(conversationsMap.values()).slice(0, limit);

        // Fetch names for session/item conversations
        for (const chat of recentChats) {
            if (chat.type === 'session') {
                // Try to get session name
                try {
                    const sessionUrl = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${chat.id}`;
                    const sessionResponse = await fetch(sessionUrl, {
                        headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
                    });
                    if (sessionResponse.ok) {
                        const sessionData = await sessionResponse.json();
                        chat.name = sessionData.fields?.Name || 'Session Chat';
                    } else {
                        chat.name = 'Session Chat';
                    }
                } catch (e) {
                    chat.name = 'Session Chat';
                }
            } else if (chat.type === 'item') {
                // Try to get item name
                try {
                    const itemUrl = `https://api.airtable.com/v0/${BASE_ID}/${TABLE_ID}/${chat.id}`;
                    const itemResponse = await fetch(itemUrl, {
                        headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
                    });
                    if (itemResponse.ok) {
                        const itemData = await itemResponse.json();
                        chat.name = itemData.fields?.Name || 'Item Chat';
                    } else {
                        chat.name = 'Item Chat';
                    }
                } catch (e) {
                    chat.name = 'Item Chat';
                }
            }
        }

        return recentChats;
    } catch (error) {
        console.error('Error fetching recent chats:', error);
        return [];
    }
}


export async function updateRsvpForEvent(eventId, userId, rsvpType) {
    if (!eventId || !userId) {
         log('API', 'updateRsvpForEvent: Missing eventId or userId.');
         return null;
    }
    log('API', `Updating RSVP for user ${userId} to event ${eventId} with type: ${rsvpType}`);
    const url = `https://api.airtable.com/v0/${BASE_ID}/${TABLE_ID}/${eventId}`;

    try {
        const getResponse = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });
        if (!getResponse.ok) {
             if (getResponse.status === 404) throw new Error(`Event ${eventId} not found.`);
             throw new Error(`Could not fetch the event to update RSVPs. Status: ${getResponse.status}`);
        }

        const existingRecord = await getResponse.json();
        const rsvpYes = new Set(existingRecord.fields.RSVPs || []);
        const rsvpMaybe = new Set(existingRecord.fields.RSVPMaybe || []);
        const rsvpNo = new Set(existingRecord.fields.RSVPNo || []);

        rsvpYes.delete(userId);
        rsvpMaybe.delete(userId);
        rsvpNo.delete(userId);

        if (rsvpType === 'yes') {
            rsvpYes.add(userId);
        } else if (rsvpType === 'maybe') {
            rsvpMaybe.add(userId);
        } else if (rsvpType === 'no') {
            rsvpNo.add(userId);
        }

        const rsvpPayload = {
            fields: { 
                'RSVPs': Array.from(rsvpYes),
                'RSVPMaybe': Array.from(rsvpMaybe),
                'RSVPNo': Array.from(rsvpNo)
            }
        };
        const patchResponse = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(rsvpPayload)
        });
        if (!patchResponse.ok) {
            const errorData = await patchResponse.json();
            throw new Error(`Airtable API Error updating RSVPs: ${errorData?.error?.message || patchResponse.statusText}`);
        }

        log('API', `Successfully updated RSVP for user ${userId} to event ${eventId}`);
        const updatedRecord = await patchResponse.json();

        // Send RSVP confirmation email for Yes/Maybe (fire-and-forget)
        if (rsvpType === 'yes' || rsvpType === 'maybe') {
            fetch('/api/send-rsvp-confirmation', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ eventRecordId: eventId, userId, rsvpType, storeId: state.session.storeId || '' })
            }).catch(err => console.error('RSVP confirmation email trigger failed:', err));
        }

        return updatedRecord;

    } catch (error) {
        console.error(`Failed to update RSVP for event ${eventId}:`, error);
        log('API', `Failed to update RSVP: ${error.message}`);
         if (typeof ui !== 'undefined' && ui.showToast) {
             ui.showToast(`RSVP Error: ${error.message}`);
         }
        return null;
    }
}

export async function addRsvpToEvent(eventId, userId) {
    return updateRsvpForEvent(eventId, userId, 'yes');
}

// --- Event RSVP party size (the "number of RSVPs" a single guest reserves) ---
//
// The yes/maybe/no membership stays in Airtable (updateRsvpForEvent above). These
// helpers talk to /api/event-rsvp, which keeps only the per-guest party size in
// Netlify Postgres. All three are best-effort: a failure here never blocks the
// underlying RSVP, it just means the guest is counted as a party of one.

/**
 * Read headcount totals (party sizes summed per response) for an event, plus the
 * signed-in guest's own saved party size when available.
 * @returns {Promise<{ totals: {yes:number,maybe:number,no:number}, mine: {quantity:number, rsvpType:string}|null }|null>}
 */
export async function fetchEventRsvpData(eventId) {
    if (!eventId) return null;
    try {
        const token = localStorage.getItem('jwt');
        const headers = token ? { 'Authorization': `Bearer ${token}` } : {};
        const res = await fetch(`/api/event-rsvp?eventId=${encodeURIComponent(eventId)}`, { headers });
        if (!res.ok) return null;
        return await res.json();
    } catch (error) {
        console.error('[API] fetchEventRsvpData failed:', error);
        return null;
    }
}

/**
 * Save (upsert) the signed-in guest's party size and response for an event.
 * @param {string} eventId
 * @param {'yes'|'maybe'|'no'} rsvpType
 * @param {number} quantity party size (>= 1)
 */
export async function saveEventRsvpQuantity(eventId, rsvpType, quantity) {
    if (!eventId) return null;
    try {
        const token = localStorage.getItem('jwt');
        if (!token) return null;
        const res = await fetch('/api/event-rsvp', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ eventId, rsvpType, quantity })
        });
        if (!res.ok) return null;
        return await res.json();
    } catch (error) {
        console.error('[API] saveEventRsvpQuantity failed:', error);
        return null;
    }
}

/**
 * Remove the signed-in guest's party-size row for an event (used when they clear
 * their RSVP). The Airtable membership removal is handled separately.
 */
export async function clearEventRsvpQuantity(eventId) {
    if (!eventId) return null;
    try {
        const token = localStorage.getItem('jwt');
        if (!token) return null;
        const res = await fetch('/api/event-rsvp', {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ eventId })
        });
        if (!res.ok) return null;
        return await res.json();
    } catch (error) {
        console.error('[API] clearEventRsvpQuantity failed:', error);
        return null;
    }
}

/**
 * Fetches user names for a list of user IDs from the Users table
 * @param {string[]} userIds - Array of user record IDs
 * @returns {Promise<Map<string, string>>} - Map of userId -> userName
 */
export async function fetchUserNamesByIds(userIds) {
    if (!userIds || userIds.length === 0) {
        return new Map();
    }

    // Remove duplicates
    const uniqueIds = [...new Set(userIds)];
    log('API', `Fetching names for ${uniqueIds.length} users`);

    try {
        // Build formula to get users by IDs: OR(RECORD_ID()='id1', RECORD_ID()='id2', ...)
        const formula = `OR(${uniqueIds.map(id => `RECORD_ID()='${id}'`).join(',')})`;
        const encodedFormula = encodeURIComponent(formula);
        const url = `https://api.airtable.com/v0/${BASE_ID}/Users?filterByFormula=${encodedFormula}&fields%5B%5D=Name`;

        const response = await fetchWithTimeout(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            console.error(`[API] Failed to fetch user names: ${response.status}`);
            return new Map();
        }

        const data = await response.json();
        const userMap = new Map();

        if (data.records) {
            data.records.forEach(record => {
                const name = record.fields?.Name || 'Guest';
                userMap.set(record.id, name);
            });
        }

        log('API', `Fetched ${userMap.size} user names`);
        return userMap;
    } catch (error) {
        console.error('[API] Error fetching user names:', error);
        return new Map();
    }
}


// --- FUNCTION TO TOGGLE USER LIKE (Using combined endpoint) ---
export async function toggleUserLike(itemId) {
    return setUserLike(itemId, !state.session.user.likedItemIds.has(itemId));
}

export async function setUserLike(itemId, liked, sourceRecord) {
    if (!state.session.user.isAuthenticated || !state.session.user.id) {
        log('API', 'User not authenticated. Cannot toggle like.');
        throw new Error('You must be logged in to like items.');
    }

    const token = localStorage.getItem('jwt');
    if (!token) {
        log('API', 'JWT token not found. Cannot toggle like.');
        throw new Error('Authentication token missing.');
    }

    const userId = state.session.user.id;
    const useSnapshot = !/^rec[\w]{1,80}$/.test(itemId);
    const kind = itemId.startsWith('manual-') ? 'manual' : useSnapshot ? 'snapshot' : 'catalog';
    const fields = useSnapshot && liked
        ? (sourceRecord || getRecordById(itemId) || globalThis._solutionRecords?.get(itemId))?.fields
        : null;
    const record = fields ? {
        id: itemId,
        fields: {
            Name: fields.Name,
            Description: fields.Description,
            Price: fields.Price,
            'Pricing Type': fields['Pricing Type'],
            Stores: fields.Stores
        }
    } : undefined;
    const payload = useSnapshot
        ? { action: 'manual-favorites', itemId, liked, record }
        : { action: 'toggle-like', itemId, liked };
    logFavoriteDiagnostic('Saving', { kind, liked, hasSnapshot: !!record });

    try {
        const response = await fetch('/api/update-user-prefs', { 
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });

        checkFavoritesResponse(response, 'save', kind);

        const result = await response.json();
        if (result.success !== true || result.liked !== liked || (useSnapshot && liked && result.record?.id !== itemId)) {
            throw new Error('Unexpected favorite save response');
        }
        if (!isCurrentFavoriteSession(token, userId)) return { success: false };
        const currentUser = state.session.user;
        if (result.liked) currentUser.likedItemIds.add(itemId);
        else currentUser.likedItemIds.delete(itemId);
        if (useSnapshot) {
            currentUser.manualFavoriteRecords ||= new Map();
            if (result.liked) currentUser.manualFavoriteRecords.set(itemId, result.record);
            else currentUser.manualFavoriteRecords.delete(itemId);
        }
        logFavoriteDiagnostic('Saved', { kind, liked }, 'success');
        return result;

    } catch (error) {
        logFavoriteDiagnostic('Save failed', { kind, liked, status: error.status || 'network-or-response' }, 'error');
        throw new Error(error.status === 401 ? 'Sign in again to save favorites.' : 'Could not save your favorite. Please try again.');
    }
}

function isCurrentFavoriteSession(token, userId) {
    const user = state.session.user;
    return user.isAuthenticated && user.id === userId && localStorage.getItem('jwt') === token;
}

function logFavoriteDiagnostic(message, data, type = 'info') {
    log('Favorites', message, data);
    debugLog(`Favorites: ${message}`, data, type);
}

function checkFavoritesResponse(response, operation, kind) {
    if (response.ok) return;
    logFavoriteDiagnostic('Request rejected', {
        operation, kind, status: response.status, requestId: response.headers?.get('x-nf-request-id')
    }, 'error');
    throw Object.assign(new Error('Favorite request failed'), { status: response.status });
}

export async function loadUserFavorites() {
    const token = localStorage.getItem('jwt');
    if (!state.session.user.isAuthenticated || !token) return;
    const userId = state.session.user.id;

    async function load(action, kind, applyResult) {
        logFavoriteDiagnostic('Loading', { kind });
        try {
            const response = await fetch(`/api/update-user-prefs?action=${action}`, {
                cache: 'no-store',
                headers: { Authorization: `Bearer ${token}` }
            });
            checkFavoritesResponse(response, 'load', kind);
            const data = await response.json();
            if (!isCurrentFavoriteSession(token, userId)) return;
            const count = applyResult(state.session.user, data);
            logFavoriteDiagnostic('Loaded', { kind, count }, 'success');
        } catch (error) {
            logFavoriteDiagnostic('Load failed', { kind, status: error.status || 'network-or-response' }, 'error');
        }
    }

    await Promise.all([
        load('get-user-data', 'catalog', (user, { likedItemIds }) => {
            if (!Array.isArray(likedItemIds)) throw new Error('Missing catalog favorites');
            for (const id of user.likedItemIds) {
                if (/^rec[\w]{1,80}$/.test(id)) user.likedItemIds.delete(id);
            }
            for (const id of likedItemIds) user.likedItemIds.add(id);
            return likedItemIds.length;
        }),
        load('manual-favorites', 'snapshot', (user, { records }) => {
            const favorites = new Map(records.map(record => [record.id, record]));
            for (const id of user.manualFavoriteRecords?.keys() || []) user.likedItemIds.delete(id);
            user.manualFavoriteRecords = favorites;
            for (const id of favorites.keys()) user.likedItemIds.add(id);
            return favorites.size;
        })
    ]);
}

/**
 * Fetches ghost items (archived/deleted items) that are referenced in a session's history
 * @param {Array<string>} recordIds - Array of record IDs to fetch
 * @returns {Promise<Array>} Array of item records
 */
export async function fetchGhostItems(recordIds) {
    if (!recordIds || recordIds.length === 0) {
        return [];
    }

    // Filter out IDs that don't look like Airtable record IDs
    const validIds = recordIds.filter(id => id && id.startsWith('rec'));
    if (validIds.length === 0) {
        return [];
    }

    // Build OR formula for multiple records
    const formula = `OR(${validIds.map(id => `RECORD_ID()='${id}'`).join(',')})`;
    const encodedFormula = encodeURIComponent(formula);

    const url = `https://api.airtable.com/v0/${BASE_ID}/${TABLE_ID}?filterByFormula=${encodedFormula}`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error fetching ghost items:', errorText);
            return []; // Return empty array instead of throwing
        }

        const data = await response.json();
        log('API', `Fetched ${data.records.length} ghost items`);
        return data.records;
    } catch (error) {
        console.error("Error fetching ghost items:", error);
        return []; // Return empty array on error
    }
}

/**
 * Publishes or updates a Session as a public Event item
 * @param {string} sessionId - The session record ID
 * @param {Object} eventData - Event data (Name, Date, Goals, etc.)
 * @returns {Promise<Object>} The created or updated item record
 */
export async function publishSessionAsEvent(sessionId, eventData) {
    if (!sessionId) {
        throw new Error('Session ID is required to publish as event');
    }

    const session = await fetchSessionById(sessionId);
    if (!session) {
        throw new Error('Session not found');
    }

    // Check if this session is already linked to an event
    const linkedItemId = session.fields.LinkedItem ? session.fields.LinkedItem[0] : null;

    // Format the date properly for Airtable
    // Items table Date field may be a DateTime type requiring full ISO 8601 format
    // Sessions table Date field accepts YYYY-MM-DD format
    let formattedDateOnly = null;  // YYYY-MM-DD format for simple date fields
    let formattedDateTime = null;  // Full ISO 8601 for datetime fields
    const dateValue = eventData.Date || session.fields.Date;

    if (dateValue) {
        const dateToFormat = Array.isArray(dateValue) ? dateValue[0] : dateValue;

        // Check if it's already in YYYY-MM-DD format (no time component)
        if (typeof dateToFormat === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateToFormat)) {
            formattedDateOnly = dateToFormat;
            // Also create a full ISO datetime string for datetime fields
            // Use noon UTC to avoid timezone issues
            formattedDateTime = `${dateToFormat}T12:00:00.000Z`;
        } else if (typeof dateToFormat === 'string' && dateToFormat.includes('T')) {
            // It's already a full ISO datetime string
            formattedDateTime = dateToFormat;
            formattedDateOnly = dateToFormat.split('T')[0];
        } else {
            // Parse and format the date
            const dateObj = new Date(dateToFormat);

            if (!isNaN(dateObj.getTime())) {
                // Create both formats
                formattedDateTime = dateObj.toISOString();  // Full ISO 8601 with time
                formattedDateOnly = formattedDateTime.split('T')[0]; // Date only YYYY-MM-DD
            }
        }
    }

    const itemFields = {
        'Name': eventData.Name || session.fields.Name || 'Untitled Event',
        'Description': eventData.Description || session.fields.Goals || '',
        'Item Type': 'Event',
        'Status': 'Available',
        'LinkedSession': [sessionId], // Link back to the session
        // Note: Goals and Guest Count exist in Sessions table, not Items table
        // They are stored in the linked Session record
    };

    // Airtable Date fields (not DateTime fields) require YYYY-MM-DD format only
    if (formattedDateOnly) {
        itemFields['Date'] = formattedDateOnly;
    }

    // Sync the plan's schedule onto the event record so the catalog/detail view and
    // the "Add to Calendar" buttons use the published start time and duration.
    //   - Start_time : plan start time (e.g. "7:00 PM")
    //   - End_time   : plan end time (computed from start + duration)
    //   - Duration   : plan duration in hours (Airtable stores this as text)
    //   - Time       : human-readable range for display (e.g. "7:00 PM - 9:00 PM")
    const planStartTime = eventData.StartTime || session.fields.Start_time || null;
    const planEndTime = eventData.EndTime || null;
    // The plan stores duration in minutes; the Airtable Duration field is in hours.
    const planDurationMin = (eventData.Duration != null && eventData.Duration !== '')
        ? parseInt(eventData.Duration, 10)
        : null;

    if (planStartTime) {
        itemFields['Start_time'] = planStartTime;
    }
    if (planEndTime) {
        itemFields['End_time'] = planEndTime;
    }
    if (planDurationMin && planDurationMin > 0) {
        const hours = planDurationMin / 60;
        // Keep whole hours clean ("2"), allow fractional ("1.5")
        itemFields['Duration'] = String(Number.isInteger(hours) ? hours : Number(hours.toFixed(2)));
    }
    if (planStartTime) {
        itemFields['Time'] = planEndTime ? `${planStartTime} - ${planEndTime}` : planStartTime;
    }

    // Sync the plan's venue address onto the event record so the calendar exports
    // (and the RSVP confirmation email) carry a real location/address. The caller
    // resolves this from the locked venue record in the plan.
    if (eventData.VenueAddress) {
        itemFields['Location Details'] = eventData.VenueAddress;
    }

    let itemRecord;

    if (linkedItemId) {
        // Update existing event
        const url = `https://api.airtable.com/v0/${BASE_ID}/${TABLE_ID}/${linkedItemId}`;
        const response = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields: itemFields })
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Failed to update event:', errorText);
            throw new Error(`Failed to update event: ${errorText}`);
        }

        itemRecord = await response.json();
        log('API', `Updated event ${linkedItemId} from session ${sessionId}`);
    } else {
        // Create new event
        const url = `https://api.airtable.com/v0/${BASE_ID}/${TABLE_ID}`;
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields: itemFields })
        });

        if (!response.ok) {
            const errorText = await response.text();

            // Check if the error is specifically about the Date field
            if (response.status === 422 && errorText.toLowerCase().includes('date')) {
                // Remove the Date field and try again
                const itemFieldsWithoutDate = { ...itemFields };
                delete itemFieldsWithoutDate['Date'];

                const retryResponse = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ fields: itemFieldsWithoutDate })
                });

                if (!retryResponse.ok) {
                    const retryErrorText = await retryResponse.text();
                    throw new Error(`Failed to create event even without Date field: ${retryErrorText}`);
                }

                itemRecord = await retryResponse.json();
                log('API', `Created event ${itemRecord.id} from session ${sessionId} (without date)`);
            } else {
                throw new Error(`Failed to create event: ${errorText}`);
            }
        } else {
            itemRecord = await response.json();
            log('API', `Created event ${itemRecord.id} from session ${sessionId}`);
        }
        // Update session with link to new event
        const updateSessionUrl = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
        await fetch(updateSessionUrl, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields: { 'LinkedItem': [itemRecord.id] } })
        });
    }

    return itemRecord;
}

// ============================================================
// EVENT MAIN PHOTO (Visual Scene Builder)
// ------------------------------------------------------------
// Published events have no native image field; their card/detail image is
// resolved by fetchImagesForRecord(). To let a planner use the scene they built
// in the Visual Scene Builder as the event's main photo, the rendered scene is
// uploaded to Cloudinary and its URL is persisted (keyed by event id) via the
// event-cover-image function. The saved URLs are overlaid onto event records at
// startup as _customImages, which fetchImagesForRecord treats as highest priority.
// ============================================================

// Memoized so the whole map is fetched once per page load.
let _eventCoverImagesPromise = null;

/**
 * Fetch the { eventId: imageUrl } map of saved scene main-photos.
 * Result is cached for the lifetime of the page.
 * @param {boolean} [forceRefresh=false] - Re-fetch instead of using the cache.
 * @returns {Promise<Object>} Map of event record id -> Cloudinary image URL.
 */
export async function fetchEventCoverImages(forceRefresh = false) {
    if (_eventCoverImagesPromise && !forceRefresh) {
        return _eventCoverImagesPromise;
    }

    _eventCoverImagesPromise = (async () => {
        try {
            // Bound the request so a cold start can never stall catalog load.
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 4000);
            const response = await fetch('/.netlify/functions/event-cover-image', {
                method: 'GET',
                signal: controller.signal
            }).finally(() => clearTimeout(timeout));
            if (!response.ok) {
                log('API', `fetchEventCoverImages failed: ${response.status}`);
                return {};
            }
            const data = await response.json();
            return data.covers || {};
        } catch (error) {
            console.error('Error fetching event cover images:', error);
            return {};
        }
    })();

    return _eventCoverImagesPromise;
}

/**
 * Persist a scene image as the main photo for a published event.
 * @param {string} eventId - The event's Airtable record id.
 * @param {string} imageUrl - The uploaded Cloudinary image URL.
 * @returns {Promise<boolean>} True when the save succeeded.
 */
export async function setEventCoverImage(eventId, imageUrl) {
    if (!eventId || !imageUrl) {
        throw new Error('eventId and imageUrl are required to set an event main photo');
    }

    const response = await fetch('/.netlify/functions/event-cover-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId, imageUrl })
    });

    if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Failed to save event main photo: ${errorText}`);
    }

    // Keep the in-memory map in sync so a subsequent hydrate reflects the change.
    try {
        const map = await fetchEventCoverImages();
        map[eventId] = imageUrl;
    } catch (_e) { /* non-fatal */ }

    log('API', `Saved scene main photo for event ${eventId}`);
    return true;
}

/**
 * Publishes a Session as a reusable Package item (Decision 5 - Option B).
 * Creates a new Package item in the catalog with the session's locked items as included items
 * and the session's ideas as optional add-ons.
 *
 * @param {string} sessionId - The session record ID
 * @param {Object} packageData - Package metadata
 *   @param {string} packageData.Name - Package name
 *   @param {string} packageData.Description - Package description
 *   @param {number} packageData.Price - Base package price
 *   @param {number} packageData.Discount - Optional discount percentage
 *   @param {Array} packageData.Tiers - Optional tier configuration [{name, price}, ...]
 * @returns {Promise<Object>} The created package item record
 */
export async function publishSessionAsPackage(sessionId, packageData = {}) {
    console.log('[PACKAGE DEBUG] ========== publishSessionAsPackage CALLED ==========');
    console.log('[PACKAGE DEBUG] sessionId:', sessionId);
    console.log('[PACKAGE DEBUG] packageData:', JSON.stringify(packageData, null, 2));

    if (!sessionId) {
        console.error('[PACKAGE DEBUG] ERROR: No sessionId provided');
        throw new Error('Session ID is required to publish as package');
    }

    console.log('[PACKAGE DEBUG] Fetching session by ID...');
    const session = await fetchSessionById(sessionId);
    if (!session) {
        console.error('[PACKAGE DEBUG] ERROR: Session not found for ID:', sessionId);
        throw new Error('Session not found');
    }
    console.log('[PACKAGE DEBUG] Session found:', session.id);
    console.log('[PACKAGE DEBUG] Session fields keys:', Object.keys(session.fields || {}));

    log('API', `Publishing session ${sessionId} as Package`);

    // Parse session data to get locked items and ideas
    let sessionItems = { lockedInItems: {}, ideasItems: {} };
    try {
        const sessionDataString = session.fields['Items with Variations'];
        console.log('[PACKAGE DEBUG] Session Items with Variations raw:', sessionDataString ? sessionDataString.substring(0, 200) + '...' : 'null/empty');
        if (sessionDataString) {
            sessionItems = JSON.parse(sessionDataString);
            console.log('[PACKAGE DEBUG] Parsed sessionItems keys:', Object.keys(sessionItems));
        }
    } catch (e) {
        console.warn('[PACKAGE DEBUG] Could not parse session data:', e.message);
        console.warn('[API] Could not parse session data:', e);
    }

    // Build package contents from session
    const includedItems = [];
    for (const [id, info] of Object.entries(sessionItems.lockedInItems || {})) {
        includedItems.push({
            id,
            quantity: info.quantity || 1,
            options: info.selections || null,
            locked: true
        });
    }

    const addOnItems = [];
    for (const [id, info] of Object.entries(sessionItems.ideasItems || {})) {
        addOnItems.push({
            id,
            quantity: info.quantity || 1,
            options: info.selections || null
        });
    }

    const packageContents = {
        includedItems,
        addOnItems,
        tiers: packageData.Tiers || []
    };
    console.log('[PACKAGE DEBUG] Package contents built:', JSON.stringify(packageContents, null, 2));

    // Store package metadata in the session's Items with Variations field
    // This avoids needing new Airtable fields - we extend the existing session data
    // Handle case where Price might be undefined (user left it blank for free package)
    let metadataPrice = 0;
    if (packageData.Price !== undefined && packageData.Price !== null && packageData.Price !== '') {
        const parsedMetadataPrice = typeof packageData.Price === 'number' ? packageData.Price : parseFloat(packageData.Price);
        if (!isNaN(parsedMetadataPrice) && isFinite(parsedMetadataPrice)) {
            metadataPrice = parsedMetadataPrice;
        }
    }
    const updatedSessionData = {
        ...sessionItems,
        packageMetadata: {
            discount: packageData.Discount || 0,
            tiers: packageData.Tiers || [],
            price: metadataPrice,
            pricingType: packageData.PricingType || null
        }
    };
    console.log('[PACKAGE DEBUG] Updated session data with packageMetadata:', JSON.stringify(updatedSessionData.packageMetadata, null, 2));

    // Update session with package metadata
    const updateSessionDataUrl = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
    console.log('[PACKAGE DEBUG] Updating session metadata at URL:', updateSessionDataUrl);
    const sessionUpdateResponse = await fetch(updateSessionDataUrl, {
        method: 'PATCH',
        headers: {
            'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ fields: { 'Items with Variations': JSON.stringify(updatedSessionData) } })
    });
    console.log('[PACKAGE DEBUG] Session metadata update response status:', sessionUpdateResponse.status);
    if (!sessionUpdateResponse.ok) {
        const sessionUpdateError = await sessionUpdateResponse.text();
        console.error('[PACKAGE DEBUG] Session metadata update failed:', sessionUpdateError);
    } else {
        console.log('[PACKAGE DEBUG] Session metadata update successful');
    }

    // Build the package item fields - use only existing Airtable fields
    // Package contents are retrieved from LinkedSession at render time
    const itemFields = {
        'Name': packageData.Name || session.fields.Name || 'Untitled Package',
        'Description': packageData.Description || session.fields.Goals || '',
        'Item Type': 'Package',
        'Status': 'Available',
        'LinkedSession': [sessionId],
        'Categories': 'Packages'  // Add to "Packages" category for discoverability
    };

    // CRITICAL: Copy the Stores field from the session to the package
    // Without this, the package won't appear in the catalog (filtered by store)
    if (session.fields.Stores && session.fields.Stores.length > 0) {
        itemFields['Stores'] = session.fields.Stores;
        console.log('[PACKAGE DEBUG] Added Stores to itemFields from session:', session.fields.Stores);
    } else {
        console.warn('[PACKAGE DEBUG] WARNING: Session has no Stores field - package may not appear in catalog');
    }

    console.log('[PACKAGE DEBUG] Building package item fields for ITEMS TABLE');
    console.log('[PACKAGE DEBUG] itemFields:', JSON.stringify(itemFields, null, 2));
    console.log('[PACKAGE DEBUG] Target table ID (Items):', TABLE_ID);

    // Add price if provided - ensure it's a valid number and positive
    // Airtable Currency fields may reject invalid values, so we validate carefully
    const rawPrice = packageData.Price;
    console.log('[PACKAGE DEBUG] packageData.Price raw value:', rawPrice, 'type:', typeof rawPrice);

    // Only add Price field if we have a valid positive number
    // Skip if: undefined, null, NaN, negative, or non-numeric
    if (rawPrice !== undefined && rawPrice !== null && rawPrice !== '') {
        const priceValue = typeof rawPrice === 'number' ? rawPrice : parseFloat(rawPrice);
        console.log('[PACKAGE DEBUG] packageData.Price parsed:', priceValue, 'isNaN:', isNaN(priceValue));

        if (!isNaN(priceValue) && isFinite(priceValue) && priceValue >= 0) {
            itemFields['Price'] = priceValue;
            console.log('[PACKAGE DEBUG] Added Price to itemFields:', priceValue);
        } else {
            console.log('[PACKAGE DEBUG] Price not added - invalid value (NaN, infinite, or negative)');
        }
    } else {
        console.log('[PACKAGE DEBUG] Price not added - undefined, null, or empty');
    }

    // Add pricing type if provided
    if (packageData.PricingType) {
        itemFields['Pricing Type'] = packageData.PricingType;
        console.log('[PACKAGE DEBUG] Added Pricing Type to itemFields:', packageData.PricingType);
    }

    // Check if this session already has a linked package
    const existingPackageId = session.fields.LinkedPackage ? session.fields.LinkedPackage[0] : null;
    console.log('[PACKAGE DEBUG] session.fields.LinkedPackage:', session.fields.LinkedPackage);
    console.log('[PACKAGE DEBUG] existingPackageId:', existingPackageId);
    let itemRecord;

    if (existingPackageId) {
        // Update existing package
        console.log('[PACKAGE DEBUG] ========== UPDATING EXISTING PACKAGE ==========');
        const url = `https://api.airtable.com/v0/${BASE_ID}/${TABLE_ID}/${existingPackageId}`;
        console.log('[PACKAGE DEBUG] Update URL:', url);
        console.log('[PACKAGE DEBUG] Request body:', JSON.stringify({ fields: itemFields }, null, 2));

        const response = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields: itemFields })
        });
        console.log('[PACKAGE DEBUG] Update response status:', response.status);

        if (!response.ok) {
            const errorText = await response.text();
            console.error('[PACKAGE DEBUG] Failed to update package:', errorText);
            console.error('Failed to update package:', errorText);
            throw new Error(`Failed to update package: ${errorText}`);
        }

        itemRecord = await response.json();
        console.log('[PACKAGE DEBUG] Updated package record:', JSON.stringify(itemRecord, null, 2));
        log('API', `Updated package ${existingPackageId} from session ${sessionId}`);
    } else {
        // Create new package
        console.log('[PACKAGE DEBUG] ========== CREATING NEW PACKAGE IN ITEMS TABLE ==========');
        const url = `https://api.airtable.com/v0/${BASE_ID}/${TABLE_ID}`;
        console.log('[PACKAGE DEBUG] Create URL:', url);
        console.log('[PACKAGE DEBUG] Request body:', JSON.stringify({ fields: itemFields }, null, 2));

        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields: itemFields })
        });
        console.log('[PACKAGE DEBUG] Create response status:', response.status);

        if (!response.ok) {
            const errorText = await response.text();
            console.error('[PACKAGE DEBUG] Failed to create package:', errorText);
            console.error('Failed to create package:', errorText);
            throw new Error(`Failed to create package: ${errorText}`);
        }

        itemRecord = await response.json();
        console.log('[PACKAGE DEBUG] ========== PACKAGE CREATED SUCCESSFULLY IN ITEMS TABLE ==========');
        console.log('[PACKAGE DEBUG] New package record ID:', itemRecord.id);
        console.log('[PACKAGE DEBUG] New package record fields:', JSON.stringify(itemRecord.fields, null, 2));
        log('API', `Created package ${itemRecord.id} from session ${sessionId}`);

        // Update session with link to new package
        console.log('[PACKAGE DEBUG] Updating session with LinkedPackage reference...');
        const updateSessionUrl = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
        console.log('[PACKAGE DEBUG] Session link update URL:', updateSessionUrl);
        console.log('[PACKAGE DEBUG] Session link update body:', JSON.stringify({ fields: { 'LinkedPackage': [itemRecord.id] } }));

        const sessionLinkResponse = await fetch(updateSessionUrl, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields: { 'LinkedPackage': [itemRecord.id] } })
        });
        console.log('[PACKAGE DEBUG] Session link update response status:', sessionLinkResponse.status);
        if (!sessionLinkResponse.ok) {
            const linkError = await sessionLinkResponse.text();
            console.error('[PACKAGE DEBUG] Session link update failed:', linkError);
        } else {
            console.log('[PACKAGE DEBUG] Session link update successful');
        }
    }

    console.log('[PACKAGE DEBUG] ========== publishSessionAsPackage COMPLETE ==========');
    console.log('[PACKAGE DEBUG] Returning itemRecord with ID:', itemRecord?.id);
    console.log('[PACKAGE DEBUG] Returning itemRecord fields:', JSON.stringify(itemRecord?.fields, null, 2));
    return itemRecord;
}

/**
 * In-memory session cache to avoid repeated Airtable lookups during a browsing session.
 * Sessions don't change frequently, so a 2-minute TTL is safe.
 */
const sessionCache = new Map();
const SESSION_CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes

function getMemCachedSession(key) {
    const entry = sessionCache.get(key);
    if (entry && (Date.now() - entry.timestamp < SESSION_CACHE_TTL_MS)) {
        return entry.data;
    }
    sessionCache.delete(key);
    return undefined;
}

function setMemCachedSession(key, data) {
    sessionCache.set(key, { data, timestamp: Date.now() });
}

/**
 * Fetches a single session by ID
 * @param {string} sessionId - The session record ID
 * @returns {Promise<Object>} The session record
 */
/**
 * Save only the open chat/task snapshot into a plan's saved data, leaving
 * everything else as stored. Skipped while a full save is pending, because that
 * save carries the snapshot itself.
 * @returns {Promise<boolean>} whether the snapshot was written
 */
export async function saveOpenConversationsSnapshot(sessionId, snapshot) {
    if (!sessionId || !String(sessionId).startsWith('rec') || !snapshot) return false;
    if (state.ui?.isInitializing || ['MODIFIED', 'SAVING'].includes(state.ui?.saveState)) return false;
    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
    try {
        const response = await fetch(url, { headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` } });
        if (!response.ok) return false;
        const record = await response.json();
        const raw = record.fields?.['Items with Variations'];
        if (!raw) return false; // never create plan data from a snapshot alone
        const data = JSON.parse(raw);
        // This device is behind (e.g. a collaborator just linked a chat to a task):
        // catch up first instead of writing a count based on an older copy.
        if (state.session?.syncBase && hasMeaningfulDifference(data, state.session.syncBase)) {
            refreshSessionFromRemote({ reason: 'snapshot' });
            return false;
        }
        const prior = data.openConversations;
        if (prior && prior.chats === snapshot.chats && prior.tasks === snapshot.tasks) return true;
        // A full save may have started while reading; let it carry the snapshot.
        if (['MODIFIED', 'SAVING'].includes(state.ui?.saveState) || state.session?.id !== sessionId) return false;
        data.openConversations = snapshot;
        const patch = await fetch(url, {
            method: 'PATCH',
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { 'Items with Variations': JSON.stringify(data) } })
        });
        if (patch.ok) log('API', `Saved open chat/task snapshot for ${sessionId}: ${snapshot.total}`);
        return patch.ok;
    } catch (error) {
        log('API', `Open chat/task snapshot not saved: ${error.message}`);
        return false;
    }
}

export async function fetchSessionById(sessionId) {
    if (!sessionId) {
        return null;
    }

    // Check cache first
    const cached = getMemCachedSession(`id:${sessionId}`);
    if (cached !== undefined) {
        return cached;
    }

    // Fetch all fields from the session record
    // Note: Not using fields[] parameter to avoid 422 errors from fields that may not exist
    // and to ensure we get all fields including LinkedItem if it exists
    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error fetching session:', errorText);
            return null;
        }

        const data = await response.json();
        setMemCachedSession(`id:${sessionId}`, data);
        return data;
    } catch (error) {
        console.error("Error fetching session:", error);
        return null;
    }
}

/**
 * Creates a new session from an existing event item that doesn't have a linked session.
 * This allows users with publish access to "adopt" unaffiliated events and manage them.
 * @param {string} eventId - The event/item record ID
 * @param {Object} eventRecord - The event record object
 * @param {string} storeId - The store ID to associate with the session
 * @param {string} userId - The user ID creating the session
 * @returns {Promise<Object>} The created session record
 */
export async function createSessionFromEvent(eventId, eventRecord, storeId, userId) {
    console.log('[DEBUG createSessionFromEvent] ========== START ==========');
    console.log('[DEBUG createSessionFromEvent] eventId:', eventId);
    console.log('[DEBUG createSessionFromEvent] eventRecord:', eventRecord);
    console.log('[DEBUG createSessionFromEvent] eventRecord.fields:', eventRecord?.fields);
    console.log('[DEBUG createSessionFromEvent] storeId:', storeId);
    console.log('[DEBUG createSessionFromEvent] userId:', userId);

    if (!eventId || !eventRecord) {
        throw new Error('Event ID and record are required');
    }

    const fields = eventRecord.fields || {};
    console.log('[DEBUG createSessionFromEvent] Event fields.Name:', fields.Name);
    console.log('[DEBUG createSessionFromEvent] Event fields.Description:', fields.Description);
    console.log('[DEBUG createSessionFromEvent] Event fields.Date:', fields.Date);

    // Format the date if available - needed for both eventDetails and the session Date field
    let formattedDate = null;
    let isoDate = null;
    if (fields.Date) {
        const dateValue = Array.isArray(fields.Date) ? fields.Date[0] : fields.Date;
        console.log('[DEBUG createSessionFromEvent] Raw date value:', dateValue);
        const dateObj = new Date(dateValue);
        console.log('[DEBUG createSessionFromEvent] Parsed dateObj:', dateObj);
        console.log('[DEBUG createSessionFromEvent] Is valid date?', !isNaN(dateObj.getTime()));
        if (!isNaN(dateObj.getTime())) {
            formattedDate = dateObj.toISOString().split('T')[0];
            isoDate = dateObj.toISOString();
            console.log('[DEBUG createSessionFromEvent] formattedDate for Airtable Date field:', formattedDate);
            console.log('[DEBUG createSessionFromEvent] isoDate for eventDetails:', isoDate);
        }
    } else {
        console.log('[DEBUG createSessionFromEvent] No Date field in event record');
    }

    // Build session data from event fields
    // CRITICAL: Use the correct keys that match CONSTANTS.DETAIL_TYPES
    // eventName (not 'Event Name'), goals (not 'Goals'), date (not 'Date')
    const sessionData = {
        ideasItems: {},
        lockedInItems: {},
        itemReactions: {},
        userProfiles: userId ? { [userId]: 'Event Manager' } : {},
        eventDetails: {
            'eventName': fields.Name || 'Untitled Event',
            'goals': fields.Description || '',
        },
        itemPositions: {},
        planActivity: {
            createdBy: userId || null,
            editors: userId ? [userId] : [],
            lastEditedAt: new Date().toISOString(),
            lastEditedBy: userId || null
        }
    };

    // Add date to eventDetails if available (using ISO format for consistency)
    if (isoDate) {
        sessionData.eventDetails['date'] = isoDate;
        console.log('[DEBUG createSessionFromEvent] Added date to eventDetails:', isoDate);
    }

    console.log('[DEBUG createSessionFromEvent] sessionData.eventDetails:', sessionData.eventDetails);
    console.log('[DEBUG createSessionFromEvent] Full sessionData:', JSON.stringify(sessionData, null, 2));

    const sessionFields = {
        "Name": fields.Name || 'Untitled Event',
        "Items with Variations": JSON.stringify(sessionData, null, 2),
        "Collaborators": userId ? [userId] : [],
        "Goals": fields.Description || null,
        "Stores": storeId ? [storeId] : null,
        "LinkedItem": [eventId] // Link this session to the event
    };

    if (formattedDate) {
        sessionFields["Date"] = formattedDate;
    }

    console.log('[DEBUG createSessionFromEvent] sessionFields being sent to Airtable:', JSON.stringify(sessionFields, null, 2));
    console.log('[DEBUG createSessionFromEvent] Items with Variations JSON contains eventDetails:', sessionFields["Items with Variations"]);

    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}`;

    try {
        console.log('[DEBUG createSessionFromEvent] Sending POST request to create session...');
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ records: [{ fields: sessionFields }] })
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('[DEBUG createSessionFromEvent] Failed to create session:', errorText);
            throw new Error(`Failed to create session: ${errorText}`);
        }

        const result = await response.json();
        const newSession = result.records[0];
        console.log('[DEBUG createSessionFromEvent] Session created successfully!');
        console.log('[DEBUG createSessionFromEvent] New session ID:', newSession.id);
        console.log('[DEBUG createSessionFromEvent] New session fields:', newSession.fields);

        log('API', `Created session ${newSession.id} from event ${eventId}`);

        // Update the event to link back to the new session
        const updateEventUrl = `https://api.airtable.com/v0/${BASE_ID}/${TABLE_ID}/${eventId}`;
        console.log('[DEBUG createSessionFromEvent] Updating event with LinkedSession reference...');
        await fetch(updateEventUrl, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields: { 'LinkedSession': [newSession.id] } })
        });

        log('API', `Updated event ${eventId} with LinkedSession ${newSession.id}`);
        console.log('[DEBUG createSessionFromEvent] ========== END (SUCCESS) ==========');

        // Also update the user's associated sessions (async, don't block return)
        if (userId) {
            associateSessionWithUser(newSession.id, userId).catch(err => {
                console.error('[API] Failed to update user sessions list for event session:', err.message);
            });
        }

        return newSession;
    } catch (error) {
        console.error('[DEBUG createSessionFromEvent] Error creating session from event:', error);
        console.log('[DEBUG createSessionFromEvent] ========== END (ERROR) ==========');
        throw error;
    }
}

/**
 * Checks if the current user has publish permission for the active store
 * @returns {boolean} True if user has publish permission
 */
export function userHasPublishPermission() {
    const activeStore = state.stores.all.find(s => s.id === state.ui.activeShopId);
    const currentUser = state.session.user;

    if (!activeStore || !currentUser || !currentUser.id) {
        return false;
    }

    const allowedUsers = activeStore.fields.PublishPermission || [];
    return allowedUsers.includes(currentUser.id);
}

/**
 * Finds a session by searching for which session has this event in its LinkedItem field
 * This is a fallback for when an Event record doesn't have a LinkedSession field
 * @param {string} eventId - The event/item record ID to search for
 * @returns {Promise<Object|null>} The session record if found, null otherwise
 */
export async function fetchSessionByLinkedItem(eventId) {
    if (!eventId) {
        return null;
    }

    // Check cache first
    const cached = getMemCachedSession(`linked:${eventId}`);
    if (cached !== undefined) {
        return cached;
    }

    // Build a formula to find sessions where LinkedItem contains this event ID
    const formula = `FIND('${eventId}', ARRAYJOIN({LinkedItem}))`;
    const encodedFormula = encodeURIComponent(formula);
    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}?filterByFormula=${encodedFormula}`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error searching sessions by LinkedItem:', errorText);
            return null;
        }

        const data = await response.json();

        if (data.records && data.records.length > 0) {
            const result = data.records[0];
            setMemCachedSession(`linked:${eventId}`, result);
            return result; // Take the first match
        } else {
            setMemCachedSession(`linked:${eventId}`, null);
            return null;
        }
    } catch (error) {
        console.error("Error fetching session by LinkedItem:", error);
        return null;
    }
}

/**
 * Finds sessions that contain a specific item in their lockedInItems or ideasItems
 * This is used to show plan membership for event items that have been added to plans
 * @param {string} itemId - The item record ID to search for
 * @param {string} storeId - Optional store ID to filter sessions
 * @returns {Promise<Object|null>} The first matching session record if found, null otherwise
 */
export async function fetchSessionContainingItem(itemId, storeId = null) {
    if (!itemId) {
        return null;
    }

    // Check cache first
    const cacheKey = `containing:${itemId}:${storeId || 'all'}`;
    const cached = getMemCachedSession(cacheKey);
    if (cached !== undefined) {
        return cached;
    }

    log('API', `Searching for sessions containing item ${itemId}...`);

    // Build formula to fetch sessions - optionally filtered by store
    let formula;
    if (storeId) {
        formula = `FIND('${storeId}', ARRAYJOIN({Stores}))`;
    } else {
        formula = `TRUE()`; // Fetch all sessions if no store filter
    }
    const encodedFormula = encodeURIComponent(formula);

    // We need to fetch the "Items with Variations" field to search within the JSON
    const fieldsQuery = [
        'Name',
        'Items with Variations',
        'Stores',
        'Collaborators',
        'LinkedItem'
    ].map(field => `fields%5B%5D=${encodeURIComponent(field)}`).join('&');

    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}?filterByFormula=${encodedFormula}&${fieldsQuery}`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error searching sessions for item:', errorText);
            return null;
        }

        const data = await response.json();

        if (data.records && data.records.length > 0) {
            // Search through each session's Items with Variations for the item ID
            for (const session of data.records) {
                const itemsWithVariations = session.fields['Items with Variations'];
                if (itemsWithVariations) {
                    try {
                        const sessionData = JSON.parse(itemsWithVariations);
                        const lockedInItems = sessionData.lockedInItems || {};
                        const ideasItems = sessionData.ideasItems || {};

                        // Check if itemId is in lockedInItems or ideasItems
                        if (lockedInItems[itemId] || ideasItems[itemId]) {
                            log('API', `Found item ${itemId} in session ${session.id} (${session.fields.Name})`);
                            setMemCachedSession(cacheKey, session);
                            return session;
                        }
                    } catch (e) {
                        console.warn('Could not parse Items with Variations for session:', session.id, e);
                    }
                }
            }
            log('API', `Item ${itemId} not found in any session's plan items`);
            setMemCachedSession(cacheKey, null);
            return null;
        } else {
            setMemCachedSession(cacheKey, null);
            return null;
        }
    } catch (error) {
        console.error("Error fetching sessions containing item:", error);
        return null;
    }
}

// ============================================================================
// PHASE 3: TASK MANAGEMENT API FUNCTIONS
// ============================================================================

/**
 * Task status constants
 */
export const TASK_STATUS = {
    PENDING: 'pending',
    IN_PROGRESS: 'in_progress',
    BLOCKED: 'blocked',
    COMPLETED: 'completed',
    ARCHIVED: 'archived'
};

async function applyTaskMetadata(tasks) {
    const ids = tasks.map(task => task.id).filter(id => /^rec[A-Za-z0-9]{10,20}$/.test(id));
    const itemLinks = new Map();
    for (let offset = 0; offset < ids.length; offset += 80) {
        const params = new URLSearchParams(ids.slice(offset, offset + 80).map(id => ['taskId', id]));
        params.set('includeItemLinks', '1');
        const response = await fetchWithTimeout(`/api/task-archives?${params}`);
        if (!response.ok) throw new Error('Unable to load task metadata');
        const data = await response.json();
        for (const [id, itemId] of Object.entries(data.itemLinks || {})) itemLinks.set(id, itemId);
    }
    // Archived is the task's own Status in Airtable; only plan-only item links come from here.
    return tasks.map(task => {
        const itemId = itemLinks.get(task.id);
        return itemId ? { ...task, fields: { ...task.fields, LinkedItem: [itemId] } } : task;
    });
}

// Airtable returns tasks in pages, including on the client-side filter fallback.
async function appendTaskPages(url, data) {
    if (!Array.isArray(data.records)) throw new Error('Invalid task response');
    let offset = data.offset;
    while (offset) {
        const response = await fetchWithTimeout(`${url}&offset=${encodeURIComponent(offset)}`, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });
        if (!response.ok) throw new Error('Unable to load all tasks');
        const page = await response.json();
        if (!Array.isArray(page.records)) throw new Error('Invalid task response');
        data.records.push(...page.records);
        offset = page.offset;
    }
}

/**
 * Fetch all tasks for a specific project
 * @param {string} projectId - The project/session ID to fetch tasks for
 * @returns {Promise<Array>} - Array of task records
 */
export async function fetchTasks(projectId, { throwOnError = false } = {}) {
    console.log('[API DEBUG] fetchTasks called with projectId:', projectId);

    if (!projectId) {
        console.warn('[API DEBUG] fetchTasks called without projectId, returning empty array');
        log('API', 'fetchTasks called without projectId');
        return [];
    }

    log('API', `Fetching tasks for project: ${projectId}`);

    // Filter tasks by the ProjectId field (linked to Sessions)
    // Uses ARRAYJOIN to convert linked record IDs to searchable text for the server-side filter
    // Falls back to client-side filtering if the server-side filter fails

    // Request fields needed for task display
    // Note: Only request fields that exist in the Airtable Tasks table
    // SourceType, SourceCommentId, LinkedPlanItemId, AffiliatedTaskId are NOT stored in Airtable
    // Comment-to-task linking is tracked client-side via _commentTaskLinks in session data
    const fieldsToFetch = [
        'Name',
        'Description',
        'Status',
        'DueDate',
        'Assignee',
        'ProjectId',
        'ParentTask',
        'Priority',
        'Order',
        'LinkedItem',
        'CreatedTime'
    ];
    const fieldsQuery = fieldsToFetch.map(field => `fields%5B%5D=${encodeURIComponent(field)}`).join('&');

    console.log('[TASK PERSISTENCE DEBUG] fetchTasks fields requested:', fieldsToFetch);

    // Filter server-side using ARRAYJOIN on the linked ProjectId field
    // ARRAYJOIN converts linked record IDs to a comma-separated string we can search with FIND
    const filterFormula = `FIND('${projectId}', ARRAYJOIN({ProjectId}))`;
    const encodedFormula = encodeURIComponent(filterFormula);
    const url = `https://api.airtable.com/v0/${BASE_ID}/${TASKS_TABLE_NAME}?filterByFormula=${encodedFormula}&${fieldsQuery}&sort%5B0%5D%5Bfield%5D=Order&sort%5B0%5D%5Bdirection%5D=asc&sort%5B1%5D%5Bfield%5D=DueDate&sort%5B1%5D%5Bdirection%5D=asc`;

    console.log('[TASK PERSISTENCE DEBUG] Filter formula:', filterFormula);
    console.log('[TASK PERSISTENCE DEBUG] Looking for tasks linked to project:', projectId);
    console.log('[API DEBUG] fetchTasks URL:', url.substring(0, 150) + '...');
    console.log('[API DEBUG] fetchTasks table name:', TASKS_TABLE_NAME);

    try {
        console.log('[API DEBUG] fetchTasks starting fetch request...');
        const fetchStart = performance.now();

        const response = await fetchWithTimeout(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        const fetchEnd = performance.now();
        console.log(`[API DEBUG] fetchTasks fetch completed in ${(fetchEnd - fetchStart).toFixed(2)}ms`);
        console.log('[API DEBUG] fetchTasks response status:', response.status, response.statusText);

        // If the filter failed, fall back to fetching all tasks and filtering client-side
        if (!response.ok) {
            const errorText = await response.text();
            console.log('[TASK PERSISTENCE DEBUG] Server-side filter failed:', errorText);
            console.log('[TASK PERSISTENCE DEBUG] Falling back to client-side filtering...');
            return await fetchTasksWithClientSideFilter(projectId, fieldsQuery, throwOnError);
        }

        const data = await response.json();
        await appendTaskPages(url, data);
        console.log('[API DEBUG] fetchTasks response data:', {
            hasRecords: !!data.records,
            recordCount: data.records?.length ?? 0,
            offset: data.offset
        });

        // Enhanced persistence debugging
        console.log('[TASK PERSISTENCE DEBUG] ========== TASKS FETCHED FROM AIRTABLE ==========');
        console.log('[TASK PERSISTENCE DEBUG] Project ID:', projectId);
        console.log('[TASK PERSISTENCE DEBUG] Total tasks found (server-side filter):', data.records.length);

        if (data.records.length > 0) {
            console.log('[TASK PERSISTENCE DEBUG] Task IDs:', data.records.map(t => t.id));
            console.log('[TASK PERSISTENCE DEBUG] Task names:', data.records.map(t => t.fields?.Name));
            console.log('[TASK PERSISTENCE DEBUG] First task ProjectId value:', data.records[0].fields?.ProjectId);
            console.log('[TASK PERSISTENCE DEBUG] ================================================');
            log('API', `Fetched ${data.records.length} tasks for project ${projectId}`);
            // Tasks land in state after this resolves; re-derive so a plan opened with open
            // tasks shows the right background from the start.
            scheduleAtmosphereRefresh('tasks-loaded');
            return await applyTaskMetadata(data.records);
        }

        // If server-side filter returned 0 results, try client-side filtering
        // This handles the case where ProjectId_Rollup field exists but is empty,
        // or where the field doesn't contain the expected data
        console.log('[TASK PERSISTENCE DEBUG] No tasks found with server filter, trying client-side filter...');
        return await fetchTasksWithClientSideFilter(projectId, fieldsQuery, throwOnError);

    } catch (error) {
        console.error('[API DEBUG] fetchTasks caught error:', error);
        console.log('[TASK PERSISTENCE DEBUG] Falling back to client-side filtering after error...');
        return await fetchTasksWithClientSideFilter(projectId, fieldsQuery, throwOnError);
    }
}

/**
 * Fallback function to fetch all tasks and filter client-side by ProjectId
 * Used when the server-side filter doesn't work (e.g., ProjectId_Rollup field doesn't exist)
 * @param {string} projectId - The project/session ID to filter by
 * @param {string} fieldsQuery - URL query string for fields to fetch
 * @returns {Promise<Array>} - Array of task records for this project
 */
async function fetchTasksWithClientSideFilter(projectId, fieldsQuery, throwOnError = false) {
    console.log('[TASK PERSISTENCE DEBUG] ========== CLIENT-SIDE FILTER ==========');
    console.log('[TASK PERSISTENCE DEBUG] Fetching all tasks and filtering client-side for project:', projectId);

    // Fetch all tasks without a filter (or with a very broad filter)
    // Note: This is less efficient but works without requiring Airtable schema changes
    const url = `https://api.airtable.com/v0/${BASE_ID}/${TASKS_TABLE_NAME}?${fieldsQuery}&sort%5B0%5D%5Bfield%5D=Order&sort%5B0%5D%5Bdirection%5D=asc&sort%5B1%5D%5Bfield%5D=DueDate&sort%5B1%5D%5Bdirection%5D=asc`;

    try {
        const response = await fetchWithTimeout(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('[TASK PERSISTENCE DEBUG] Client-side filter fetch failed:', response.status);
            if (throwOnError) throw new Error('Unable to load tasks');
            return [];
        }

        const data = await response.json();
        await appendTaskPages(url, data);
        console.log('[TASK PERSISTENCE DEBUG] Total tasks in table:', data.records.length);

        // Filter client-side by checking if ProjectId array contains the target projectId
        // The API returns linked records as arrays of record IDs
        const filteredTasks = data.records.filter(task => {
            const taskProjectIds = task.fields?.ProjectId;
            if (!taskProjectIds || !Array.isArray(taskProjectIds)) {
                return false;
            }
            return taskProjectIds.includes(projectId);
        });

        console.log('[TASK PERSISTENCE DEBUG] Tasks matching project (client-side):', filteredTasks.length);
        if (filteredTasks.length > 0) {
            console.log('[TASK PERSISTENCE DEBUG] Matched task IDs:', filteredTasks.map(t => t.id));
            console.log('[TASK PERSISTENCE DEBUG] Matched task names:', filteredTasks.map(t => t.fields?.Name));
        }

        // Log sample of all tasks for debugging if no matches found
        if (filteredTasks.length === 0 && data.records.length > 0) {
            console.log('[TASK PERSISTENCE DEBUG] No matching tasks found. Target projectId:', projectId);
            console.log('[TASK PERSISTENCE DEBUG] Sample of first 5 tasks with their ProjectId values:');
            data.records.slice(0, 5).forEach((task, index) => {
                console.log(`[TASK PERSISTENCE DEBUG] Task ${index + 1}: "${task.fields?.Name}" | ProjectId:`, task.fields?.ProjectId, '| type:', Array.isArray(task.fields?.ProjectId) ? 'array' : typeof task.fields?.ProjectId);
            });
        }

        console.log('[TASK PERSISTENCE DEBUG] ================================================');
        log('API', `Fetched ${filteredTasks.length} tasks for project ${projectId} (client-side filter)`);
        scheduleAtmosphereRefresh('tasks-loaded');
        return await applyTaskMetadata(filteredTasks);

    } catch (error) {
        console.error('[TASK PERSISTENCE DEBUG] Client-side filter error:', error);
        if (throwOnError) throw error;
        return [];
    }
}

/**
 * Create a new task
 * @param {string} projectId - The project/session ID to link the task to
 * @param {Object} taskData - Task data: { Name, Description, Status, DueDate, Assignee, ParentTask, Priority }
 * @returns {Promise<Object|null>} - The created task record or null if failed
 */
const TASK_STATUS_WORDS = { pending: 'pending', in_progress: 'in progress', blocked: 'blocked', completed: 'complete' };

function taskHistoryName(task) {
    return String(task?.fields?.Name || 'Untitled task').slice(0, 80);
}

// Task changes live outside the plan's saved data, so they report to Plan History directly.
function recordTaskHistory(sessionId, text, task) {
    if (!sessionId || !text) return;
    const itemId = task?.fields?.LinkedItem?.[0];
    const change = itemId ? { type: 'task', text, itemId } : { type: 'task', text };
    try {
        window.dispatchEvent(new CustomEvent('plan-saved', { detail: { sessionId, changes: [change], merged: false, source: 'task' } }));
    } catch (e) { /* non-browser */ }
}

export async function createTask(projectId, taskData) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('add tasks')) return null; // view-only for signed-out visitors
    if (!projectId) {
        console.error('createTask called without projectId');
        return null;
    }

    if (!taskData.Name) {
        console.error('createTask called without Name');
        return null;
    }

    log('API', `Creating task for project: ${projectId}`, taskData);

    const url = `https://api.airtable.com/v0/${BASE_ID}/${TASKS_TABLE_NAME}`;

    // Prepare the fields for creation
    const fields = {
        Name: taskData.Name,
        Status: taskData.Status || TASK_STATUS.PENDING,
        ProjectId: [projectId], // Link to the project (Sessions table)
    };

    // Add optional fields if provided
    if (taskData.Description) {
        fields.Description = taskData.Description;
    }
    if (taskData.DueDate) {
        fields.DueDate = taskData.DueDate;
    }
    if (taskData.Assignee) {
        fields.Assignee = taskData.Assignee;
    }
    if (taskData.ParentTask) {
        fields.ParentTask = [taskData.ParentTask]; // Link to parent task
    }
    if (taskData.Priority) {
        fields.Priority = taskData.Priority;
    }
    if (taskData.Order !== undefined) {
        fields.Order = taskData.Order;
    }
    const rawLinkedItem = Array.isArray(taskData.LinkedItem) ? taskData.LinkedItem[0] : taskData.LinkedItem;
    if (typeof rawLinkedItem === 'string' && (rawLinkedItem.startsWith('rec') || planOnlyTaskItemId.test(rawLinkedItem))) {
        fields.LinkedItem = [rawLinkedItem];
    }
    // Note: SourceCommentId tracking is handled client-side only
    // The Tasks table in Airtable does not have this field

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields })
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error creating task:', errorText);
            throw new Error('Failed to create task in Airtable.');
        }

        const data = await response.json();
        console.log('[TASK PERSISTENCE DEBUG] Task created with fields:', JSON.stringify(data.fields, null, 2));
        console.log('[TASK PERSISTENCE DEBUG] Task ProjectId:', data.fields?.ProjectId);
        log('API', `Created task: ${data.id}`);
        // Publish saved tasks before returning so every creation path refreshes task views.
        upsertProjectTask(data, projectId);
        announceLive({ type: 'task', task: data });
        scheduleAtmosphereRefresh('task-created');
        recordTaskHistory(projectId, `Added the task “${taskHistoryName(data)}”`, data);
        return data;
    } catch (error) {
        console.error("Error creating task:", error);
        return null;
    }
}

/**
 * Update an existing task
 * @param {string} taskId - The task record ID to update
 * @param {Object} taskData - Task data to update: { Name, Description, Status, DueDate, Assignee, Priority }
 * @returns {Promise<Object|null>} - The updated task record or null if failed
 */
export async function updateTask(taskId, taskData) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('change tasks')) return null; // view-only for signed-out visitors
    if (!taskId) {
        console.error('updateTask called without taskId');
        return null;
    }

    log('API', `Updating task: ${taskId}`, taskData);

    const url = `https://api.airtable.com/v0/${BASE_ID}/${TASKS_TABLE_NAME}/${taskId}`;

    // Prepare the fields for update (only include fields that are provided)
    const fields = {};

    if (taskData.Name !== undefined) {
        fields.Name = taskData.Name;
    }
    if (taskData.Description !== undefined) {
        fields.Description = taskData.Description;
    }
    const previousTask = state.tasks.all.get(taskId);
    // Archived is a regular Status on the task, so every deploy sees the same thing.
    if (taskData.Status !== undefined) {
        fields.Status = taskData.Status;
    }
    if (taskData.DueDate !== undefined) {
        fields.DueDate = taskData.DueDate || null;
    }
    if (taskData.Assignee !== undefined) {
        fields.Assignee = taskData.Assignee || null;
    }
    if (taskData.ParentTask !== undefined) {
        fields.ParentTask = taskData.ParentTask ? [taskData.ParentTask] : null;
    }
    if (taskData.Priority !== undefined) {
        fields.Priority = taskData.Priority || null;
    }
    if (taskData.Order !== undefined) {
        fields.Order = taskData.Order;
    }
    const rawUpdateLinkedItem = Array.isArray(taskData.LinkedItem) ? taskData.LinkedItem[0] : taskData.LinkedItem;
    if (taskData.LinkedItem === null || rawUpdateLinkedItem === null) {
        fields.LinkedItem = [];
    } else if (typeof rawUpdateLinkedItem === 'string' && (rawUpdateLinkedItem.startsWith('rec') || planOnlyTaskItemId.test(rawUpdateLinkedItem))) {
        fields.LinkedItem = [rawUpdateLinkedItem];
    }

    try {
        const response = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields })
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error updating task:', errorText);
            throw new Error('Failed to update task in Airtable.');
        }

        const data = await response.json();
        log('API', `Updated task: ${data.id}`);
        upsertProjectTask(data);
        announceLive({ type: 'task', task: data });
        scheduleAtmosphereRefresh('task-updated');
        const previousStatus = previousTask?.fields?.Status || 'pending';
        const nextStatus = data.fields?.Status || 'pending';
        recordTaskHistory(
            data.fields?.ProjectId?.[0] || state.session?.id,
            previousStatus !== nextStatus
                ? `Marked the task “${taskHistoryName(data)}” ${TASK_STATUS_WORDS[nextStatus] || nextStatus}`
                : `Updated the task “${taskHistoryName(data)}”`,
            data
        );
        return data;
    } catch (error) {
        console.error("Error updating task:", error);
        return null;
    }
}

async function taskMoveRequest(url, options = {}) {
    const token = localStorage.getItem('jwt');
    if (!token) throw new Error('Sign in to move tasks.');
    const response = await fetch(url, {
        ...options,
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' }
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || 'Task move is unavailable. Please try again.');
    return data;
}

export async function fetchTaskMoveDestinations(sourcePlanId) {
    const data = await taskMoveRequest(`/api/task-move?${new URLSearchParams({ sourcePlanId })}`);
    return data.plans;
}

export function previewTaskMoveAssignments(taskId, sourcePlanId, destinationPlanId) {
    return taskMoveRequest('/api/task-move', {
        method: 'POST', body: JSON.stringify({ taskId, sourcePlanId, destinationPlanId, previewAssignments: true })
    });
}

export async function moveTaskToPlan(taskId, sourcePlanId, destinationPlanId, assignmentChoice, assignmentPreview) {
    const wasArchived = state.tasks.all.get(taskId)?.fields?.Status === 'archived';
    const links = state.session.id === sourcePlanId ? state.eventDetails.combined.get('_commentTaskLinks') || {} : {};
    const knownMessageIds = Object.keys(links).filter(messageId => links[messageId] === taskId);
    const { task, movedMessageIds } = await taskMoveRequest('/api/task-move', {
        method: 'POST', body: JSON.stringify({ taskId, sourcePlanId, destinationPlanId, knownMessageIds, assignmentChoice, assignmentPreview })
    });
    if (wasArchived) task.fields.Status = 'archived';
    rehomeProjectTask(task, sourcePlanId, destinationPlanId);
    if (movedMessageIds?.length && state.session.id === sourcePlanId) {
        window.dispatchEvent(new CustomEvent('task-conversation-moved', { detail: { movedMessageIds } }));
        window.dispatchEvent(new CustomEvent('plan-chat-activity'));
    }
    announceLive({ type: 'refresh', sessionId: sourcePlanId });
    scheduleAtmosphereRefresh('task-moved');
    recordTaskHistory(sourcePlanId, `Moved the task “${taskHistoryName(task)}” to another plan`, task);
    recordTaskHistory(destinationPlanId, `Moved the task “${taskHistoryName(task)}” into this plan`, task);
    return task;
}

/** What moving an item to another plan would take with it, and who would be invited. */
export function previewItemMove(itemId, sourcePlanId, destinationPlanId) {
    return taskMoveRequest('/api/item-move', {
        method: 'POST', body: JSON.stringify({ itemId, sourcePlanId, destinationPlanId, preview: true })
    });
}

/**
 * Move a plan item, with all of its chats and tasks, to another plan.
 * Saves this device's pending plan edits first so they can't bring the item back.
 */
export async function moveItemToPlan(itemId, sourcePlanId, destinationPlanId, assignmentPreview, itemName) {
    if (state.session.id === sourcePlanId && ['MODIFIED', 'SAVING'].includes(state.ui.saveState)) {
        await saveSessionToAirtable();
    }
    const result = await taskMoveRequest('/api/item-move', {
        method: 'POST', body: JSON.stringify({ itemId, sourcePlanId, destinationPlanId, assignmentPreview, itemName })
    });
    for (const taskId of result.movedTaskIds || []) {
        const task = state.tasks.all.get(taskId);
        if (task) rehomeProjectTask({ ...task, fields: { ...task.fields, ProjectId: [destinationPlanId] } }, sourcePlanId, destinationPlanId);
    }
    if (state.session.id === sourcePlanId) {
        if (result.movedMessageIds?.length) {
            window.dispatchEvent(new CustomEvent('task-conversation-moved', { detail: { movedMessageIds: result.movedMessageIds } }));
            window.dispatchEvent(new CustomEvent('plan-chat-activity'));
        }
        await refreshSessionFromRemote({ force: true, reason: 'item-moved' });
    }
    announceLive({ type: 'refresh', sessionId: sourcePlanId });
    scheduleAtmosphereRefresh('item-moved');
    return result;
}

/**
 * Delete a task
 * @param {string} taskId - The task record ID to delete
 * @returns {Promise<boolean>} - True if deleted successfully, false otherwise
 */
export async function deleteTask(taskId) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('delete tasks')) return false; // view-only for signed-out visitors
    if (!taskId) {
        console.error('deleteTask called without taskId');
        return false;
    }

    log('API', `Deleting task: ${taskId}`);

    const url = `https://api.airtable.com/v0/${BASE_ID}/${TASKS_TABLE_NAME}/${taskId}`;

    try {
        const response = await fetch(url, {
            method: 'DELETE',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`
            }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error deleting task:', errorText);
            throw new Error('Failed to delete task in Airtable.');
        }

        log('API', `Deleted task: ${taskId}`);
        const deletedTask = state.tasks.all.get(taskId);
        removeProjectTask(taskId);
        announceLive({ type: 'task-deleted', id: taskId });
        recordTaskHistory(deletedTask?.fields?.ProjectId?.[0] || state.session?.id,
            deletedTask ? `Deleted the task “${taskHistoryName(deletedTask)}”` : 'Deleted a task', deletedTask);
        scheduleAtmosphereRefresh('task-deleted');
        return true;
    } catch (error) {
        console.error("Error deleting task:", error);
        return false;
    }
}

/**
 * Update task order for drag-and-drop reordering
 * Uses batch update to efficiently update multiple task orders
 * @param {Array} taskOrders - Array of { taskId, order } objects
 * @returns {Promise<boolean>} - True if all updates succeeded, false otherwise
 */
export async function updateTaskOrder(taskOrders) {
    if (typeof blockIfReadOnly === 'function' && blockIfReadOnly('reorder tasks')) return false; // view-only for signed-out visitors
    if (!taskOrders || taskOrders.length === 0) {
        log('API', 'updateTaskOrder called with empty array');
        return true;
    }

    log('API', `Updating order for ${taskOrders.length} tasks`);

    // Airtable batch update supports up to 10 records at a time
    const batchSize = 10;
    const batches = [];

    for (let i = 0; i < taskOrders.length; i += batchSize) {
        batches.push(taskOrders.slice(i, i + batchSize));
    }

    const url = `https://api.airtable.com/v0/${BASE_ID}/${TASKS_TABLE_NAME}`;

    try {
        for (const batch of batches) {
            const records = batch.map(({ taskId, order }) => ({
                id: taskId,
                fields: { Order: order }
            }));

            const response = await fetch(url, {
                method: 'PATCH',
                headers: {
                    'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ records })
            });

            if (!response.ok) {
                const errorText = await response.text();
                console.error('Airtable Error updating task orders:', errorText);
                throw new Error('Failed to update task orders in Airtable.');
            }
        }

        announceLive({ type: 'refresh' });
        log('API', `Successfully updated order for ${taskOrders.length} tasks`);
        return true;
    } catch (error) {
        console.error("Error updating task orders:", error);
        return false;
    }
}

// =============================================================================
// PHASE 4: PERMISSIONS & SECURITY
// =============================================================================

const COLLABORATOR_PERMISSIONS_TABLE_NAME = 'Collaborator_Permissions';

/**
 * Permission role constants
 */
export const PERMISSION_ROLES = {
    OWNER: 'owner',
    EDITOR: 'editor',
    VIEWER: 'viewer'
};

/**
 * Fetch user's role/permission for a specific project
 * Queries the Collaborator_Permissions table first, then falls back to legacy Collaborators field
 *
 * @param {string} projectId - The project/session ID
 * @param {string} userId - The user ID to check permissions for
 * @returns {Promise<Object>} - { role: string, permissionRecord: Object|null }
 */
export async function fetchUserRole(projectId, userId) {
    console.log('[API DEBUG] fetchUserRole called with:', { projectId, userId });

    if (!projectId || !userId) {
        console.warn('[API DEBUG] fetchUserRole missing parameters:', { projectId, userId });
        log('API', 'fetchUserRole called without projectId or userId');
        return { role: null, permissionRecord: null };
    }

    log('API', `Fetching user role for project: ${projectId}, user: ${userId}`);

    try {
        // First, try to fetch from Collaborator_Permissions table
        const formula = `AND(FIND('${projectId}', ARRAYJOIN({ProjectId})), FIND('${userId}', ARRAYJOIN({UserId})))`;
        const encodedFormula = encodeURIComponent(formula);
        const url = `https://api.airtable.com/v0/${BASE_ID}/${COLLABORATOR_PERMISSIONS_TABLE_NAME}?filterByFormula=${encodedFormula}&maxRecords=1`;

        console.log('[API DEBUG] fetchUserRole fetching from Collaborator_Permissions...');
        console.log('[API DEBUG] fetchUserRole table name:', COLLABORATOR_PERMISSIONS_TABLE_NAME);
        const fetchStart = performance.now();

        const response = await fetchWithTimeout(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        const fetchEnd = performance.now();
        console.log(`[API DEBUG] fetchUserRole fetch completed in ${(fetchEnd - fetchStart).toFixed(2)}ms`);
        console.log('[API DEBUG] fetchUserRole response status:', response.status, response.statusText);

        if (response.ok) {
            const data = await response.json();
            console.log('[API DEBUG] fetchUserRole response data:', {
                hasRecords: !!data.records,
                recordCount: data.records?.length ?? 0
            });

            if (data.records && data.records.length > 0) {
                const permRecord = data.records[0];
                const role = (permRecord.fields.Role || PERMISSION_ROLES.EDITOR).toLowerCase();
                console.log('[API DEBUG] fetchUserRole found permission record:', { role, permRecordId: permRecord.id });
                log('API', `Found permission record for user ${userId}: role = ${role}`);
                return { role, permissionRecord: permRecord };
            }
        } else {
            const errorText = await response.text();
            console.warn('[API DEBUG] fetchUserRole Collaborator_Permissions table error:', response.status, errorText);
        }

        // Fallback: Check legacy Collaborators field and ownership
        console.log('[API DEBUG] fetchUserRole no permission record found, falling back to legacy check');
        log('API', `No permission record found, falling back to legacy check`);
        return await fetchLegacyUserRole(projectId, userId);

    } catch (error) {
        console.error('[API DEBUG] fetchUserRole caught error:', error);
        console.error('[API DEBUG] fetchUserRole error stack:', error?.stack);
        console.error("Error fetching user role:", error);
        // On error, fall back to legacy check
        console.log('[API DEBUG] fetchUserRole falling back to legacy check after error');
        return await fetchLegacyUserRole(projectId, userId);
    }
}

/**
 * Legacy fallback to determine user role from Collaborators field and ownership
 * @param {string} projectId - The project/session ID
 * @param {string} userId - The user ID
 * @returns {Promise<Object>} - { role: string, permissionRecord: null }
 */
async function fetchLegacyUserRole(projectId, userId) {
    console.log('[API DEBUG] fetchLegacyUserRole called with:', { projectId, userId });

    try {
        const sessionUrl = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${projectId}`;
        console.log('[API DEBUG] fetchLegacyUserRole fetching session...');
        const fetchStart = performance.now();

        const response = await fetchWithTimeout(sessionUrl, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        const fetchEnd = performance.now();
        console.log(`[API DEBUG] fetchLegacyUserRole fetch completed in ${(fetchEnd - fetchStart).toFixed(2)}ms`);
        console.log('[API DEBUG] fetchLegacyUserRole response status:', response.status, response.statusText);

        if (!response.ok) {
            console.warn('[API DEBUG] fetchLegacyUserRole could not fetch session:', response.status);
            log('API', `Could not fetch session ${projectId} for legacy role check`);
            return { role: null, permissionRecord: null };
        }

        const session = await response.json();
        console.log('[API DEBUG] fetchLegacyUserRole session fields:', {
            hasCollaborators: !!session.fields.Collaborators,
            collaboratorsCount: session.fields.Collaborators?.length ?? 0,
            hasStores: !!session.fields.Stores
        });

        const collaborators = session.fields.Collaborators || [];
        const storeIds = session.fields.Stores || [];

        // Check if user is a collaborator
        const isCollaborator = collaborators.includes(userId);
        console.log('[API DEBUG] fetchLegacyUserRole isCollaborator:', isCollaborator);

        // Check if user owns the store linked to this session
        const isStoreOwner = state.session.user.isOwner;
        const ownedStoreId = state.session.user.ownedStoreId;
        const isOwnerOfSessionStore = isStoreOwner && ownedStoreId && storeIds.includes(ownedStoreId);
        console.log('[API DEBUG] fetchLegacyUserRole ownership check:', { isStoreOwner, ownedStoreId, isOwnerOfSessionStore });

        // Check if user was the first collaborator (original creator/owner)
        const isFirstCollaborator = collaborators.length > 0 && collaborators[0] === userId;
        console.log('[API DEBUG] fetchLegacyUserRole isFirstCollaborator:', isFirstCollaborator);

        if (isOwnerOfSessionStore || isFirstCollaborator) {
            console.log('[API DEBUG] fetchLegacyUserRole determined role: owner');
            log('API', `User ${userId} is owner of project ${projectId} (legacy)`);
            return { role: PERMISSION_ROLES.OWNER, permissionRecord: null };
        } else if (isCollaborator) {
            console.log('[API DEBUG] fetchLegacyUserRole determined role: editor');
            log('API', `User ${userId} is editor of project ${projectId} (legacy)`);
            return { role: PERMISSION_ROLES.EDITOR, permissionRecord: null };
        } else {
            console.log('[API DEBUG] fetchLegacyUserRole determined role: null (no access)');
            log('API', `User ${userId} has no access to project ${projectId}`);
            return { role: null, permissionRecord: null };
        }
    } catch (error) {
        console.error('[API DEBUG] fetchLegacyUserRole caught error:', error);
        console.error('[API DEBUG] fetchLegacyUserRole error stack:', error?.stack);
        console.error("Error in fetchLegacyUserRole:", error);
        return { role: null, permissionRecord: null };
    }
}

/**
 * Create a permission record in Collaborator_Permissions table
 * @param {string} projectId - The project/session ID
 * @param {string} userId - The user ID to grant permission to
 * @param {string} role - The role to assign (owner, editor, viewer)
 * @returns {Promise<Object|null>} - The created permission record or null
 */
export async function createPermissionRecord(projectId, userId, role = PERMISSION_ROLES.EDITOR) {
    if (!projectId || !userId) {
        console.error('createPermissionRecord called without projectId or userId');
        return null;
    }

    log('API', `Creating permission record: project=${projectId}, user=${userId}, role=${role}`);

    const url = `https://api.airtable.com/v0/${BASE_ID}/${COLLABORATOR_PERMISSIONS_TABLE_NAME}`;

    const fields = {
        ProjectId: [projectId],
        UserId: [userId],
        Role: role.charAt(0).toUpperCase() + role.slice(1).toLowerCase() // Capitalize: "Editor"
    };

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields })
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error creating permission record:', errorText);
            throw new Error('Failed to create permission record in Airtable.');
        }

        const data = await response.json();
        log('API', `Created permission record: ${data.id}`);
        return data;
    } catch (error) {
        console.error("Error creating permission record:", error);
        return null;
    }
}

/**
 * Update a permission record's role
 * @param {string} permissionId - The permission record ID
 * @param {string} newRole - The new role to assign
 * @returns {Promise<Object|null>} - The updated permission record or null
 */
export async function updatePermissionRole(permissionId, newRole) {
    if (!permissionId || !newRole) {
        console.error('updatePermissionRole called without permissionId or newRole');
        return null;
    }

    log('API', `Updating permission ${permissionId} to role: ${newRole}`);

    const url = `https://api.airtable.com/v0/${BASE_ID}/${COLLABORATOR_PERMISSIONS_TABLE_NAME}/${permissionId}`;

    const fields = {
        Role: newRole.charAt(0).toUpperCase() + newRole.slice(1).toLowerCase()
    };

    try {
        const response = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields })
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error updating permission record:', errorText);
            throw new Error('Failed to update permission record in Airtable.');
        }

        const data = await response.json();
        log('API', `Updated permission record: ${data.id}`);
        return data;
    } catch (error) {
        console.error("Error updating permission record:", error);
        return null;
    }
}

/**
 * Delete a permission record
 * @param {string} permissionId - The permission record ID to delete
 * @returns {Promise<boolean>} - True if deleted successfully
 */
export async function deletePermissionRecord(permissionId) {
    if (!permissionId) {
        console.error('deletePermissionRecord called without permissionId');
        return false;
    }

    log('API', `Deleting permission record: ${permissionId}`);

    const url = `https://api.airtable.com/v0/${BASE_ID}/${COLLABORATOR_PERMISSIONS_TABLE_NAME}/${permissionId}`;

    try {
        const response = await fetch(url, {
            method: 'DELETE',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`
            }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error deleting permission record:', errorText);
            throw new Error('Failed to delete permission record in Airtable.');
        }

        log('API', `Deleted permission record: ${permissionId}`);
        return true;
    } catch (error) {
        console.error("Error deleting permission record:", error);
        return false;
    }
}

/**
 * Fetch all permission records for a project (for managing collaborators)
 * @param {string} projectId - The project/session ID
 * @returns {Promise<Array>} - Array of permission records
 */
export async function fetchProjectPermissions(projectId) {
    if (!projectId) {
        log('API', 'fetchProjectPermissions called without projectId');
        return [];
    }

    log('API', `Fetching all permissions for project: ${projectId}`);

    try {
        const formula = `FIND('${projectId}', ARRAYJOIN({ProjectId}))`;
        const encodedFormula = encodeURIComponent(formula);
        const url = `https://api.airtable.com/v0/${BASE_ID}/${COLLABORATOR_PERMISSIONS_TABLE_NAME}?filterByFormula=${encodedFormula}`;

        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error fetching project permissions:', errorText);
            return [];
        }

        const data = await response.json();
        log('API', `Fetched ${data.records.length} permission records for project ${projectId}`);
        return data.records;
    } catch (error) {
        console.error("Error fetching project permissions:", error);
        return [];
    }
}

/**
 * Invite a user to a session with a specific role
 * Creates a permission record and adds user to legacy Collaborators field for backwards compatibility
 *
 * @param {string} sessionId - The session/project ID
 * @param {string} userId - The user ID to invite
 * @param {string} role - The role to assign (owner, editor, viewer)
 * @returns {Promise<Object|null>} - The created permission record or null
 */
export async function inviteUserToSession(sessionId, userId, role = PERMISSION_ROLES.EDITOR) {
    if (!sessionId || !userId) {
        console.error('inviteUserToSession called without sessionId or userId');
        return null;
    }

    log('API', `Inviting user ${userId} to session ${sessionId} with role: ${role}`);

    try {
        // 1. Create permission record in Collaborator_Permissions table
        const permRecord = await createPermissionRecord(sessionId, userId, role);

        // 2. Also add to legacy Collaborators field for backwards compatibility
        const sessionUrl = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
        const sessionResponse = await fetch(sessionUrl, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (sessionResponse.ok) {
            const session = await sessionResponse.json();
            const currentCollaborators = session.fields.Collaborators || [];

            if (!currentCollaborators.includes(userId)) {
                const updatedCollaborators = [...currentCollaborators, userId];
                await fetch(sessionUrl, {
                    method: 'PATCH',
                    headers: {
                        'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        fields: { Collaborators: updatedCollaborators }
                    })
                });
                log('API', `Added user ${userId} to session ${sessionId} collaborators`);
            }
        }

        return permRecord;
    } catch (error) {
        console.error("Error inviting user to session:", error);
        return null;
    }
}

/**
 * Helper function to check if user can edit (owner or editor)
 * @param {string} role - The user's role
 * @returns {boolean} - True if user can edit
 */
export function canEdit(role) {
    return role === PERMISSION_ROLES.OWNER || role === PERMISSION_ROLES.EDITOR;
}

/**
 * Helper function to check if user is owner
 * @param {string} role - The user's role
 * @returns {boolean} - True if user is owner
 */
export function isOwner(role) {
    return role === PERMISSION_ROLES.OWNER;
}

/**
 * Helper function to check if user is viewer (read-only)
 * @param {string} role - The user's role
 * @returns {boolean} - True if user is viewer
 */
export function isViewer(role) {
    return role === PERMISSION_ROLES.VIEWER;
}

// ==============================================
// SESSION MANAGEMENT (Archive, Delete, List)
// ==============================================

/**
 * Fetches all sessions for the current user
 * @param {string} userId - The user ID
 * @param {string} storeId - Optional store ID to filter by
 * @returns {Promise<Array>} Array of session records
 */
export async function fetchUserSessions(userId, storeId = null) {
    if (!userId) {
        log('API', 'Cannot fetch user sessions - no user ID provided');
        return [];
    }

    // Build formula to get sessions where user is a collaborator
    let formula = `FIND("${userId}", ARRAYJOIN({Collaborators}, ","))`;

    // Optionally filter by store
    if (storeId) {
        formula = `AND(${formula}, FIND("${storeId}", ARRAYJOIN({Stores}, ",")))`;
    }

    // Exclude archived sessions by default (if Archived field exists)
    formula = `AND(${formula}, OR({Archived} = FALSE(), {Archived} = BLANK()))`;

    const encodedFormula = encodeURIComponent(formula);

    // Fields to fetch for display
    const fieldsQuery = [
        'Name',
        'Date',
        'Goals',
        'Items with Variations',
        'Stores',
        'Collaborators',
        'Archived',
        'LinkedItem',
        'LinkedPackage'
    ].map(field => `fields%5B%5D=${encodeURIComponent(field)}`).join('&');

    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}?filterByFormula=${encodedFormula}&${fieldsQuery}`;

    try {
        const response = await fetch(url, {
            headers: { 'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}` }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error fetching user sessions:', errorText);
            throw new Error('Failed to fetch user sessions');
        }

        const data = await response.json();

        // Sort by creation time, newest first
        data.records.sort((a, b) => new Date(b.createdTime) - new Date(a.createdTime));

        log('API', `Fetched ${data.records.length} sessions for user ${userId}`);
        return data.records;
    } catch (error) {
        console.error('Error fetching user sessions:', error);
        return [];
    }
}

/**
 * Archives a session (soft delete)
 * @param {string} sessionId - The session ID to archive
 * @returns {Promise<boolean>} True if successful
 */
export async function archiveSession(sessionId) {
    if (!sessionId) {
        log('API', 'Cannot archive session - no session ID provided');
        return false;
    }

    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;

    try {
        const response = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                fields: { Archived: true }
            })
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error archiving session:', errorText);
            throw new Error('Failed to archive session');
        }

        log('API', `Successfully archived session ${sessionId}`);
        return true;
    } catch (error) {
        console.error('Error archiving session:', error);
        return false;
    }
}

/**
 * Archives or restores a plan for everyone (Airtable "Archived" checkbox).
 * @param {string} sessionId
 * @param {boolean} archived - true to archive, false to restore
 * @returns {Promise<boolean>} True if successful
 */
export async function setSessionArchived(sessionId, archived) {
    if (!sessionId) return false;
    if (archived) return archiveSession(sessionId);
    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
    try {
        const response = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields: { Archived: false } })
        });
        if (!response.ok) {
            console.error('Airtable Error restoring session:', await response.text());
            return false;
        }
        log('API', `Restored archived session ${sessionId}`);
        return true;
    } catch (error) {
        console.error('Error restoring session:', error);
        return false;
    }
}

/**
 * Removes a person from a plan's collaborators ("Leave Plan"). They are also recorded in
 * the plan's leftCollaborators list so other collaborators' saves don't add them back.
 * @param {string} sessionId
 * @param {string} userId
 * @returns {Promise<boolean>} True if successful
 */
export async function leaveSession(sessionId, userId) {
    if (!sessionId || !userId) return false;
    try {
        const latest = await fetchLatestSessionRecord(sessionId);
        if (!latest) return false;
        let data = {};
        try { data = JSON.parse(latest.fields?.['Items with Variations'] || '{}') || {}; } catch (e) { data = {}; }
        const left = Array.isArray(data.leftCollaborators) ? data.leftCollaborators : [];
        if (!left.includes(userId)) left.push(userId);
        data.leftCollaborators = left;

        const collaborators = (latest.fields?.Collaborators || []).filter(id => id !== userId);
        const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
        const response = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                fields: {
                    Collaborators: collaborators,
                    'Items with Variations': JSON.stringify(data, null, 2)
                }
            })
        });
        if (!response.ok) {
            console.error('Airtable Error leaving session:', await response.text());
            return false;
        }
        log('API', `User ${userId} left session ${sessionId}`);
        return true;
    } catch (error) {
        console.error('Error leaving session:', error);
        return false;
    }
}

/**
 * Checks whether the specified user (or the current user by default) is a plan owner.
 * Owners include the creator, users in planActivity.owners, and store owners for linked stores.
 * @param {string} [userId]
 * @returns {boolean}
 */
export function isCurrentPlanOwner(userId = state.session?.user?.id) {
    if (!userId) return false;
    const s = state.session || {};
    const creatorId = s.planActivity?.createdBy || (s.loadedCollaborators || [])[0] || null;
    if (creatorId && creatorId === userId) return true;
    const owners = Array.isArray(s.planActivity?.owners) ? s.planActivity.owners : [];
    if (owners.includes(userId)) return true;
    if (s.user?.isOwner && s.user?.ownedStoreId && s.storeId && s.user.ownedStoreId === s.storeId && userId === s.user?.id) return true;
    return false;
}

/**
 * Removes a collaborator from a plan. Must be called by a plan owner or the user leaving.
 * Removes them from Collaborators in Airtable, adds to leftCollaborators, cleans up local state,
 * cleans up planActivity.owners, and removes any Collaborator_Permissions record.
 * @param {string} sessionId
 * @param {string} userId
 * @returns {Promise<boolean>}
 */
export async function removeCollaboratorFromSession(sessionId, userId) {
    if (!sessionId || !userId) return false;
    try {
        // 1. Guest / unauthenticated collaborator
        if (!userId.startsWith('rec')) {
            if (state.session?.userProfiles instanceof Map) {
                state.session.userProfiles.delete(userId);
            }
            if (typeof triggerSave === 'function') {
                await triggerSave();
            }
            return true;
        }

        // 2. Authenticated collaborator: update in-memory state
        if (state.session?.loadedCollaborators) {
            state.session.loadedCollaborators = state.session.loadedCollaborators.filter(id => id !== userId);
        }
        if (state.session?.userProfiles instanceof Map) {
            state.session.userProfiles.delete(userId);
        }
        state.session.leftCollaborators = Array.isArray(state.session.leftCollaborators)
            ? [...state.session.leftCollaborators]
            : [];
        if (!state.session.leftCollaborators.includes(userId)) {
            state.session.leftCollaborators.push(userId);
        }
        if (Array.isArray(state.session?.planActivity?.owners)) {
            state.session.planActivity.owners = state.session.planActivity.owners.filter(id => id !== userId);
        }

        // 3. Remove permission record in Airtable if any exists
        try {
            const permissions = await fetchProjectPermissions(sessionId);
            for (const perm of permissions) {
                if (perm.fields?.UserId?.includes(userId)) {
                    await deletePermissionRecord(perm.id);
                }
            }
        } catch (permErr) {
            console.warn('[API] Could not clean up permission record on collaborator remove:', permErr);
        }

        // 4. Update session record in Airtable
        const latest = await fetchLatestSessionRecord(sessionId);
        if (latest) {
            let data = {};
            try { data = JSON.parse(latest.fields?.['Items with Variations'] || '{}') || {}; } catch (e) { data = {}; }
            const left = Array.isArray(data.leftCollaborators) ? data.leftCollaborators : [];
            if (!left.includes(userId)) left.push(userId);
            data.leftCollaborators = left;
            if (data.planActivity && Array.isArray(data.planActivity.owners)) {
                data.planActivity.owners = data.planActivity.owners.filter(id => id !== userId);
            }
            const collaborators = (latest.fields?.Collaborators || []).filter(id => id !== userId);

            const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
            const response = await fetch(url, {
                method: 'PATCH',
                headers: {
                    'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    fields: {
                        Collaborators: collaborators,
                        'Items with Variations': JSON.stringify(data, null, 2)
                    }
                })
            });
            if (!response.ok) {
                console.error('[API] Airtable error removing collaborator:', await response.text());
                return false;
            }
        } else if (typeof triggerSave === 'function') {
            await triggerSave();
        }

        log('API', `Removed collaborator ${userId} from session ${sessionId}`);
        return true;
    } catch (error) {
        console.error('[API] Error removing collaborator from session:', error);
        return false;
    }
}

/**
 * Adds an authenticated collaborator as a co-owner of the plan.
 * @param {string} sessionId
 * @param {string} userId
 * @returns {Promise<boolean>}
 */
export async function addPlanOwner(sessionId, userId) {
    if (!sessionId || !userId || !userId.startsWith('rec')) return false;
    try {
        state.session.planActivity ??= {};
        const owners = Array.isArray(state.session.planActivity.owners)
            ? [...state.session.planActivity.owners]
            : [];
        if (!owners.includes(userId)) {
            owners.push(userId);
            state.session.planActivity.owners = owners;
        }

        // Create or update permission record in Airtable
        try {
            const permissions = await fetchProjectPermissions(sessionId);
            const userPerm = permissions.find(p => p.fields?.UserId?.includes(userId));
            if (userPerm) {
                await updatePermissionRole(userPerm.id, PERMISSION_ROLES.OWNER);
            } else {
                await createPermissionRecord(sessionId, userId, PERMISSION_ROLES.OWNER);
            }
        } catch (permErr) {
            console.warn('[API] Could not update permission record for owner:', permErr);
        }

        if (typeof triggerSave === 'function') {
            await triggerSave();
        }
        log('API', `Added ${userId} as co-owner on session ${sessionId}`);
        return true;
    } catch (error) {
        console.error('[API] Error adding plan owner:', error);
        return false;
    }
}

/**
 * Removes owner status from an authenticated co-owner (demoting to editor).
 * @param {string} sessionId
 * @param {string} userId
 * @returns {Promise<boolean>}
 */
export async function removePlanOwner(sessionId, userId) {
    if (!sessionId || !userId || !userId.startsWith('rec')) return false;
    try {
        if (state.session.planActivity?.owners) {
            state.session.planActivity.owners = state.session.planActivity.owners.filter(id => id !== userId);
        }

        try {
            const permissions = await fetchProjectPermissions(sessionId);
            const userPerm = permissions.find(p => p.fields?.UserId?.includes(userId));
            if (userPerm) {
                await updatePermissionRole(userPerm.id, PERMISSION_ROLES.EDITOR);
            }
        } catch (permErr) {
            console.warn('[API] Could not update permission record on demoting owner:', permErr);
        }

        if (typeof triggerSave === 'function') {
            await triggerSave();
        }
        log('API', `Removed co-owner status from ${userId} on session ${sessionId}`);
        return true;
    } catch (error) {
        console.error('[API] Error removing plan owner:', error);
        return false;
    }
}

/**
 * Archives multiple sessions (bulk soft delete)
 * @param {Array<string>} sessionIds - Array of session IDs to archive
 * @returns {Promise<{success: number, failed: number}>} Count of successful and failed operations
 */
export async function archiveSessionsBulk(sessionIds) {
    if (!sessionIds || sessionIds.length === 0) {
        return { success: 0, failed: 0 };
    }

    let success = 0;
    let failed = 0;

    // Airtable allows batching up to 10 records per request
    const batchSize = 10;

    for (let i = 0; i < sessionIds.length; i += batchSize) {
        const batch = sessionIds.slice(i, i + batchSize);
        const records = batch.map(id => ({
            id,
            fields: { Archived: true }
        }));

        const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}`;

        try {
            const response = await fetch(url, {
                method: 'PATCH',
                headers: {
                    'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ records })
            });

            if (response.ok) {
                success += batch.length;
            } else {
                const errorText = await response.text();
                console.error('Airtable Error archiving sessions batch:', errorText);
                failed += batch.length;
            }
        } catch (error) {
            console.error('Error archiving sessions batch:', error);
            failed += batch.length;
        }
    }

    log('API', `Bulk archive complete: ${success} succeeded, ${failed} failed`);
    return { success, failed };
}

/**
 * Permanently deletes a session
 * @param {string} sessionId - The session ID to delete
 * @returns {Promise<boolean>} True if successful
 */
export async function deleteSession(sessionId) {
    if (!sessionId) {
        log('API', 'Cannot delete session - no session ID provided');
        return false;
    }

    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;

    try {
        const response = await fetch(url, {
            method: 'DELETE',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`
            }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error deleting session:', errorText);
            throw new Error('Failed to delete session');
        }

        log('API', `Successfully deleted session ${sessionId}`);
        return true;
    } catch (error) {
        console.error('Error deleting session:', error);
        return false;
    }
}

/**
 * Permanently deletes multiple sessions (bulk delete)
 * @param {Array<string>} sessionIds - Array of session IDs to delete
 * @returns {Promise<{success: number, failed: number}>} Count of successful and failed operations
 */
export async function deleteSessionsBulk(sessionIds) {
    if (!sessionIds || sessionIds.length === 0) {
        return { success: 0, failed: 0 };
    }

    let success = 0;
    let failed = 0;

    // Airtable allows deleting up to 10 records per request
    const batchSize = 10;

    for (let i = 0; i < sessionIds.length; i += batchSize) {
        const batch = sessionIds.slice(i, i + batchSize);
        const recordsQuery = batch.map(id => `records[]=${id}`).join('&');
        const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}?${recordsQuery}`;

        try {
            const response = await fetch(url, {
                method: 'DELETE',
                headers: {
                    'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`
                }
            });

            if (response.ok) {
                success += batch.length;
            } else {
                const errorText = await response.text();
                console.error('Airtable Error deleting sessions batch:', errorText);
                failed += batch.length;
            }
        } catch (error) {
            console.error('Error deleting sessions batch:', error);
            failed += batch.length;
        }
    }

    log('API', `Bulk delete complete: ${success} succeeded, ${failed} failed`);
    return { success, failed };
}

/**
 * Creates a new empty session and returns its ID
 * @param {string} storeId - The store ID to associate the session with
 * @param {string} userId - The user ID creating the session
 * @param {string} name - Optional name for the new session
 * @returns {Promise<string|null>} The new session ID or null if failed
 */
export async function createNewSession(storeId, userId, name = 'New Plan') {
    const sessionData = {
        ideasItems: {},
        lockedInItems: {},
        itemReactions: {},
        userProfiles: userId ? { [userId]: 'Planner' } : {},
        eventDetails: {
            eventName: name
        },
        itemPositions: {},
        planActivity: {
            createdBy: userId || null,
            editors: userId ? [userId] : [],
            lastEditedAt: new Date().toISOString(),
            lastEditedBy: userId || null
        }
    };

    const sessionFields = {
        Name: name,
        'Items with Variations': JSON.stringify(sessionData, null, 2),
        Collaborators: userId ? [userId] : [],
        Stores: storeId ? [storeId] : null
    };

    const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}`;

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ records: [{ fields: sessionFields }] })
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error creating new session:', errorText);
            throw new Error('Failed to create new session');
        }

        const result = await response.json();
        const newSessionId = result.records[0].id;

        log('API', `Created new session ${newSessionId}`);

        // Also update the user's associated sessions (async, don't block return)
        if (userId) {
            associateSessionWithUser(newSessionId, userId).catch(err => {
                console.error('[API] Failed to update user sessions list for new session:', err.message);
            });
        }

        return newSessionId;
    } catch (error) {
        console.error('Error creating new session:', error);
        return null;
    }
}

/**
 * Update item options/variations in Airtable
 * @param {string} itemId - The item record ID to update
 * @param {string} optionsString - The new Options field value (multi-line string format)
 * @returns {Promise<Object|null>} - The updated item record or null if failed
 */
export async function updateItemOptions(itemId, optionsString) {
    if (!itemId) {
        console.error('updateItemOptions called without itemId');
        return null;
    }

    log('API', `Updating options for item: ${itemId}`);

    const url = `https://api.airtable.com/v0/${BASE_ID}/${TABLE_ID}/${itemId}`;

    const fields = {
        [CONSTANTS.FIELD_NAMES.OPTIONS]: optionsString
    };

    try {
        const response = await fetch(url, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ fields })
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Airtable Error updating item options:', errorText);
            throw new Error(`Failed to update item options: ${errorText}`);
        }

        const result = await response.json();
        log('API', `Successfully updated options for item ${itemId}`);

        // Update the record in local state if present
        const localRecord = state.records.all.find(r => r.id === itemId);
        if (localRecord) {
            setCatalogOptions(localRecord, optionsString);
        }
        for (const record of state.records.all) {
            if (record.planSourceId !== itemId) continue;
            const itemInfo = state.cart.lockedItems.get(record.id) || state.cart.items.get(record.id);
            refreshPlanItemInstanceOptions(record, result, itemInfo);
        }

        return result;
    } catch (error) {
        console.error('Error updating item options:', error);
        return null;
    }
}

/**
 * Generate top recommended options/variations for an item using AI
 * @param {Object} record - The item record to generate options for
 * @returns {Promise<Object>} - Object with success flag and generated options string
 */
export async function generateTopOptions(record) {
    if (!record || !record.fields) {
        console.error('generateTopOptions called without valid record');
        return { success: false, error: 'Invalid record' };
    }

    const itemData = {
        name: record.fields.Name || record.fields['Display Name'] || 'Unknown Item',
        description: record.fields.Description || '',
        category: record.fields.Category || record.fields['Item Type'] || '',
        price: record.fields.Price || record.fields['Base Price'] || null,
        pricingType: record.fields[CONSTANTS.FIELD_NAMES.PRICING_TYPE] || ''
    };

    log('API', `Generating top options for item: ${itemData.name}`);

    try {
        const response = await fetch('/.netlify/functions/generate-top-options', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(itemData)
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Error from generate-top-options function:', errorText);
            throw new Error(`Failed to generate options: ${errorText}`);
        }

        const result = await response.json();
        log('API', `Successfully generated options for ${itemData.name}`);
        return result;
    } catch (error) {
        console.error('Error generating top options:', error);
        return { success: false, error: error.message };
    }
}

/**
 * Generate solutions for a concept/idea item using AI
 * For conceptual items, this returns specific solutions (catalog items or AI-suggested providers)
 * instead of product variations.
 * @param {Object} record - The concept item record to generate solutions for
 * @returns {Promise<Object>} - Object with success flag and solutions array
 */
export async function generateConceptSolutions(record) {
    if (!record || !record.fields) {
        console.error('generateConceptSolutions called without valid record');
        return { success: false, error: 'Invalid record' };
    }

    const conceptData = {
        name: record.fields.Name || record.fields['Display Name'] || 'Unknown Concept',
        description: record.fields.Description || '',
        category: record.fields.Category || record.fields['Item Type'] || '',
        location: record.fields.Location || '',
        budget: record.fields.Price || record.fields['Base Price'] || null
    };

    log('API', `Generating solutions for concept: ${conceptData.name}`);

    try {
        const response = await fetch('/.netlify/functions/generate-concept-solutions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(conceptData)
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Error from generate-concept-solutions function:', errorText);
            throw new Error(`Failed to generate solutions: ${errorText}`);
        }

        const result = await response.json();
        log('API', `Successfully generated ${result.solutions?.length || 0} solutions for ${conceptData.name}`);
        return result;
    } catch (error) {
        console.error('Error generating concept solutions:', error);
        return { success: false, error: error.message };
    }
}

/**
 * Research a solution item to dig for more detailed information using AI
 * This fills in details like location, pricing, rankings, etc. similar to full AI-parsed items
 * @param {Object} solutionRecord - The solution record to research
 * @returns {Promise<Object>} - Object with success flag and research data including accuracy score
 */
export async function digSolutionDetails(solutionRecord) {
    if (!solutionRecord || !solutionRecord.fields) {
        console.error('digSolutionDetails called without valid solution record');
        return { success: false, error: 'Invalid solution record' };
    }

    const solutionData = {
        name: solutionRecord.fields.Name || 'Unknown Solution',
        description: solutionRecord.fields.Description || solutionRecord.solutionData?.description || '',
        price: solutionRecord.fields.Price || null,
        category: solutionRecord.fields.Category || '',
        parentConcept: solutionRecord.parentConceptRecord?.fields?.Name || (solutionRecord.parentConceptId ? getRecordById(solutionRecord.parentConceptId)?.fields?.Name : '') || ''
    };

    log('API', `Digging for details on solution: ${solutionData.name}`);

    try {
        const response = await fetchWithClientRetry('/.netlify/functions/dig-solution-details', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(solutionData)
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Error from dig-solution-details function:', errorText);
            // Check for quota exhaustion or rate limits
            const isQuota = errorText.includes('quota') || errorText.includes('RESOURCE_EXHAUSTED');
            if (response.status === 429 || isQuota) {
                return { success: false, error: isQuota ? 'AI quota exceeded. Research is temporarily unavailable.' : 'AI service is busy. Please try again in a moment.', retryable: !isQuota, quotaExhausted: isQuota };
            }
            throw new Error(`Failed to research solution: ${errorText}`);
        }

        const result = await response.json();
        log('API', `Successfully researched solution ${solutionData.name} with confidence ${result.research?.confidence || 'N/A'}`);
        return result;
    } catch (error) {
        console.error('Error researching solution details:', error);
        return { success: false, error: error.message };
    }
}

/**
 * Categorize an item to find the top 3 event types it's best suited for
 * Uses AI to analyze the item and suggest appropriate event categories
 * @param {Object} itemRecord - The item record to categorize
 * @returns {Promise<Object>} - Object with success flag and categorization data
 */
export async function categorizeItem(itemRecord) {
    if (!itemRecord || !itemRecord.fields) {
        console.error('categorizeItem called without valid item record');
        return { success: false, error: 'Invalid item record' };
    }

    const itemData = {
        name: itemRecord.fields.Name || 'Unknown Item',
        description: itemRecord.fields.Description || '',
        price: itemRecord.fields.Price || null,
        category: itemRecord.fields.Categories || itemRecord.fields.Category || ''
    };

    log('API', `Categorizing item: ${itemData.name}`);

    try {
        const response = await fetchWithClientRetry('/.netlify/functions/categorize-item', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(itemData)
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('Error from categorize-item function:', errorText);
            // Check for quota exhaustion or rate limits
            const isQuota = errorText.includes('quota') || errorText.includes('RESOURCE_EXHAUSTED');
            if (response.status === 429 || isQuota) {
                return { success: false, error: isQuota ? 'AI quota exceeded. Categorization is temporarily unavailable.' : 'AI service is busy. Please try again in a moment.', retryable: !isQuota, quotaExhausted: isQuota };
            }
            throw new Error(`Failed to categorize item: ${errorText}`);
        }

        const result = await response.json();
        log('API', `Successfully categorized ${itemData.name} with ${result.categorization?.baseCategories?.length || 0} categories and ${result.categorization?.tags?.length || 0} tags`);
        return result;
    } catch (error) {
        console.error('Error categorizing item:', error);
        return { success: false, error: error.message };
    }
}

/**
 * Fetch Cloudinary image resources by tags with full metadata including public_id
 * This returns the full resource objects, not just URLs, enabling AI processing
 * @param {string|Array} tags - Single tag string or array of tags to search for
 * @param {number} retries - Number of retries on rate limit (default: 2)
 * @returns {Promise<Array>} - Array of image resource objects with public_id, secure_url, etc.
 */
export async function fetchImageResourcesByTags(tags, retries = 2) {
    console.log('[IMAGE DEBUG] fetchImageResourcesByTags CALLED with:', {
        tags: tags,
        tagsType: typeof tags,
        isArray: Array.isArray(tags),
        retriesRemaining: retries
    });

    if (!tags || (Array.isArray(tags) && tags.length === 0) || (typeof tags === 'string' && !tags.trim())) {
        log('API', 'fetchImageResourcesByTags: No valid tags provided.');
        return [];
    }

    try {
        let payload;
        if (Array.isArray(tags)) {
            const validTags = tags.map(t => String(t).trim()).filter(Boolean);
            if (validTags.length === 0) return [];
            payload = { expression: validTags.map(tag => `tags:"${tag}"`).join(' AND ') };
            log('API', `Fetching image resources by expression: ${payload.expression}`);
        } else {
            const tagName = String(tags).trim();
            if (!tagName) return [];

            // Use exact tag matching - treat the entire tag string as one tag
            // This ensures "segway kart" matches only media tagged with "segway kart",
            // not media tagged with just "segway" or just "kart"
            payload = { expression: `tags:"${tagName}"` };
            log('API', `Fetching image resources by exact tag: ${tagName}`);
        }

        const queryParam = payload.expression ? `?expression=${encodeURIComponent(payload.expression)}` : '';
        const response = await fetch(`/.netlify/functions/cloudinary${queryParam}`, {
            method: 'GET',
            headers: { 'Accept': 'application/json' }
        });

        if ((response.status === 429 || response.status === 420) && retries > 0) {
            log('API', `Cloudinary rate limit hit, retrying in 1000ms... (${retries} retries left)`);
            await new Promise(res => setTimeout(res, 1000));
            return fetchImageResourcesByTags(tags, retries - 1);
        }

        if (!response.ok) {
            console.warn(`Cloudinary proxy function error: ${response.status} ${response.statusText}`);
            return [];
        }

        const data = await response.json();
        console.log('[IMAGE DEBUG] fetchImageResourcesByTags response:', {
            hasResources: !!data.resources,
            resourceCount: data.resources ? data.resources.length : 0
        });

        if (!data.resources || data.resources.length === 0) {
            log('API', 'No Cloudinary resources found for the given tags/expression.');
            return [];
        }

        // Return full resource objects with public_id, secure_url, format, etc.
        log('API', `Found ${data.resources.length} image resources from Cloudinary.`);
        return data.resources;

    } catch (error) {
        console.error('Failed to fetch image resources from Cloudinary via proxy:', error);
        return [];
    }
}

/**
 * Process a single image through the AI parsing function
 * Uses the same Gemini-based analysis as the AI Discovery parsing tool
 * @param {string} publicId - The Cloudinary public ID of the image to process
 * @returns {Promise<Object>} - Object with success flag and processing result
 */
export async function processImageWithAI(publicId) {
    if (!publicId || typeof publicId !== 'string') {
        console.error('processImageWithAI: Invalid publicId provided');
        return { success: false, error: 'Invalid publicId' };
    }

    log('API', `Processing image with AI: ${publicId}`);

    try {
        const response = await fetch('/.netlify/functions/process-image-ai', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ publicId })
        });

        const data = await response.json();

        if (response.ok) {
            log('API', `Successfully processed image with AI: ${publicId}`);
            return { success: true, data };
        } else {
            console.warn(`AI processing failed for ${publicId}:`, data.error);
            return { success: false, error: data.error || 'Unknown error' };
        }
    } catch (error) {
        console.error(`Error processing image ${publicId} with AI:`, error);
        return { success: false, error: error.message };
    }
}

/**
 * Process multiple images through AI parsing in sequence
 * Processes images one at a time to avoid overwhelming the AI service
 * @param {Array<string>} publicIds - Array of Cloudinary public IDs to process
 * @param {Function} onProgress - Optional callback for progress updates (index, total, result)
 * @returns {Promise<Object>} - Object with processed count, failed count, and results array
 */
export async function processImagesWithAI(publicIds, onProgress = null) {
    if (!Array.isArray(publicIds) || publicIds.length === 0) {
        return { processed: 0, failed: 0, results: [] };
    }

    log('API', `Processing ${publicIds.length} images with AI`);

    const results = [];
    let processed = 0;
    let failed = 0;

    for (let i = 0; i < publicIds.length; i++) {
        const publicId = publicIds[i];
        const result = await processImageWithAI(publicId);

        if (result.success) {
            processed++;
        } else {
            failed++;
        }

        results.push({ publicId, ...result });

        if (onProgress) {
            onProgress(i + 1, publicIds.length, result);
        }

        // Small delay between requests to avoid rate limiting
        if (i < publicIds.length - 1) {
            await new Promise(res => setTimeout(res, 500));
        }
    }

    log('API', `AI processing complete: ${processed} processed, ${failed} failed`);
    return { processed, failed, results };
}

/**
 * Scrape website and social media for photos
 * Extracts og:image, gallery images, structured data images, and other photos from the web
 * Used for AI-parsed items that don't have Cloudinary photos yet
 * @param {string} websiteUrl - The URL to scrape for photos
 * @param {string} businessName - The business name for fallback searches
 * @param {number} maxImages - Maximum number of images to return (default: 10)
 * @returns {Promise<Object>} - Object with success flag and array of image objects
 */
export async function scrapeWebsitePhotos(websiteUrl, businessName, maxImages = 10) {
    if (!websiteUrl) {
        console.log('[API] scrapeWebsitePhotos: No website URL provided');
        return { success: false, images: [], error: 'No website URL provided' };
    }

    log('API', `Scraping website for photos: ${websiteUrl}`);

    try {
        const response = await fetch('/.netlify/functions/scrape-website-photos', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ websiteUrl, businessName, maxImages })
        });

        if (!response.ok) {
            console.warn(`[API] scrapeWebsitePhotos error: ${response.status} ${response.statusText}`);
            return { success: false, images: [], error: `HTTP ${response.status}` };
        }

        const result = await response.json();
        log('API', `Scraped ${result.images?.length || 0} photos from website`);
        return result;
    } catch (error) {
        console.error('[API] scrapeWebsitePhotos error:', error);
        return { success: false, images: [], error: error.message };
    }
}

// =============================================================================
// COMMUNITY FUND / CROWDFUNDING TRACKING
// =============================================================================

/**
 * Fetch an item's crowdfund meter totals from Netlify Database.
 * Contributions are recorded server-side by the Stripe webhook from the chip-in
 * carried on the PaymentIntent, so there is no client-side write counterpart.
 * @param {string} fundKey - The item's shareable id (Airtable record id or `public-<id>`)
 * @returns {Promise<Object|null>} - { fields: { Total_Raised, Contributor_Count } }, or null if the read failed
 */
export async function fetchCommunityFund(fundKey) {
    if (!fundKey) return null;

    try {
        const response = await fetchWithTimeout(`/api/crowdfund?fundKey=${encodeURIComponent(fundKey)}`, {
            headers: { 'Accept': 'application/json' }
        });

        if (!response.ok) {
            console.warn('[API] fetchCommunityFund error:', response.status);
            return null;
        }

        const data = await response.json();
        return {
            fields: {
                Total_Raised: data.raised || 0,
                Contributor_Count: data.contributors || 0
            }
        };
    } catch (error) {
        console.error('[API] fetchCommunityFund error:', error);
        return null;
    }
}

// ─── v3.8: Top-Level Plan Auto-Creation ─────────────────────────────────────

/**
 * Ensure a top-level plan exists for the authenticated user.
 * If the user has no sessions or no session marked as a top-level plan,
 * create one automatically. This serves as the user's default workspace
 * for video sessions and other features that require a plan context.
 *
 * @param {string} userId - The authenticated user's ID
 * @param {string} userName - The user's display name
 * @param {string} storeId - Optional store ID context
 * @returns {Promise<{id: string, name: string}|null>} The top-level plan info, or null on failure
 */
export async function ensureTopLevelPlan(userId, userName, storeId = null) {
    if (!userId) {
        log('API', 'ensureTopLevelPlan: No user ID provided');
        return null;
    }

    try {
        // Check if user already has a top-level plan by looking for a session
        // with the special "TopLevel" tag in its name or Goals field
        const sessions = await fetchUserSessions(userId, storeId);

        // Look for an existing top-level plan (identified by a marker in Goals)
        const topLevelPlan = sessions.find(session => {
            const goals = session.fields?.Goals || '';
            return goals.includes('[top-level-plan]');
        });

        if (topLevelPlan) {
            log('API', `Found existing top-level plan: ${topLevelPlan.id} (${topLevelPlan.fields?.Name || 'Unnamed'})`);
            return {
                id: topLevelPlan.id,
                name: topLevelPlan.fields?.Name || 'My Workspace',
            };
        }

        // No top-level plan exists - create one
        const planName = userName ? `${userName}'s Workspace` : 'My Workspace';
        log('API', `Creating top-level plan for user ${userId}: "${planName}"`);

        const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}`;
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                fields: {
                    Name: planName,
                    Collaborators: userId,
                    Goals: '[top-level-plan] Default workspace for live sessions and quick collaboration',
                    ...(storeId ? { Stores: [storeId] } : {}),
                }
            })
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('[API] Error creating top-level plan:', errorText);
            return null;
        }

        const data = await response.json();
        log('API', `Top-level plan created: ${data.id}`);

        return {
            id: data.id,
            name: planName,
        };
    } catch (error) {
        console.error('[API] ensureTopLevelPlan error:', error);
        return null;
    }
}

// ─── v3.8 Phase 2: Stream-Plan Association ──────────────────────────────────

/**
 * Update stream metadata on a session record in Airtable.
 * Called when a host starts a live stream to associate the stream with the plan.
 *
 * @param {string} sessionId - The session/plan record ID
 * @param {Object} streamData - Stream metadata fields
 * @param {boolean} streamData.StreamActive - Whether stream is active
 * @param {string} streamData.StreamHostUserId - Host user ID
 * @param {string} streamData.StreamStartedAt - ISO timestamp
 * @param {string} streamData.AgoraChannelName - Agora channel name
 * @returns {Promise<boolean>} Success status
 */
export async function updateStreamMetadata(sessionId, streamData) {
    if (!sessionId) return false;

    try {
        // Store stream metadata in the session's "Items with Variations" JSON
        // which is used as a general-purpose metadata store for sessions
        const sessionUrl = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
        const getResponse = await fetch(sessionUrl, {
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            }
        });

        if (!getResponse.ok) {
            throw new Error(`Failed to fetch session: ${getResponse.status}`);
        }

        const sessionRecord = await getResponse.json();
        let sessionMeta = {};
        try {
            sessionMeta = JSON.parse(sessionRecord.fields?.['Items with Variations'] || '{}');
        } catch { sessionMeta = {}; }

        // Add stream metadata under a dedicated key
        sessionMeta._streamMeta = {
            active: streamData.StreamActive,
            hostUserId: streamData.StreamHostUserId,
            startedAt: streamData.StreamStartedAt,
            channelName: streamData.AgoraChannelName,
        };

        const updateResponse = await fetch(sessionUrl, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                fields: {
                    'Items with Variations': JSON.stringify(sessionMeta)
                }
            })
        });

        if (!updateResponse.ok) {
            throw new Error(`Failed to update stream metadata: ${updateResponse.status}`);
        }

        log('API', `Stream metadata updated for session ${sessionId}`);
        return true;
    } catch (error) {
        console.error('[API] updateStreamMetadata error:', error);
        return false;
    }
}

/**
 * Clear stream metadata from a session record when the stream ends.
 *
 * @param {string} sessionId - The session/plan record ID
 * @returns {Promise<boolean>} Success status
 */
export async function clearStreamMetadata(sessionId) {
    if (!sessionId) return false;

    try {
        const sessionUrl = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE_NAME}/${sessionId}`;
        const getResponse = await fetch(sessionUrl, {
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            }
        });

        if (!getResponse.ok) {
            throw new Error(`Failed to fetch session: ${getResponse.status}`);
        }

        const sessionRecord = await getResponse.json();
        let sessionMeta = {};
        try {
            sessionMeta = JSON.parse(sessionRecord.fields?.['Items with Variations'] || '{}');
        } catch { sessionMeta = {}; }

        // Clear the stream metadata
        sessionMeta._streamMeta = {
            active: false,
            hostUserId: null,
            startedAt: null,
            channelName: null,
        };

        const updateResponse = await fetch(sessionUrl, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${PERSONAL_ACCESS_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                fields: {
                    'Items with Variations': JSON.stringify(sessionMeta)
                }
            })
        });

        if (!updateResponse.ok) {
            throw new Error(`Failed to clear stream metadata: ${updateResponse.status}`);
        }

        log('API', `Stream metadata cleared for session ${sessionId}`);
        return true;
    } catch (error) {
        console.error('[API] clearStreamMetadata error:', error);
        return false;
    }
}

// ============================================================================
// PUBLIC COMMUNITY CATALOG ("Public Ideas")
// ----------------------------------------------------------------------------
// Client for the Postgres-backed public layer (netlify/functions/public-catalog.ts).
// Reads are open to everyone; every write requires a logged-in user, so write
// helpers attach the same Bearer JWT the rest of the app stores in localStorage.
// These are intentionally separate from the Airtable-backed catalog: a public
// item references its originating store by id but lives in its own data store.
// ============================================================================

const PUBLIC_CATALOG_BASE = '/api/public-catalog';
const SIMILAR_OFFERINGS_BASE = '/api/similar-offerings';

// Build headers for an authenticated public-catalog write. Returns null when the
// visitor is not signed in so callers can prompt sign-in instead of failing.
function publicCatalogAuthHeaders() {
    const token = localStorage.getItem('jwt');
    if (!token) return null;
    return {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
    };
}

export async function getSharedItemMaturity(itemId) {
    const response = await fetch(`/api/item-maturity?${new URLSearchParams({ itemId })}`, {
        headers: publicCatalogAuthHeaders() || {}
    });
    if (!response.ok) throw new Error('Shared maturity is unavailable. Reopen Edit Item to retry.');
    return (await response.json()).maturity;
}

export async function getSharedItemMaturities(itemIds) {
    const params = new URLSearchParams(itemIds.map(itemId => ['itemIds', itemId]));
    const response = await fetch(`/api/item-maturity?${params}`, { headers: publicCatalogAuthHeaders() || {} });
    if (!response.ok) throw new Error('Shared maturity is unavailable.');
    return (await response.json()).maturities;
}

export async function saveSharedItemMaturity(itemId, maturity, planId) {
    const headers = publicCatalogAuthHeaders();
    if (!headers) throw new Error('Sign in to change shared maturity.');
    const response = await fetch(`/api/item-maturity?${new URLSearchParams({ itemId })}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ maturity, planId })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Shared maturity could not be saved. Please try again.');
    return result.maturity;
}

export async function getSimilarOfferingIds(storeId, itemId) {
    if (!storeId || !itemId) return [];
    try {
        const params = new URLSearchParams({ storeId, itemId });
        const response = await fetch(`${SIMILAR_OFFERINGS_BASE}?${params}`);
        if (!response.ok) return [];
        const data = await response.json();
        return Array.isArray(data.relatedItemIds) ? data.relatedItemIds : [];
    } catch (error) {
        console.error('[API] getSimilarOfferingIds error:', error);
        return [];
    }
}

export async function setSimilarOfferingIds(storeId, itemId, relatedItemIds) {
    const headers = publicCatalogAuthHeaders();
    if (!headers || !storeId || !itemId) return null;
    try {
        const response = await fetch(SIMILAR_OFFERINGS_BASE, {
            method: 'PUT',
            headers,
            body: JSON.stringify({ storeId, itemId, relatedItemIds })
        });
        if (!response.ok) return null;
        const data = await response.json();
        return Array.isArray(data.relatedItemIds) ? data.relatedItemIds : [];
    } catch (error) {
        console.error('[API] setSimilarOfferingIds error:', error);
        return null;
    }
}

// Fetch the full public catalog for a store: items bundled with their variations,
// summarised reactions, and comment thread. Open to guests. Returns null on error
// so a failure here never blocks the main (Airtable) catalog from rendering.
export async function getPublicCatalog(storeId) {
    if (!storeId) return null;
    try {
        // The token is optional: guests get the same public payload as before.
        // When one is present the server also returns the viewer's own pending
        // suggestions (and, for a publisher, the store's) alongside them.
        const headers = publicCatalogAuthHeaders();
        const response = await fetch(
            `${PUBLIC_CATALOG_BASE}?storeId=${encodeURIComponent(storeId)}`,
            headers ? { headers } : undefined
        );
        if (!response.ok) {
            log('API', `getPublicCatalog non-OK status ${response.status}`);
            return null;
        }
        const data = await response.json();
        return Array.isArray(data.items) ? data.items : null;
    } catch (error) {
        console.error('[API] getPublicCatalog error:', error);
        return null;
    }
}

// Create a public item. `payload` mirrors the endpoint contract:
// { storeId, source, name, description?, imageUrl?, price?, data?, originSessionId?, originItemId? }
// Returns the created row, or null (logged-out, conflict, or error).
export async function createPublicItem(payload) {
    const headers = publicCatalogAuthHeaders();
    if (!headers) return null;
    try {
        const response = await fetch(`${PUBLIC_CATALOG_BASE}/items`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload)
        });
        if (!response.ok) {
            // A 500 here is most often the idempotent-backfill unique constraint
            // firing because this (session,item) was already published — benign.
            log('API', `createPublicItem non-OK status ${response.status}`);
            return null;
        }
        const data = await response.json();
        return data.item || null;
    } catch (error) {
        console.error('[API] createPublicItem error:', error);
        return null;
    }
}

// Attach an item's first auto-generated AI image to its public row, so the
// published / shared copy shows it and nobody generates another one. The server
// only fills a row that has no image yet; a row that already has one comes back
// unchanged (409). Returns { item, updated } or null when signed out or refused.
export async function savePublicItemGeneratedImage(payload) {
    const headers = publicCatalogAuthHeaders();
    if (!headers) return null;
    try {
        const response = await fetch(`${PUBLIC_CATALOG_BASE}/item-image`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload)
        });
        if (response.status === 409) {
            const data = await response.json().catch(() => ({}));
            return data.item ? { item: data.item, updated: false } : null;
        }
        if (!response.ok) {
            log('API', `savePublicItemGeneratedImage non-OK status ${response.status}`);
            return null;
        }
        const data = await response.json();
        return data.item ? { item: data.item, updated: true } : null;
    } catch (error) {
        console.error('[API] savePublicItemGeneratedImage error:', error);
        return null;
    }
}

// Promote a public item into the store's catalog. Publish-permission only —
// the server re-checks against the store's PublishPermission field, so this is
// a convenience call, not the security boundary.
//
// `payload` takes one of three shapes, in the endpoint's own priority order:
//   { publicItemId }                        — promote an existing public row
//   { originSessionId, originItemId, ... }  — promote the row that publish-on-add
//                                             already created for this plan item
//   { storeId, name, ... }                  — create and publish in one call
// Returns the published row, or null when the caller is logged out or refused.
export async function publishPublicItem(payload) {
    const headers = publicCatalogAuthHeaders();
    if (!headers) return null;
    try {
        const response = await fetch(`${PUBLIC_CATALOG_BASE}/publish`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload)
        });
        if (!response.ok) {
            log('API', `publishPublicItem non-OK status ${response.status}`);
            return null;
        }
        const data = await response.json();
        return data.item || null;
    } catch (error) {
        console.error('[API] publishPublicItem error:', error);
        return null;
    }
}

// Reverse a publish: the row drops back to a community idea ('none'). The item
// itself, and its reactions/comments/variations, are untouched.
export async function unpublishPublicItem(publicItemId) {
    const headers = publicCatalogAuthHeaders();
    if (!headers || !publicItemId) return null;
    try {
        const response = await fetch(`${PUBLIC_CATALOG_BASE}/unpublish`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ publicItemId })
        });
        if (!response.ok) {
            log('API', `unpublishPublicItem non-OK status ${response.status}`);
            return null;
        }
        const data = await response.json();
        return data.item || null;
    } catch (error) {
        console.error('[API] unpublishPublicItem error:', error);
        return null;
    }
}

// Add a user-authored variation. The target is either `publicItemId` or, for a
// curated catalog item with no community container yet, `catalogItemId` +
// `storeId` (the server creates the container). The server decides the review
// status from the author's publish permission, so the caller never sends one.
// Returns { variation, item } — `item` carries the (possibly updated) current
// variation pointer — or null when logged out / on error.
export async function addPublicVariation(payload) {
    const headers = publicCatalogAuthHeaders();
    if (!headers) return null;
    try {
        const response = await fetch(`${PUBLIC_CATALOG_BASE}/variations`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload)
        });
        if (!response.ok) {
            log('API', `addPublicVariation non-OK status ${response.status}`);
            return null;
        }
        const data = await response.json();
        if (!data.variation) return null;
        return { variation: data.variation, item: data.item || null };
    } catch (error) {
        console.error('[API] addPublicVariation error:', error);
        return null;
    }
}

// Publisher decision on a suggested variation. `decision` is 'approve' or
// 'reject'; `makeCurrent` additionally points the catalog at it on approval.
// Returns { variation, item } or null.
export async function reviewPublicVariation(variationId, decision, opts = {}) {
    const headers = publicCatalogAuthHeaders();
    if (!headers || !variationId) return null;
    try {
        const response = await fetch(`${PUBLIC_CATALOG_BASE}/variation-review`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                variationId,
                decision,
                reviewNote: opts.reviewNote || null,
                makeCurrent: !!opts.makeCurrent
            })
        });
        if (!response.ok) {
            log('API', `reviewPublicVariation non-OK status ${response.status}`);
            return null;
        }
        const data = await response.json();
        return { variation: data.variation || null, item: data.item || null };
    } catch (error) {
        console.error('[API] reviewPublicVariation error:', error);
        return null;
    }
}

// Publisher chooses which version the catalog presents. Pass null to point back
// at the item's own base fields. Returns the updated item row, or null.
export async function setCurrentVariation(publicItemId, variationId) {
    const headers = publicCatalogAuthHeaders();
    if (!headers || publicItemId == null) return null;
    try {
        const response = await fetch(`${PUBLIC_CATALOG_BASE}/current-variation`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ publicItemId, variationId: variationId ?? null })
        });
        if (!response.ok) {
            log('API', `setCurrentVariation non-OK status ${response.status}`);
            return null;
        }
        const data = await response.json();
        return data.item || null;
    } catch (error) {
        console.error('[API] setCurrentVariation error:', error);
        return null;
    }
}

// Publisher decision on a suggested item: 'approve' puts it in the catalog,
// 'reject' leaves it visible to its author alone. Returns the item row, or null.
export async function reviewPublicItem(publicItemId, decision, reviewNote = null, extra = {}) {
    const headers = publicCatalogAuthHeaders();
    if (!headers || publicItemId == null) return null;
    try {
        const response = await fetch(`${PUBLIC_CATALOG_BASE}/item-review`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...extra, publicItemId, decision, reviewNote })
        });
        if (!response.ok) {
            log('API', `reviewPublicItem non-OK status ${response.status}`);
            return null;
        }
        const data = await response.json();
        return data.item || null;
    } catch (error) {
        console.error('[API] reviewPublicItem error:', error);
        return null;
    }
}

// Suggest an item for the store catalog. Same payload shapes as
// publishPublicItem, but available to any signed-in user: the row lands as
// 'pending' and only its author and the store's publishers can see it.
export async function suggestPublicItem(payload) {
    const headers = publicCatalogAuthHeaders();
    if (!headers) return null;
    try {
        const response = await fetch(`${PUBLIC_CATALOG_BASE}/suggest`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload)
        });
        if (!response.ok) {
            log('API', `suggestPublicItem non-OK status ${response.status}`);
            return null;
        }
        const data = await response.json();
        return data.item || null;
    } catch (error) {
        console.error('[API] suggestPublicItem error:', error);
        return null;
    }
}

// Build the "which target" portion of a reaction/comment write body. Either an
// explicit publicItemId (a promoted idea or an already-created container) or, for
// an ordinary catalog item with no container yet, a catalogItemId + storeId plus
// light metadata the server uses to create the container on first interaction.
function publicWriteTarget(publicItemId, opts = {}) {
    if (publicItemId != null) return { publicItemId };
    const t = { catalogItemId: opts.catalogItemId, storeId: opts.storeId };
    if (opts.name != null) t.name = opts.name;
    if (opts.description != null) t.description = opts.description;
    if (opts.imageUrl != null) t.imageUrl = opts.imageUrl;
    if (opts.price != null) t.price = opts.price;
    if (opts.data != null) t.data = opts.data;
    return t;
}

// Toggle one emoji reaction from the current user on an item (or variation, or a
// single comment). Pass `opts.commentId` to react to a community comment — the
// server resolves the owning item from the comment. `publicItemId` may be null
// when reacting to a catalog item that has no community container yet — pass
// `opts.catalogItemId` + `opts.storeId` and the server creates one. Returns
// { reacted, publicItemId, commentId } on success, or null when logged out / on error.
// ===== Collab membership (store contributors / members) =====

export async function joinStoreCollab(storeId) {
    const headers = publicCatalogAuthHeaders();
    if (!headers || !storeId) return null;
    try {
        const res = await fetch('/api/collab/join', { method: 'POST', headers, body: JSON.stringify({ storeId }) });
        return res.ok ? (await res.json()).status || null : null;
    } catch { return null; }
}

export async function getMyCollabStatus(storeId) {
    const headers = publicCatalogAuthHeaders();
    if (!headers || !storeId) return null;
    try {
        const res = await fetch(`/api/collab/me?storeId=${encodeURIComponent(storeId)}`, { headers });
        return res.ok ? await res.json() : null;
    } catch { return null; }
}

export async function listCollabMembers(storeId) {
    const headers = publicCatalogAuthHeaders();
    if (!headers || !storeId) return null;
    try {
        const res = await fetch(`/api/collab/members?storeId=${encodeURIComponent(storeId)}`, { headers });
        return res.ok ? (await res.json()).members || [] : null;
    } catch { return null; }
}

export async function setCollabMemberStatus(storeId, userId, status) {
    const headers = publicCatalogAuthHeaders();
    if (!headers || !storeId || !userId) return false;
    try {
        const res = await fetch('/api/collab/members', { method: 'POST', headers, body: JSON.stringify({ storeId, userId, status }) });
        return res.ok;
    } catch { return false; }
}

/** Edit or delete your own community comment (keeps shared plan messages in sync). */
export async function updatePublicComment(id, body) {
    const headers = publicCatalogAuthHeaders();
    if (!headers || id == null) return null;
    try {
        const res = await fetch(`${PUBLIC_CATALOG_BASE}/comments`, { method: 'PATCH', headers, body: JSON.stringify({ id, body }) });
        return res.ok ? (await res.json()).comment || null : null;
    } catch { return null; }
}

export async function removePublicComment(id) {
    const headers = publicCatalogAuthHeaders();
    if (!headers || id == null) return false;
    try {
        const res = await fetch(`${PUBLIC_CATALOG_BASE}/comments`, { method: 'DELETE', headers, body: JSON.stringify({ id }) });
        return res.ok;
    } catch { return false; }
}

export async function togglePublicReaction(publicItemId, emoji, variationId = null, opts = {}) {
    const headers = publicCatalogAuthHeaders();
    if (!headers) return null;
    try {
        const body = { ...publicWriteTarget(publicItemId, opts), emoji, variationId };
        if (opts.commentId != null) body.commentId = opts.commentId;
        if (opts.ensure) body.ensure = true;
        const response = await fetch(`${PUBLIC_CATALOG_BASE}/reactions`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body)
        });
        if (!response.ok) return null;
        return await response.json();
    } catch (error) {
        console.error('[API] togglePublicReaction error:', error);
        return null;
    }
}

// Add a comment to a public item (or variation), or a reply to another comment.
// Pass `opts.parentCommentId` to post a reply — the server resolves the owning
// item from the parent. `publicItemId` may be null for a catalog item with no
// container yet (pass `opts.catalogItemId` + `opts.storeId`). Returns the created
// comment (which carries its resolved publicItemId and parentCommentId).
export async function addPublicComment(publicItemId, body, authorName = null, variationId = null, opts = {}) {
    const headers = publicCatalogAuthHeaders();
    if (!headers) return null;
    try {
        const payload = { ...publicWriteTarget(publicItemId, opts), body, authorName, variationId };
        if (opts.parentCommentId != null) payload.parentCommentId = opts.parentCommentId;
        if (opts.linkedMessageId) payload.linkedMessageId = opts.linkedMessageId;
        const response = await fetch(`${PUBLIC_CATALOG_BASE}/comments`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload)
        });
        if (!response.ok) return null;
        const data = await response.json();
        return data.comment || null;
    } catch (error) {
        console.error('[API] addPublicComment error:', error);
        return null;
    }
}

// Delete a public resource the current user authored. `resource` is one of
// 'comments' | 'variations' | 'items'. Returns true on success.
export async function deletePublicResource(resource, id) {
    const headers = publicCatalogAuthHeaders();
    if (!headers) return false;
    try {
        const response = await fetch(`${PUBLIC_CATALOG_BASE}/${resource}`, {
            method: 'DELETE',
            headers,
            body: JSON.stringify({ id })
        });
        return response.ok;
    } catch (error) {
        console.error('[API] deletePublicResource error:', error);
        return false;
    }
}

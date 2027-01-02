// REPLACE THE ENTIRE CONTENTS OF: filtering.js

import { state, getRecordById, getFavoriteRecords } from './state.js';
import { CONSTANTS, RECORDS_PER_LOAD } from './config.js';
import { categoryBranchKeys, getBrowsingCategories, getBrowsingSubcategories, getLinkedStoreCategoryRecords, getStoreCatalogRecords, getStoreNesting, taxonomyKey } from './utils/storeTaxonomy.mjs';
import * as ui from './ui.js';
import * as api from './api.js';
import { getGroupPriceRange, getRecordPrice, parseOptions, getTempLikes } from './utils.js';
import { calculateMissingCategories, buildGoalBucket, calculateRecommendationScore } from './availability.js';
import { isStatusAvailableInStore, orderByStatusGroup } from './utils/storeStatusState.js';
import { isFinishedEvent } from './utils/eventEnd.mjs';
import { ageHidden, renderAgeNotice } from './utils/ageCheck.js';
import { PUBLIC_IDEA_STATUS, isPublicIdeaRecord, getCommunitySentimentScore, getCollabScore } from './components/publicCatalog.js';

// --- Performance: Cached record metadata to avoid re-parsing on every filter pass ---
const _recordMetaCache = new WeakMap();

/**
 * Get or compute cached metadata for a record (price, capacity, etc.)
 * Uses WeakMap so entries are garbage collected when records are removed from state.
 */
function getRecordMeta(record) {
    if (_recordMetaCache.has(record)) return _recordMetaCache.get(record);

    const fields = record.fields || {};
    const parentName = (fields[CONSTANTS.FIELD_NAMES.PARENT_ITEM] || '').trim().toLowerCase().replace(/\s+/g, ' ');

    const meta = {
        parentNameLower: parentName,
        nameLower: (fields[CONSTANTS.FIELD_NAMES.NAME] || '').toLowerCase(),
        descriptionLower: (fields[CONSTANTS.FIELD_NAMES.DESCRIPTION] || '').toLowerCase(),
        price: getGroupPriceRange(record)?.min ?? parseFloat(String(fields[CONSTANTS.FIELD_NAMES.PRICE] || '0').replace(/[^0-9.-]+/g, "")),
        capacity: parseCapacity(fields['Capacity']),
        locationLower: (fields['Location'] || '').toLowerCase()
    };

    _recordMetaCache.set(record, meta);
    return meta;
}


// --- HELPER FUNCTIONS (Non-Scoring, kept local) ---

function getDescendantBookableItems(record, allRecordsInStore, allRecordNames) {
    let bookableItems = [];
    const children = allRecordsInStore.filter(r => r.fields[CONSTANTS.FIELD_NAMES.PARENT_ITEM] === record.fields.Name);

    for (const child of children) {
        if (isGrouping(child, allRecordNames)) {
            bookableItems = bookableItems.concat(getDescendantBookableItems(child, allRecordsInStore, allRecordNames));
        } else {
            bookableItems.push(child);
        }
    }
    return bookableItems;
}

function isGrouping(record, allRecordNames) {
    return record.fields['Item Type'] === 'Grouping';
}

function parseCapacity(capacityStr) {
    if (!capacityStr || typeof capacityStr !== 'string') return { min: 0, max: Infinity };
    if (capacityStr.includes('+')) {
        return { min: parseInt(capacityStr, 10) || 0, max: Infinity };
    }
    const parts = capacityStr.split('-').map(p => parseInt(p, 10));
    return { min: parts[0] || 0, max: parts[1] || Infinity };
}

function filterByCategoryAndSubcategory(records, selectedCategory, activeSubcategories, nesting = new Map()) {
    // Defensive: ensure inputs are valid
    if (!Array.isArray(records)) {
        console.warn('[FilterDebug] filterByCategoryAndSubcategory received non-array records');
        return [];
    }
    if (!Array.isArray(activeSubcategories)) {
        activeSubcategories = [];
    }

    if (selectedCategory === 'all' || !selectedCategory) {
        return records;
    }

    // The chosen category plus everything nested in it.
    const branch = categoryBranchKeys(String(selectedCategory), nesting);

    return records.filter(record => {
        // Defensive: ensure record has fields
        if (!record || !record.fields) return false;

        const { parentNameLower } = getRecordMeta(record);
        let categories = getBrowsingCategories(record).map(taxonomyKey);
        // A category moved in the store's settings no longer sits where its record says.
        const place = record.fields['Item Type'] === 'Grouping' && nesting.get(taxonomyKey(record.fields.Name || ''));
        if (place?.saved) {
            const own = taxonomyKey(place.name);
            categories = [...categories.filter(category => category === own), ...place.parents.map(taxonomyKey)];
        }
        const subcategories = getBrowsingSubcategories(record).map(taxonomyKey);
        const matchesCategory = categories.some(category => branch.has(category)) ||
            branch.has(parentNameLower) || subcategories.some(subcategory => branch.has(subcategory));
        return matchesCategory && (activeSubcategories.length === 0 || activeSubcategories.some(subcategory =>
            subcategories.includes(subcategory) || parentNameLower === subcategory
        ));
    });
}


function filterByStatus(records, statusFilter) {
    // Defensive: ensure records is an array
    if (!Array.isArray(records)) return [];

    if (statusFilter === 'all') {
        return records;
    } else if (statusFilter === 'Available') {
        return records.filter(record => {
            if (!record || !record.fields) return false;
            const status = record.fields[CONSTANTS.FIELD_NAMES.STATUS];
            // Available and Featured, plus any status the store marks as available.
            return status && (status === 'Available' || status === 'Featured' || isStatusAvailableInStore(status));
        });
    } else if (statusFilter === PUBLIC_IDEA_STATUS) {
        // Collab Ideas board: community ideas at every stage (suggested for their
        // author/admins, recommended, in catalog, scheduled, delivered).
        return records.filter(record => isPublicIdeaRecord(record) && record.catalogStatus !== 'none' && record.catalogStatus !== 'rejected');
    } else {
        return records.filter(record => {
            if (!record || !record.fields) return false;
            return record.fields[CONSTANTS.FIELD_NAMES.STATUS] &&
                record.fields[CONSTANTS.FIELD_NAMES.STATUS] === statusFilter;
        });
    }
}

function filterByHeadcount(records, headcountFilter, customHeadcount) {
    // Defensive: ensure records is an array
    if (!Array.isArray(records)) return [];

    if (headcountFilter === 'any' && !customHeadcount) {
        return records;
    }

    let filterMin = 0, filterMax = Infinity;
    if (headcountFilter === 'custom') {
        filterMin = parseInt(customHeadcount, 10) || 0;
        filterMax = filterMin;
    } else if (headcountFilter && headcountFilter.includes('-')) {
        const [minStr, maxStr] = headcountFilter.split('-');
        filterMin = parseInt(minStr, 10) || 0;
        filterMax = maxStr === 'plus' ? Infinity : (parseInt(maxStr, 10) || Infinity);
    }

    return records.filter(record => {
        if (!record || !record.fields) return false;
        const meta = getRecordMeta(record);
        return filterMin <= meta.capacity.max && filterMax >= meta.capacity.min;
    });
}

function filterByLocation(records, locationFilter) {
    // Defensive: ensure records is an array
    if (!Array.isArray(records)) return [];

    if (locationFilter === 'any') {
        return records;
    }
    const filterValueToRegion = {
        'sf': 'San Francisco',
        'oakland': 'Oakland',
        'peninsula': 'Peninsula',
        'south-bay': 'South Bay',
        'north-bay': 'North Bay',
        'east-bay': 'East Bay',
        'other': 'Other'
    };
    const targetRegion = filterValueToRegion[locationFilter];

    if (!targetRegion) {
        return records;
    }

    return records.filter(record => {
        if (!record || !record.fields) return false;
        const recordRegions = record.fields['Region'] || [];
        // Defensive: ensure recordRegions is an array
        const safeRegions = Array.isArray(recordRegions) ? recordRegions : [];

        const isTargeted = safeRegions.includes(targetRegion);
        const isAvailableEverywhere = safeRegions.includes('All');
        const isRegionBlank = safeRegions.length === 0;

        return isTargeted || isAvailableEverywhere || isRegionBlank;
    });
}

function filterByBudget(records, budgetFilter) {
    // Defensive: ensure records is an array
    if (!Array.isArray(records)) return [];

    if (budgetFilter === 'any') {
        return records;
    }
    const BUDGET_RANGES = {
        'budget-friendly': { min: 0, max: 50 },
        'moderate': { min: 51, max: 100 },
        'executive': { min: 101, max: 250 },
        'luxury': { min: 251, max: Infinity }
    };
    const range = BUDGET_RANGES[budgetFilter];

    // Defensive: if budget filter is invalid, return all records
    if (!range) {
        console.warn('[FilterDebug] Invalid budget filter:', budgetFilter);
        return records;
    }

    return records.filter(record => {
        if (!record || !record.fields) return false;
        const meta = getRecordMeta(record);
        const price = meta.price;
        return !isNaN(price) && price >= range.min && price <= range.max;
    });
}

function filterBySearchTerm(records, searchTerm) {
    // Defensive: ensure records is an array
    if (!Array.isArray(records)) return [];

    if (!searchTerm) {
        return records;
    }
    // Phones type curly apostrophes and quotes, which rarely match the ones in an item's name.
    const plainQuotes = text => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
    const lowerSearchTerm = plainQuotes(String(searchTerm).toLowerCase());

    const scoredRecords = [];
    records.forEach(record => {
        // Defensive: skip invalid records
        if (!record || !record.fields) return;

        let score = 0;
        const meta = getRecordMeta(record);
        const fields = record.fields;

        const optionNames = parseOptions(fields[CONSTANTS.FIELD_NAMES.OPTIONS]).map(opt => opt.name).join(' ').toLowerCase();
        const allOtherText = plainQuotes([
            fields[CONSTANTS.FIELD_NAMES.CATEGORIES] || '',
            fields[CONSTANTS.FIELD_NAMES.SUBCATEGORIES] || '',
            fields[CONSTANTS.FIELD_NAMES.MEDIA_TAGS] || '',
            fields[CONSTANTS.FIELD_NAMES.PARENT_ITEM] || '',
            fields['Location'] || '',
            optionNames
        ].join(' ').toLowerCase());

        if (plainQuotes(meta.nameLower).includes(lowerSearchTerm)) {
            score = 3;
        } else if (plainQuotes(meta.descriptionLower).includes(lowerSearchTerm)) {
            score = 2;
        } else if (allOtherText.includes(lowerSearchTerm)) {
            score = 1;
        }

        if (score > 0) {
            scoredRecords.push({ record, score });
        }
    });

    scoredRecords.sort((a, b) => b.score - a.score);
    return scoredRecords.map(item => item.record);
}

// Every sort lists items that can be booked now first, then upcoming items
// (e.g. Coming Soon), then unavailable ones (e.g. Sold Out); the chosen sort
// orders items within each group.
function sortRecords(records, sortBy, goalBucket) {
    return orderByStatusGroup(sortRecordsWithinGroups(records, sortBy, goalBucket));
}

function sortRecordsWithinGroups(records, sortBy, goalBucket) {
    // Defensive: ensure records is an array
    if (!Array.isArray(records)) return [];
    // Defensive: ensure goalBucket is an array
    if (!Array.isArray(goalBucket)) goalBucket = [];

    if (sortBy === 'recommended') {
        const log = (typeof ui !== 'undefined' && ui.log) ? ui.log : console.log;
        log('Filtering', `Sorting by v3.0 "Recommended". Goals Included. Bucket: [${goalBucket.join(', ')}]`);

        const scoredRecords = records.map(record => ({
            record,
            score: calculateRecommendationScore(record, goalBucket),
            featured: record.fields?.[CONSTANTS.FIELD_NAMES.STATUS] === 'Featured'
        }));

        // Featured items lead, as in the other sorts; then the best matches.
        scoredRecords.sort((a, b) => (b.featured - a.featured) || (b.score - a.score));

        return scoredRecords.map(item => item.record);
    }

    if (sortBy === 'sentiment') {
        // Beta "Sort by: Sentiment" view: rank items by their community (global)
        // democratic-average score, most-loved first. Un-reacted items count as a
        // neutral 0 (so they sort in the middle and negatively-reacted items fall
        // below them), and ties at ANY score — not just 0 — break alphabetically
        // by name. The "Featured" pin is intentionally dropped here so the order is
        // purely sentiment-driven. Grouping (carousel) records carry no reactions
        // of their own; they're reordered by their child sentiment in the carousel
        // renderer, so here they simply resolve to a neutral 0.
        const scored = records.map(record => ({
            record,
            score: record.fields['Item Type'] === 'Grouping' ? 0 : getCommunitySentimentScore(record).score,
            nameLower: getRecordMeta(record).nameLower
        }));
        scored.sort((a, b) => (b.score - a.score) || a.nameLower.localeCompare(b.nameLower));
        return scored.map(item => item.record);
    }

    return records.sort((a, b) => {
        const aIsFeatured = a.fields[CONSTANTS.FIELD_NAMES.STATUS] === 'Featured';
        const bIsFeatured = b.fields[CONSTANTS.FIELD_NAMES.STATUS] === 'Featured';

        if (aIsFeatured && !bIsFeatured) {
            return -1;
        }
        if (!aIsFeatured && bIsFeatured) {
            return 1;
        }

        const aMeta = getRecordMeta(a);
        const bMeta = getRecordMeta(b);

        switch (sortBy) {
            case 'price-asc': return aMeta.price - bMeta.price;
            case 'price-desc': return bMeta.price - aMeta.price;
            case 'name-asc': return aMeta.nameLower.localeCompare(bMeta.nameLower);
            default: return aMeta.nameLower.localeCompare(bMeta.nameLower);
        }
    });
}

// Plan ids we already tried (and failed) to back-fill from Airtable, so a plan
// containing a permanently deleted item can't trigger a fetch on every re-filter.
const _attemptedPlanBackfillIds = new Set();

/**
 * Resolve a plan item id to a renderable record for the "My Plan" catalog view.
 *
 * The plan can contain items that are not in the live catalog list
 * (state.records.all): items archived or deleted in Airtable are loaded into
 * state.records.archive as "ghost items" at session load, and solution items may
 * only exist in the solution registry. The presentation view reads its items
 * straight off the cart, so those items show up there; the catalog tiles must
 * look in the same places or they silently disappear from the plan.
 */
function resolvePlanRecord(recordId) {
    if (!recordId) return null;

    const live = getRecordById(recordId);
    if (live) return live;

    const ghost = (state.records.archive || []).find(r => r && r.id === recordId);
    if (ghost) return ghost;

    const solution = (typeof window !== 'undefined' && window._solutionRecords)
        ? window._solutionRecords.get(recordId)
        : null;
    if (solution) return solution;

    return null;
}

/**
 * Fetch any plan items that could not be resolved locally but look like real
 * Airtable records, storing them alongside the other ghost items. Returns the
 * records that were recovered. Ids are only attempted once per page load.
 */
async function backfillMissingPlanRecords(missingIds) {
    const idsToFetch = missingIds.filter(id =>
        id && id.startsWith('rec') && !_attemptedPlanBackfillIds.has(id)
    );
    if (idsToFetch.length === 0) return [];

    idsToFetch.forEach(id => _attemptedPlanBackfillIds.add(id));

    try {
        const recovered = await api.fetchGhostItems(idsToFetch);
        if (recovered && recovered.length > 0) {
            state.records.archive = [...(state.records.archive || []), ...recovered];
            console.log(`[PLAN VIEW] Recovered ${recovered.length} plan item(s) missing from the catalog.`);
            return recovered;
        }
    } catch (e) {
        console.warn('[PLAN VIEW] Failed to fetch missing plan items:', e?.message);
    }
    return [];
}


export async function applyFiltersAndSort(imageCache) {
    console.log('[FILTER DEBUG] applyFiltersAndSort called.', {
        hasImageCache: !!imageCache,
        totalRecords: state.records.all?.length,
        activeShopId: state.ui.activeShopId,
        url: window.location.search
    });
    const catalogContainer = document.getElementById('catalog-container');

    const params = new URLSearchParams(window.location.search);
    const rawCategory = params.get('category');
    const selectedCategory = rawCategory ? rawCategory.toLowerCase().replace(/\s+/g, ' ') : 'all';
    const rawSubcategories = params.get('subcategory')?.split(',').filter(Boolean) || [];
    const activeSubcategories = rawSubcategories.map(sc => sc.toLowerCase().replace(/\s+/g, ' '));
    const view = params.get('view');

    // Skip filtering/rendering when tasks view is active - task manager handles its own rendering
    if (view === 'tasks') {
        return;
    }

    // Get other filter values from UI elements (unchanged)
    const searchTerm = document.getElementById('name-filter').value.toLowerCase();
    const statusFilter = document.getElementById('status-filter').value;
    const headcountFilter = document.getElementById('headcount-filter').value;
    const customHeadcount = document.getElementById('headcount-custom').value;
    const locationFilter = document.getElementById('location-filter').value;
    const budgetFilter = document.getElementById('budget-filter').value;
    const sortBy = document.getElementById('sort-by').value;

    const goalBucket = buildGoalBucket(sortBy);

    let baseRecordsToFilter = getStoreCatalogRecords(state.ui.activeShopId, state.records.all);
    // What the store lists. Finished events leave it, but stay in people's plans, likes and RSVPs,
    // and on the Collab Ideas board, which shows what was delivered.
    // 21+ listings wait for a date of birth, and a line above the catalog says so.
    const showsCatalog = !['plan', 'likes', 'my-sessions', 'rsvp-events'].includes(view);
    const held = showsCatalog ? baseRecordsToFilter.filter(ageHidden) : [];
    if (held.length) baseRecordsToFilter = baseRecordsToFilter.filter(record => !held.includes(record));
    renderAgeNotice(catalogContainer, held.filter(record => ['Available', 'Featured'].includes(record.fields?.Status)).length);
    const listedRecords = statusFilter === PUBLIC_IDEA_STATUS ? baseRecordsToFilter : baseRecordsToFilter.filter(record => !isFinishedEvent(record));

    let recordsToDisplay;

    if (view === 'plan') {
        const lockedItemIds = Array.from(state.cart.lockedItems.keys());
        const ideaItemIds = Array.from(state.cart.items.keys());
        // Locked-in items first, then ideas. An id can legitimately live in both
        // maps, so de-dupe to avoid rendering the same tile twice.
        const allPlanRecordIds = [...new Set([...lockedItemIds, ...ideaItemIds])];

        let resolvedPlanItems = allPlanRecordIds.map(id => ({ id, record: resolvePlanRecord(id) }));
        if (resolvedPlanItems.some(item => !item.record)) {
            // Try to recover real Airtable items that aren't in the catalog list
            // (e.g. archived after they were added to the plan).
            await backfillMissingPlanRecords(resolvedPlanItems.filter(item => !item.record).map(item => item.id));
            resolvedPlanItems = allPlanRecordIds.map(id => ({ id, record: resolvePlanRecord(id) }));
        }

        recordsToDisplay = resolvedPlanItems.map(item => item.record).filter(Boolean);

        console.log('[PLAN VIEW] Building catalog tiles for the plan.', {
            lockedInItems: lockedItemIds.length,
            ideaItems: ideaItemIds.length,
            uniquePlanItems: allPlanRecordIds.length,
            tilesToRender: recordsToDisplay.length,
            unresolvedIds: resolvedPlanItems.filter(item => !item.record).map(item => item.id)
        });

    } else if (view === 'likes') {
        let likedIds = new Set();
        if (state.session.user.isAuthenticated) {
            likedIds = state.session.user.likedItemIds;
        } else {
            likedIds = getTempLikes();
        }
        recordsToDisplay = getFavoriteRecords(likedIds, baseRecordsToFilter, state.ui.activeShopId);
        
    } else if (view === 'my-sessions') {
        console.log('[DEBUG MY-SESSIONS VIEW] ========== MY SESSIONS VIEW ACTIVE ==========');
        console.log('[DEBUG MY-SESSIONS VIEW] state.session.user.isAuthenticated:', state.session.user.isAuthenticated);
        console.log('[DEBUG MY-SESSIONS VIEW] state.session.user.id:', state.session.user.id);
        if (state.session.user.isAuthenticated && state.session.user.id) {
            console.log('[DEBUG MY-SESSIONS VIEW] User is authenticated, fetching plans...');
            // Archived plans stay out of this list (they're under My Plans → Archived)
            const userSessions = (await api.fetchPlansForUser(state.session.user.id, true)).filter(s => !s.fields?.Archived);
            console.log('[DEBUG MY-SESSIONS VIEW] api.fetchPlansForUser returned:', userSessions?.length, 'sessions');
            console.log('[DEBUG MY-SESSIONS VIEW] Raw userSessions:', userSessions);

            // Transform sessions into catalog tiles
            recordsToDisplay = userSessions.map((session, index) => {
                console.log(`[DEBUG MY-SESSIONS VIEW] Processing session ${index + 1}:`, session.id);
                console.log(`[DEBUG MY-SESSIONS VIEW]   - session.fields:`, session.fields);
                const sessionFields = session.fields || {};
                const itemCount = (sessionFields.Items || []).length;
                const totalCost = sessionFields.TotalCost || 0;
                const dateStr = sessionFields.Date ? new Date(sessionFields.Date + 'T00:00:00').toLocaleDateString() : 'No date set';
                const eventName = sessionFields.Name || 'Untitled Session';

                const transformedRecord = {
                    id: session.id,
                    fields: {
                        Name: eventName,
                        Description: `${itemCount} items • ${dateStr} • $${totalCost.toFixed(2)}`,
                        'Item Type': 'Session',
                        Status: 'Available',
                        Price: totalCost,
                        ServiceType: 'Session',
                        Categories: 'My Sessions'
                    },
                    isSession: true,
                    sessionData: session
                };
                console.log(`[DEBUG MY-SESSIONS VIEW]   - Transformed record:`, transformedRecord);
                console.log(`[DEBUG MY-SESSIONS VIEW]   - isSession: ${transformedRecord.isSession}`);
                console.log(`[DEBUG MY-SESSIONS VIEW]   - sessionData present: ${!!transformedRecord.sessionData}`);
                return transformedRecord;
            });

            console.log('[DEBUG MY-SESSIONS VIEW] Total transformed records:', recordsToDisplay.length);
            console.log('[DEBUG MY-SESSIONS VIEW] First record isSession:', recordsToDisplay[0]?.isSession);
            console.log('[DEBUG MY-SESSIONS VIEW] First record sessionData:', recordsToDisplay[0]?.sessionData);

            // Apply search filter if present
            if (searchTerm) {
                console.log('[DEBUG MY-SESSIONS VIEW] Applying search filter:', searchTerm);
                recordsToDisplay = filterBySearchTerm(recordsToDisplay, searchTerm);
                console.log('[DEBUG MY-SESSIONS VIEW] After search filter:', recordsToDisplay.length, 'records');
            }
            console.log('[DEBUG MY-SESSIONS VIEW] ========== MY SESSIONS VIEW COMPLETE ==========');
        } else {
            console.log('[DEBUG MY-SESSIONS VIEW] ⚠️ User not authenticated, returning empty array');
            recordsToDisplay = [];
        }
        
    } else if (view === 'rsvp-events') {
        if (!state.session.user.isAuthenticated || !state.session.user.id) {
            console.warn('[Filtering] RSVP events view requires authentication, but user is not authenticated or has no ID');
            recordsToDisplay = [];
        } else {
            const userId = state.session.user.id;
            console.log(`[Filtering] Filtering RSVP events for user: ${userId}`);
            recordsToDisplay = baseRecordsToFilter.filter(record => {
                const isEvent = record.fields['Item Type'] === 'Event';
                if (!isEvent) return false;
                
                const userRsvpedYes = (record.fields.RSVPs || []).includes(userId);
                const userRsvpedMaybe = (record.fields.RSVPMaybe || []).includes(userId);
                const userRsvpedNo = (record.fields.RSVPNo || []).includes(userId);
                
                const hasRsvp = userRsvpedYes || userRsvpedMaybe || userRsvpedNo;
                
                if (hasRsvp) {
                    console.log(`[Filtering] User RSVP found for event: ${record.fields.Name} (Yes: ${userRsvpedYes}, Maybe: ${userRsvpedMaybe}, No: ${userRsvpedNo})`);
                }
                
                return hasRsvp;
            });
            console.log(`[Filtering] Found ${recordsToDisplay.length} RSVP events for user`);
        }
        
    } else if (view === 'categories') {
        // Get categories from the active store's Items field
        const activeShop = state.stores.all.find(s => s.id === state.ui.activeShopId);
        let categoryRecords = [];
        
        if (activeShop && activeShop.fields && activeShop.fields.Items) {
            // Items field contains Airtable record IDs that reference actual category records
            const itemRecordIds = Array.isArray(activeShop.fields.Items) 
                ? activeShop.fields.Items 
                : activeShop.fields.Items.split(',').map(id => id.trim());
            
            // Look up the actual category records by their IDs
            categoryRecords = itemRecordIds
                .map(recordId => state.records.all.find(r => r.id === recordId))
                .filter(Boolean);
        } else {
            // Fallback to extracting categories from items if store doesn't have Items field
            const categoryNames = [...new Set(listedRecords.flatMap(getBrowsingCategories))].sort();
            
            categoryRecords = categoryNames.map(categoryName => {
                return {
                    id: `category-${categoryName.toLowerCase().replace(/\s+/g, '-')}`,
                    fields: {
                        Name: categoryName,
                        Description: `View all items in ${categoryName}`,
                        'Item Type': 'Grouping',
                        Categories: categoryName
                    }
                };
            });
        }
        
        recordsToDisplay = categoryRecords;

    } else if (view === 'packages') {
        // Show all Package type items for this store
        recordsToDisplay = listedRecords.filter(record => record.fields['Item Type'] === 'Package');
        // Apply status filter (only show Available packages by default)
        recordsToDisplay = filterByStatus(recordsToDisplay, statusFilter);

    } else {
         // Standard filtering path
         const activeShop = state.stores.all.find(s => s.id === state.ui.activeShopId);

         // If on landing page (no category selected), include Grouping records for carousel display
         if (selectedCategory === 'all') {
             let storeCategoryRecords = getLinkedStoreCategoryRecords(activeShop, state.records.all)
                 .filter(record => record.fields?.['Item Type'] === 'Grouping');

             // Also include any Grouping-type records from the base store items
             // that aren't already in storeCategoryRecords
             const existingIds = new Set(storeCategoryRecords.map(r => r.id));
             const additionalGroupings = listedRecords.filter(
                 r => r.fields['Item Type'] === 'Grouping' && !existingIds.has(r.id)
             );
             storeCategoryRecords = [...storeCategoryRecords, ...additionalGroupings];

             // Get all items that belong to this store (excluding Groupings from base filter)
             const storeItems = listedRecords.filter(r => r.fields['Item Type'] !== 'Grouping');

             // Combine: Groupings first, then other items
             recordsToDisplay = [...storeCategoryRecords, ...storeItems];
         } else {
             recordsToDisplay = filterByCategoryAndSubcategory(listedRecords, selectedCategory, activeSubcategories,
                 getStoreNesting(activeShop, state.records.all));
         }

         // Standard filters apply to ALL views except 'My Plan'/'My Likes'
         // On the landing page (no category, no search), preserve Grouping records through filters
         // so they always appear as carousels. Otherwise, filter them normally.
         // Exception: the "Public Ideas" status filter is meant to surface community
         // ideas only, so we do NOT preserve category/grouping carousels — letting the
         // groupings flow through filterByStatus removes them, leaving a clean grid of ideas.
         const isLandingPage = selectedCategory === 'all' && !searchTerm && statusFilter !== PUBLIC_IDEA_STATUS;
         let groupingRecords = [];
         let filteredItems;

         if (isLandingPage) {
             groupingRecords = recordsToDisplay.filter(r => r.fields['Item Type'] === 'Grouping');
             filteredItems = recordsToDisplay.filter(r => r.fields['Item Type'] !== 'Grouping');
         } else {
             filteredItems = recordsToDisplay;
         }

         filteredItems = filterByStatus(filteredItems, statusFilter);
         filteredItems = filterByHeadcount(filteredItems, headcountFilter, customHeadcount);
         filteredItems = filterByLocation(filteredItems, locationFilter);
         filteredItems = filterByBudget(filteredItems, budgetFilter);

         if (searchTerm) {
             filteredItems = filterBySearchTerm(filteredItems, searchTerm);
         }

         // Recombine: groupings first (if on landing page), then filtered items
         recordsToDisplay = [...groupingRecords, ...filteredItems];
    }

    recordsToDisplay = sortRecords(recordsToDisplay, sortBy, goalBucket);
    // Collab Ideas board: top community ideas first; delivered ones after the rest.
    if (statusFilter === PUBLIC_IDEA_STATUS && !['plan', 'likes', 'my-sessions', 'rsvp-events'].includes(view)) {
        const scored = recordsToDisplay.map(r => ({ r, s: getCollabScore(r).score, done: r.collabStage === 'delivered' }));
        scored.sort((a, b) => (a.done - b.done) || (b.s - a.s));
        recordsToDisplay = scored.map(x => x.r);
    }

    // Hard guarantee for the "Public Ideas" filter, applied globally across every
    // view branch above (landing, categories, packages, …): only genuine public
    // ideas may survive. This is a deliberate backstop on top of filterByStatus.
    // The catalog re-introduces non-idea content in several places — most notably
    // category "Grouping" records, which render as carousels whose child items are
    // pulled straight from the UNFILTERED state.records.all (see ui.renderRecords /
    // getChildItemsForGrouping) and would otherwise bypass the status filter. By
    // stripping everything that is not a public idea here, no grouping can reach
    // the renderer, so no carousel (and no unfiltered child item) can appear.
    if (statusFilter === PUBLIC_IDEA_STATUS && !['plan', 'likes', 'my-sessions', 'rsvp-events'].includes(view)) {
        const beforeGuard = recordsToDisplay.length;
        recordsToDisplay = recordsToDisplay.filter(r =>
            isPublicIdeaRecord(r) ||
            (r.fields && r.fields[CONSTANTS.FIELD_NAMES.STATUS] === PUBLIC_IDEA_STATUS)
        );
        console.log('[PUBLIC IDEAS FILTER] Final guard applied before render.', {
            view: view || '(landing)',
            beforeGuard,
            afterGuard: recordsToDisplay.length,
            removed: beforeGuard - recordsToDisplay.length
        });
    }

    state.records.filtered = recordsToDisplay;
    state.ui.recordsCurrentlyDisplayed = 0;
    console.log('[FILTER DEBUG] Filtering complete.', {
        filteredCount: recordsToDisplay.length,
        selectedCategory,
        activeSubcategories,
        view,
        searchTerm: searchTerm || '(none)'
    });

    if (catalogContainer) catalogContainer.innerHTML = '';

    // Determine if we're on the carousel landing page (no category/subcategory/view filters active)
    // Search switches to grid mode, but other filters (status, headcount, etc.) keep carousels.
    // The "Public Ideas" filter is an explicit exception: it must render a clean grid of ideas
    // only, never carousels — building a carousel here would re-expand a grouping's children from
    // the unfiltered store catalog and surface non-idea items.
    const isCarouselLandingPage = selectedCategory === 'all' && !params.get('subcategory') && !view && !searchTerm && statusFilter !== PUBLIC_IDEA_STATUS;
    const groupingsInResults = recordsToDisplay.filter(r => r.fields['Item Type'] === 'Grouping');
    const nonGroupingsInResults = recordsToDisplay.filter(r => r.fields['Item Type'] !== 'Grouping');

    if (statusFilter === PUBLIC_IDEA_STATUS) {
        console.log('[PUBLIC IDEAS FILTER] Render decision.', {
            totalToRender: recordsToDisplay.length,
            groupingsInResults: groupingsInResults.length,
            nonGroupingsInResults: nonGroupingsInResults.length,
            isCarouselLandingPage
        });
    }

    if (isCarouselLandingPage && groupingsInResults.length > 0) {
        // On the carousel landing page, render ALL groupings upfront (no pagination limit for groupings).
        // Also discover categories from items that don't have explicit Grouping records and create
        // virtual grouping records for them so they also appear as carousels.
        const existingGroupingNames = new Set(
            groupingsInResults.map(g => g.fields.Name.toLowerCase().replace(/\s+/g, ' '))
        );

        // Find category names from items that don't have a matching Grouping record
        const discoveredCategories = new Set();
        nonGroupingsInResults.forEach(record => {
            getBrowsingCategories(record).forEach(cat => {
                const catLower = taxonomyKey(cat);
                if (!existingGroupingNames.has(catLower)) {
                    discoveredCategories.add(cat); // Keep original casing for display
                }
            });
        });

        // Categories that only hold other categories have no items of their own to be
        // discovered from. Ones that turn out empty are skipped by the renderer.
        const discoveredKeys = new Set([...discoveredCategories].map(taxonomyKey));
        const activeStore = state.stores.all.find(s => s.id === state.ui.activeShopId);
        for (const { parents } of getStoreNesting(activeStore, state.records.all).values()) {
            for (const parent of parents) {
                const key = taxonomyKey(parent);
                if (existingGroupingNames.has(key) || discoveredKeys.has(key)) continue;
                discoveredKeys.add(key);
                discoveredCategories.add(parent);
            }
        }

        // Create virtual Grouping records for discovered categories
        const virtualGroupings = Array.from(discoveredCategories).map(catName => ({
            id: `virtual-grouping-${catName.toLowerCase().replace(/\s+/g, '-')}`,
            fields: {
                Name: catName,
                'Item Type': 'Grouping',
                Description: '',
                Categories: ''
            },
            isVirtualGrouping: true
        }));

        // Combine all groupings (real + virtual), then non-groupings
        const allGroupings = [...groupingsInResults, ...virtualGroupings];
        recordsToDisplay = [...allGroupings, ...nonGroupingsInResults];
        state.records.filtered = recordsToDisplay;

        // Render all groupings plus first batch of ungrouped items
        const initialNonGroupings = nonGroupingsInResults.slice(0, RECORDS_PER_LOAD);
        const initialRecords = [...allGroupings, ...initialNonGroupings];

        // Block pagination while the initial batch renders so the sentinel
        // observer can't double-load before the counter is set.
        state.ui.isLoadingMore = true;
        ui.renderRecords(initialRecords, imageCache, false).then(finished => {
            if (finished === false) return;
            state.ui.recordsCurrentlyDisplayed = allGroupings.length + initialNonGroupings.length;
            state.ui.isLoadingMore = false;
            window.dispatchEvent(new CustomEvent('catalog:rendered'));
        });
    } else {
        // The plan view is a finite, curated list that is shared, printed and
        // emailed as a whole, so it renders every idea and locked-in item at once
        // instead of paginating like the browse catalog (where lazy loading keeps
        // large stores fast). Without this, only the first batch of plan tiles
        // existed until the reader happened to scroll.
        const rendersEntireList = view === 'plan';
        const initialRecords = rendersEntireList
            ? state.records.filtered
            : state.records.filtered.slice(0, RECORDS_PER_LOAD);

        state.ui.isLoadingMore = true;
        ui.renderRecords(initialRecords, imageCache, false).then(finished => {
            if (finished === false) return;
            state.ui.recordsCurrentlyDisplayed = initialRecords.length;
            state.ui.isLoadingMore = false;
            window.dispatchEvent(new CustomEvent('catalog:rendered'));
        });
    }

    ui.updateCatalogHeader(); // This function will now build breadcrumbs from the URL
}

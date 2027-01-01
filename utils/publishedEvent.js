// A plan that is published in the catalog as an event: what its listing says about it.
import { state, invalidateRecordsIndex } from '../state.js';
import { CONSTANTS } from '../config.js';
import * as api from '../api.js';
import { resolvePlanVenueAddress } from './calendarExport.js';
import { planText } from './planWording.js';

const { DATE, GOALS, GUEST_COUNT, EVENT_NAME, START_TIME, END_TIME, DURATION } = CONSTANTS.DETAIL_TYPES;

/** The open plan's details, for api.publishSessionAsEvent(). */
export function publishedEventData() {
    const details = state.eventDetails.combined;
    return {
        Name: details.get(EVENT_NAME) || planText('Untitled {Plan}'),
        Date: details.get(DATE),
        Goals: details.get(GOALS),
        Description: details.get(GOALS),
        GuestCount: details.get(GUEST_COUNT),
        // The schedule, so calendar exports use the published time
        StartTime: details.get(START_TIME),
        EndTime: details.get(END_TIME),
        Duration: details.get(DURATION),
        // A locked-in venue's address becomes the calendar entry's location and is in the RSVP email.
        VenueAddress: resolvePlanVenueAddress(state.records.all, state.cart.lockedItems)
    };
}

/** The plan's event record, or null when it was never published. Throws when it can't be read. */
export async function readEventListing(planId) {
    const plan = await api.fetchLatestSessionRecord(planId);
    if (!plan) throw new Error('The plan could not be loaded.');
    const listingId = plan.fields?.LinkedItem?.[0];
    if (!listingId) return null;
    const [listing] = await api.fetchGhostItems([listingId]);
    if (!listing) throw new Error('The published event could not be loaded.');
    return listing;
}

export const isListed = listing => listing?.fields?.['Item Type'] === 'Event' && listing.fields.Status === 'Available';

/** The open plan's event in the catalog, when this person may update it. Null otherwise, or when it is taken down. */
export async function findPublishedEvent() {
    const planId = state.session.id;
    if (!planId || !state.session.user?.isAuthenticated || !api.userHasPublishPermission()) return null;
    const listing = await readEventListing(planId).catch(() => null);
    return isListed(listing) && planId === state.session.id ? listing : null;
}

/** Make the listing say what the plan says now, including what was taken out of it. */
export const updatePublishedEvent = listingId => publishEvent({ listingId });

/**
 * Publish the open plan as an event, or update its listing. `stores` and `categories` say
 * where it is listed; left out, they stay as they are.
 */
export async function publishEvent({ listingId = null, stores, categories } = {}) {
    if (!await api.saveSessionToAirtable()) throw new Error('The plan could not be saved.');
    const listing = await api.publishSessionAsEvent(state.session.id, publishedEventData(), { listingId, clearRemoved: true, stores, categories });
    showListing(listing, Boolean(stores));
    return listing;
}

/** Keep this screen's catalog in step without a reload. */
function showListing(listing, placed) {
    const shown = state.records.all.find(record => record.id === listing.id);
    if (shown) {
        const { Description, Date, Start_time, End_time, Duration, Time, Stores, Categories } = listing.fields; // empty ones are left out of the reply
        // A new object, because search remembers what the old one said.
        const next = { ...shown, fields: { ...shown.fields, ...listing.fields, Description, Date, Start_time, End_time, Duration, Time,
            ...(placed ? { Stores, Categories } : {}) } };
        state.records.all = state.records.all.map(record => (record === shown ? next : record));
    } else if (placed) state.records.all = [...state.records.all, listing];
    invalidateRecordsIndex();
}

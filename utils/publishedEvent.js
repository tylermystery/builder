// A plan that is published in the catalog as an event: what its listing says about it.
import { state } from '../state.js';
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

/** The open plan's event in the catalog, when this person may update it. Null otherwise, or when it is taken down. */
export async function findPublishedEvent() {
    const planId = state.session.id;
    if (!planId || !state.session.user?.isAuthenticated || !api.userHasPublishPermission()) return null;
    const listingId = (await api.fetchLatestSessionRecord(planId))?.fields?.LinkedItem?.[0];
    if (!listingId) return null;
    const [listing] = await api.fetchGhostItems([listingId]);
    return listing?.fields?.['Item Type'] === 'Event' && listing.fields.Status === 'Available' && planId === state.session.id ? listing : null;
}

/** Make the listing say what the plan says now, including what was taken out of it. */
export async function updatePublishedEvent(listingId) {
    if (!await api.saveSessionToAirtable()) throw new Error('The plan could not be saved.');
    const listing = await api.publishSessionAsEvent(state.session.id, publishedEventData(), { listingId, clearRemoved: true });
    const shown = state.records.all.find(record => record.id === listing.id);
    if (shown) {
        const { Description, Date, Start_time, End_time, Duration, Time } = listing.fields; // empty ones are left out of the reply
        Object.assign(shown.fields, { ...listing.fields, Description, Date, Start_time, End_time, Duration, Time });
    }
    return listing;
}

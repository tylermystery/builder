// Keeps how many spots each guest of a published event reserved (event_rsvps) in every release.
// Who is going is in Airtable. Call `sync` before reading the table and after adding to it, and
// take rows out with `remove`. See shared-rows.mjs.
import { sharedRecords } from './shared-record.mjs';
import { createSharedRows, toIso, toMs } from './shared-rows.mjs';

export const eventSpotKinds = {
    spots: {
        select: "SELECT user_id, rsvp_type, quantity, updated_at AT TIME ZONE 'UTC' AS updated_at FROM event_rsvps WHERE event_id = $1",
        id: row => row.user_id,
        entry: row => ({ rsvpType: row.rsvp_type, quantity: row.quantity, updatedAt: toIso(row.updated_at) }),
        at: entry => toMs(entry.updatedAt),
        join: (a, b) => (toMs(b.updatedAt) > toMs(a.updatedAt) ? b : a),
        save: (event, id, entry) => [`INSERT INTO event_rsvps (event_id, user_id, rsvp_type, quantity, updated_at)
            VALUES ($1, $2, $3, $4, $5::timestamptz AT TIME ZONE 'UTC')
            ON CONFLICT (event_id, user_id) DO UPDATE SET rsvp_type = EXCLUDED.rsvp_type, quantity = EXCLUDED.quantity, updated_at = EXCLUDED.updated_at
            WHERE event_rsvps.updated_at IS NULL OR date_trunc('milliseconds', event_rsvps.updated_at) <= EXCLUDED.updated_at`,
        [event, id, entry.rsvpType, entry.quantity, entry.updatedAt]],
        drop: (event, id, { removedAt }) => [`DELETE FROM event_rsvps WHERE event_id = $1 AND user_id = $2
            AND (updated_at IS NULL OR date_trunc('milliseconds', updated_at) <= $3::timestamptz AT TIME ZONE 'UTC')`, [event, id, removedAt]]
    }
};

export const createSharedEventSpots = (records = sharedRecords('event-spots')) => createSharedRows({ kinds: eventSpotKinds, records });
export const sharedEventSpots = createSharedEventSpots();

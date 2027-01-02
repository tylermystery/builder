// What both desks (services-desk.mjs and delivery-desk.mjs) share: who is certified, and ratings.
import { AGREEMENT, SHOWN_FROM } from '../../../utils/services.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

/** SQL: whether the person in `userId` may take new work of a service: certified now, and signed the current agreement. */
export const isReady = (userId, service) => `EXISTS (SELECT 1 FROM service_certifications rc JOIN service_providers rp ON rp.user_id = rc.user_id
    WHERE rc.user_id = ${userId} AND rc.service = ${service} AND rc.certified_until > now() AND rp.agreement_version >= ${AGREEMENT.version})`;

/** { count, average }; the average only once there are enough. `all` is for the person themselves and reviewers. */
export const ratingOf = (count, sum, all = false) => ({ count: Number(count) || 0, average: Number(count) >= (all ? 1 : SHOWN_FROM) ? Math.round(sum / count * 10) / 10 : null });

export async function readRating(db, userId, service) {
    const { rows: [row] } = await db.query('SELECT count(*)::int AS count, sum(stars)::int AS sum FROM service_ratings WHERE provider_user_id = $1 AND service = $2 AND NOT hidden', [userId, service]);
    return ratingOf(row.count, row.sum);
}

/** Save the one rating a delivery or job can have. Who may give it is checked before. */
export async function addRating(db, { source, sourceId, providerId, service, stars, comment }) {
    const count = Number(stars);
    if (!Number.isInteger(count) || count < 1 || count > 5) fail(400, 'Choose from 1 to 5 stars.');
    const words = String(comment || '').replace(/\s+/g, ' ').trim().slice(0, 1000) || null;
    const { rows } = await db.query(`INSERT INTO service_ratings (source, source_id, provider_user_id, service, stars, comment) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (source, source_id) DO NOTHING RETURNING *`,
        [source, sourceId, providerId, service, count, words]);
    return rows[0] || fail(409, 'This was already rated.');
}
export const reviewerEmails = async db => (await db.query('SELECT email FROM wtf_publishers ORDER BY email')).rows.map(({ email }) => email);

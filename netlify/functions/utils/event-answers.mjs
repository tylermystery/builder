// The answers of a plan that is published as an event are on the event's own record in Airtable, by account.
// These read and change them from the server, and find the account of an email address.
import { ITEMS_TABLE } from './airtable-query.mjs';
import { cleanEmail } from './rsvp-links.mjs';

const FIELDS = { yes: 'RSVPs', maybe: 'RSVPMaybe', no: 'RSVPNo' };

export async function airtable(path, init = {}) {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}`, {
        ...init, headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}`, ...(init.body && { 'Content-Type': 'application/json' }) }, signal: AbortSignal.timeout(8000)
    });
    if (response.status === 404) return null;
    if (!response.ok) throw Object.assign(new Error('Airtable could not be read'), { status: response.status });
    return response.json();
}

const isEvent = record => record?.fields?.['Item Type'] === 'Event';
/** The published event of a plan, or null. */
export async function readEvent(plan) {
    const id = plan.fields?.LinkedItem?.[0];
    if (!id) return null;
    const record = await airtable(`${ITEMS_TABLE}/${id}`);
    return isEvent(record) ? record : null;
}
export const eventAnswer = (event, userId) => Object.keys(FIELDS).find(answer => event?.fields?.[FIELDS[answer]]?.includes(userId)) || null;
export const eventAnswers = event => Object.entries(FIELDS).flatMap(([response, field]) => (event?.fields?.[field] || []).map(userId => ({ userId, response })));

export async function answerEvent(eventId, userId, response) {
    const latest = await airtable(`${ITEMS_TABLE}/${eventId}`); // others answer too
    if (!isEvent(latest)) throw new Error('This event is no longer available');
    const fields = Object.fromEntries(Object.entries(FIELDS).map(([answer, field]) =>
        [field, [...(latest.fields[field] || []).filter(id => id !== userId), ...(answer === response ? [userId] : [])]]));
    await airtable(`${ITEMS_TABLE}/${eventId}`, { method: 'PATCH', body: JSON.stringify({ fields }) });
    return { eventId, fields };
}

const quoted = text => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
export async function findUserByEmail(email) {
    const query = new URLSearchParams({ filterByFormula: `LOWER(TRIM({Email}))=${quoted(cleanEmail(email))}`, maxRecords: '1' });
    for (const field of ['Name', 'Email']) query.append('fields[]', field);
    const user = (await airtable(`Users?${query}`))?.records?.[0];
    return user ? { id: user.id, email: cleanEmail(email), name: user.fields?.Name || '' } : null;
}

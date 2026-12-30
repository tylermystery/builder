// The email addresses of a plan's collaborators, for news about their event. Never its guests: the
// news can name other people. Anyone who turned notifications off is left out.
import invites from './plan-email-invites.mjs';
import { readGuestIds } from './plan-guests.mjs';

async function readUsers(ids) {
    const query = new URLSearchParams({ filterByFormula: `OR(${ids.map(id => `RECORD_ID()='${id}'`).join(',')})` });
    for (const field of ['Email', 'NotificationFrequency']) query.append('fields[]', field);
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/Users?${query}`, {
        headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` }, signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw Object.assign(new Error('Could not read the hosts'), { status: response.status });
    return (await response.json()).records || [];
}

export async function hostEmails(plan, { guestIds = readGuestIds, users = readUsers } = {}) {
    const { members, creatorId, owners } = invites.getPlanTeam(plan);
    let left = [];
    try { left = JSON.parse(plan.fields['Items with Variations'])?.leftCollaborators || []; } catch { /* names no one */ }
    const people = [...new Set([...members, creatorId, ...owners])].filter(id => id && !(Array.isArray(left) && left.includes(id)));
    if (!people.length) return [];
    const guests = new Set(await guestIds(plan.id));
    const hosts = people.filter(id => !guests.has(id)).slice(0, 50);
    if (!hosts.length) return [];
    return (await users(hosts)).filter(({ fields }) => fields?.Email && fields.NotificationFrequency !== 'None').map(({ fields }) => fields.Email);
}

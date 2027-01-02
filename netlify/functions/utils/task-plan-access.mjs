import { setTimeout as delay } from 'node:timers/promises';
import { guestRoleRecords, openPool } from './plan-guests.mjs';
import { sharedPlanPeople } from './shared-plan-people.mjs';

const recordId = /^rec[A-Za-z0-9]{10,20}$/;
let nextAirtableRequest = 0;

export async function airtable(path, options = {}) {
    const wait = Math.max(0, nextAirtableRequest - Date.now());
    nextAirtableRequest = Date.now() + wait + 250;
    if (wait) await delay(wait);
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}`, {
        ...options,
        headers: {
            Authorization: `Bearer ${process.env.AIRTABLE_PAT}`,
            'Content-Type': 'application/json'
        },
        signal: AbortSignal.timeout(8000)
    });
    if (response.status === 404 && !options.method) return null;
    if (!response.ok) throw Object.assign(new Error('Task storage request failed'), { status: response.status });
    return response.json();
}

export async function listRecords(table, formula, fields) {
    const query = new URLSearchParams(formula ? { filterByFormula: formula } : {});
    fields.forEach(field => query.append('fields[]', field));
    const records = [];
    do {
        const page = await airtable(`${table}?${query}`);
        if (!Array.isArray(page?.records)) throw new Error('Task storage query failed');
        records.push(...page.records);
        if (!page.offset) return records;
        query.set('offset', page.offset);
    } while (true);
}

async function getOwnedStore(user) {
    if (!user.isOwner) return null;
    const account = await airtable(`Users/${user.userId}`);
    const storeId = account?.fields?.OwnedStore?.[0];
    if (typeof storeId !== 'string' || !recordId.test(storeId)) return null;
    const store = await airtable(`Stores/${storeId}`);
    return store?.fields?.OwnerDashboardID ? storeId : null;
}

export async function readTaskPlanAccess(user, planId, { pool, people = sharedPlanPeople } = {}) {
    pool ||= await openPool();
    const [plan, storeId, permissions, guestRoles] = await Promise.all([
        airtable(`Sessions/${planId}`), getOwnedStore(user),
        listRecords('Collaborator_Permissions', `FIND('${user.userId}', ARRAYJOIN({UserId}))`, ['UserId', 'ProjectId', 'Role']),
        // after the guests, invitations and assignments from other releases are in
        people.sync(planId, pool).then(() => guestRoleRecords(user.userId, pool, people))
    ]);
    return { plan, storeId, permissions: [...permissions.filter(row => row.fields?.UserId?.includes(user.userId)), ...guestRoles] };
}

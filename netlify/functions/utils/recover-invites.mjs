// Brings back invitations that earlier releases kept only in their own database.
//
// Every invitation sent also left a link token in the Blobs store `invite-tokens`, which releases do
// share: who was invited to which plan, as what, by whom. Tokens from before invitations were kept
// for every release (shared-plan-people.mjs) are read once, and the result is saved, so everyone
// recovers the same. Only invitations whose sender is still on the plan count. Someone invited to
// view who has joined since is a guest again. Later tokens are never read: they prove nothing about
// who may edit a plan, because anyone can ask for one.
import { randomUUID } from 'node:crypto';
import { getStore } from 'netlify-blobs-conditional';
import { getPlanTeam, isRecordId } from './plan-team.mjs';
import { sharedRecords } from './shared-record.mjs';

export const RECOVER_BEFORE = '2026-12-31T00:00:00.000Z';
const KEY = 'recovered/invitations';
const RETRY_MS = 60_000;
const BATCH = 10;
const clean = email => (typeof email === 'string' ? email.trim().toLowerCase() : '');

async function readTokens() {
    const store = getStore({ name: 'invite-tokens' }); // these are old, so there is no need to read them strongly
    const { blobs } = await store.list();
    const tokens = [];
    for (let start = 0; start < blobs.length; start += 25) {
        tokens.push(...await Promise.all(blobs.slice(start, start + 25).map(({ key }) => store.get(key, { type: 'json' }))));
    }
    return tokens;
}

async function readRecords(table, formulas, fields) {
    const records = [];
    for (let start = 0; start < formulas.length; start += BATCH) {
        const query = new URLSearchParams({ filterByFormula: `OR(${formulas.slice(start, start + BATCH).join(',')})` });
        fields.forEach(field => query.append('fields[]', field));
        const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${table}?${query}`, {
            headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` }, signal: AbortSignal.timeout(8000)
        });
        if (!response.ok) throw new Error(`Could not read ${table} (${response.status})`);
        records.push(...(await response.json()).records || []);
    }
    return records;
}

const readPlans = ids => readRecords('Sessions', ids.map(id => `RECORD_ID()='${id}'`), ['Collaborators', 'Items with Variations']);
const readUsers = emails => readRecords('Users', emails.map(email => `LOWER(TRIM({Email}))='${email.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`), ['Name', 'Email']);

/** { planId: { guests, invites, inviteOwner } } in the shape shared-plan-people.mjs keeps. */
export function invitationsFrom(tokens, plans, users) {
    const latest = new Map();
    for (const token of tokens) {
        const id = `${token.sessionId} ${clean(token.email)}`;
        if (!latest.has(id) || latest.get(id).createdAt < token.createdAt) latest.set(id, token);
    }
    const teams = new Map(plans.map(plan => {
        let left = [];
        try { left = JSON.parse(plan.fields?.['Items with Variations'] || '{}')?.leftCollaborators || []; } catch { /* names no one */ }
        const team = getPlanTeam(plan);
        return [plan.id, { ...team, members: team.members.filter(id => !(Array.isArray(left) && left.includes(id))) }];
    }));
    const found = {};
    for (const token of latest.values()) {
        const team = teams.get(token.sessionId);
        if (!team?.members.includes(token.invitedBy)) continue;
        const email = clean(token.email);
        const role = token.role === 'viewer' ? 'viewer' : 'editor';
        const runsPlan = id => team.creatorId === id || team.owners.includes(id);
        const teamInvite = runsPlan(token.invitedBy);
        const joined = users.find(user => clean(user.fields?.Email) === email && team.members.includes(user.id));
        const plan = found[token.sessionId] ||= { guests: {}, invites: {}, inviteOwner: {} };
        plan.invites[email] = { id: randomUUID(), role, inviterId: token.invitedBy, teamInvite, sentAt: token.createdAt, expiresAt: token.expiresAt,
            joinedId: joined?.id || null, joinedName: joined?.fields?.Name || null };
        if (teamInvite) plan.inviteOwner.owner ||= { userId: token.invitedBy };
        if (joined && role === 'viewer' && !runsPlan(joined.id)) plan.guests[joined.id] = { addedAt: token.createdAt, lockedAt: null };
    }
    return found;
}

/** @returns async planId => what to add to that plan, or null */
export function createInviteRecovery({ records = sharedRecords('plan-people'), tokens = readTokens, plans = readPlans, users = readUsers } = {}) {
    let known = null;
    let failedAt = 0;

    async function build() {
        const before = (await tokens()).filter(token => token && isRecordId(token.sessionId) && isRecordId(token.invitedBy) &&
            clean(token.email) && token.createdAt < RECOVER_BEFORE && token.expiresAt);
        const [planRecords, userRecords] = await Promise.all([
            plans([...new Set(before.map(token => token.sessionId))]), users([...new Set(before.map(token => clean(token.email)))])]);
        return invitationsFrom(before, planRecords, userRecords);
    }

    async function load() {
        const saved = await records.read(KEY);
        if (saved) return saved;
        const built = await build();
        if (!Object.keys(built).length) return built; // not saved, in case the links just couldn't be seen
        return records.change(KEY, record => (record ? undefined : built)); // whoever saves first decides, so ids are the same everywhere
    }

    return async planId => {
        if (!known && Date.now() - failedAt < RETRY_MS) return null;
        known ||= load().catch(error => {
            console.error('Earlier invitations could not be recovered yet:', error?.message || error);
            known = null;
            failedAt = Date.now();
            return null;
        });
        return (await known)?.[planId] || null;
    };
}

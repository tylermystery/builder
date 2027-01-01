// /api/blank-plans: find and remove plans that nobody put anything in. WTF publishers only.
//
//   GET ?check      Whether this person may use it.
//   GET [?offset=]  { plans: [{ id, createdAt, signedIn }], scanned, offset } for the next part of the list.
//   POST { ids }    Delete these, up to 50. Each is read and checked again first, and a copy is kept.
import { getDatabase } from '@netlify/database';
import { getStore } from '@netlify/blobs';
import { isBlankPlan, plansInUse } from './utils/blank-plans.mjs';
import { isRecordId, isWtfPublisher, requestUser } from './utils/wtf-directory.mjs';

const PAGES = 8;
const MOST = 50;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

async function airtable(query, options = {}) {
    for (let attempt = 0; ; attempt++) {
        const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/Sessions?${query}`, {
            ...options, headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` }, signal: AbortSignal.timeout(10000)
        });
        if (response.status === 429 && attempt < 2) { await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1))); continue; }
        if (!response.ok) throw new Error(`Airtable answered ${response.status}`);
        return response.json();
    }
}

const keepCopy = plans => getStore({ name: 'deleted-blank-plans', consistency: 'strong' })
    .setJSON(`${new Date().toISOString()}-${crypto.randomUUID()}`, plans);

export function createBlankPlansHandler({ authenticate = requestUser, isWtf = isWtfPublisher, request: ask = airtable,
    inUse = planIds => plansInUse(getDatabase().pool, planIds), keep = keepCopy, now = Date.now } = {}) {
    return async function handler(request, context) {
        try {
            const user = authenticate(request);
            if (!user) return json(401, { error: 'Sign in to manage plans.' });
            if (!await isWtf(user)) return json(403, { error: 'Only WTF publishers can remove blank plans.' });
            const url = new URL(request.url);

            if (request.method === 'GET') {
                if (url.searchParams.has('check')) return json(200, { allowed: true });
                let offset = url.searchParams.get('offset') || '';
                let scanned = 0;
                const plans = [];
                for (let page = 0; page < PAGES; page++) {
                    const data = await ask(new URLSearchParams({ pageSize: '100', ...(offset && { offset }) }));
                    scanned += data.records.length;
                    plans.push(...data.records.filter(record => isBlankPlan(record, now())));
                    offset = data.offset || '';
                    if (!offset) break;
                }
                const used = plans.length ? await inUse(plans.map(plan => plan.id)) : new Set();
                return json(200, { scanned, offset: offset || null, plans: plans.filter(plan => !used.has(plan.id))
                    .map(plan => ({ id: plan.id, createdAt: plan.createdTime, signedIn: !!plan.fields.Collaborators?.length })) });
            }

            if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
            // A preview shares the live plans but has its own, older copy of the database to check them against.
            if (!context?.deploy?.published) return json(409, { error: 'Blank plans can only be deleted from the live site.' });
            const { ids } = await request.json().catch(() => null) || {};
            if (!Array.isArray(ids) || !ids.length || ids.length > MOST || !ids.every(isRecordId)) return json(400, { error: 'Choose the plans to delete.' });
            const { records } = await ask(new URLSearchParams({ pageSize: '100', filterByFormula: `OR(${ids.map(id => `RECORD_ID()='${id}'`).join(',')})` }));
            const blank = records.filter(record => ids.includes(record.id) && isBlankPlan(record, now()));
            const used = blank.length ? await inUse(blank.map(plan => plan.id)) : new Set();
            const going = blank.filter(plan => !used.has(plan.id));
            if (going.length) await keep(going);
            let deleted = 0;
            for (let at = 0; at < going.length; at += 10) {
                const batch = going.slice(at, at + 10);
                await ask(new URLSearchParams(batch.map(plan => ['records[]', plan.id])), { method: 'DELETE' });
                deleted += batch.length;
            }
            return json(200, { deleted, kept: ids.length - deleted });
        } catch (error) {
            console.error('[blank-plans]', { name: error?.name, message: error?.message });
            return json(503, { error: 'The plans are unavailable right now. Try again shortly.' });
        }
    };
}

export default createBlankPlansHandler();
export const config = { path: '/api/blank-plans' };

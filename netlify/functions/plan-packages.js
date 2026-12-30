import { getDatabase } from '@netlify/database';
import jwt from 'jsonwebtoken';
import { canEditPackages, canLinkPlans, isRecordId, listPackageDestinations, listPackageOptions, MAX_TREE, plansWithin, readCatalogPackage, readPackageDetail, readPackageSummaries, readPackageTree, readPlansContaining, readRecords, requestAirtable } from './utils/plan-packages.mjs';
import { countsAfter, LINKED_PLAN_STATUSES } from '../../utils/linkedPlanBilling.mjs';
import { readLiveShopItems, readShopItems } from './utils/package-catalog-items.mjs';
import { sharedPackageLinks } from './utils/shared-package-links.mjs';
import { catalogAccess } from './utils/published-catalog.mjs';
import { withPlanHistory } from './plan-write.mjs';
import { appendPlanRecords } from './utils/plan-replay.mjs';
import { isOpenPlan } from './utils/plan-guests.mjs';
import { totalHidden } from '../../utils/guestPageData.mjs';

const MAX_PACKAGES = 25;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const planRecordData = plan => { try { return JSON.parse(plan?.fields?.['Items with Variations'] || '{}') || {}; } catch { return {}; } };
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

export function getActor(request) {
    const header = request.headers.get('authorization') || '';
    if (!header.startsWith('Bearer ') || !process.env.JWT_SECRET) return null;
    try {
        const { userId, name } = jwt.verify(header.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] });
        return isRecordId(userId) ? { id: userId, name } : null;
    } catch {
        return null;
    }
}

async function inTransaction(pool, parent, history, write) {
    if (history) return history(pool, parent, write);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await write(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function writeLinks(client, parentId, childIds, actor) {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('LOCK TABLE plan_package_links IN SHARE ROW EXCLUSIVE MODE');
    // Checked under the lock, so two people linking at once can't make a loop between them.
    const above = await readPlansContaining(parentId, client);
    if (childIds.some(id => above.has(id))) {
        return json(409, { error: 'That package already contains this plan, so adding it here would make a loop.' });
    }
    const tree = await readPackageTree([parentId, ...childIds], client);
    const direct = new Set([...(tree.get(parentId) || []).map(row => row.child_plan_id), ...childIds]);
    if (direct.size > MAX_PACKAGES) return json(409, { error: `A plan can have up to ${MAX_PACKAGES} linked packages.` });
    if (new Set([parentId, ...childIds].flatMap(id => [...plansWithin(id, tree)])).size > MAX_TREE) {
        return json(409, { error: `A plan can have up to ${MAX_TREE} plans inside it, counting packages within packages.` });
    }
    const added = await client.query(`INSERT INTO plan_package_links (parent_plan_id, child_plan_id)
        SELECT $1::text, unnest($2::text[]) ON CONFLICT (parent_plan_id, child_plan_id) DO NOTHING RETURNING id, child_plan_id`, [parentId, childIds]);
    await appendPlanRecords(client, parentId, actor, [{ type: 'details', text: 'Linked plan packages' }],
        added.rows.map(fields => ({ table: 'PlanPackages', id: fields.id, before: null, after: { id: fields.id, fields } })));
    return json(200, { ok: true });
}

export function createPlanPackagesHandler({ getPool = () => getDatabase().pool, load = requestAirtable, authenticate = getActor, history = null, readShop = readShopItems, packageLinks = null } = {}) {
    return request => planPackages(request, getPool, load, authenticate, history, readShop, packageLinks);
}

async function planPackages(request, getPool, load, authenticate, history, readShop, packageLinks) {
    const method = request.method;
    if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(method)) return json(405, { error: 'Method not allowed.' });
    const params = new URL(request.url).searchParams;
    const wants = name => method === 'GET' && params.get(name);
    const actor = authenticate(request);

    try {
        const pool = getPool();
        await packageLinks?.sync(pool); // links made in other releases
        if (wants('item')) {
            if (!isRecordId(params.get('item'))) return json(400, { error: 'Select a package.' });
            const found = await readCatalogPackage(params.get('item'), actor, pool, load, readShop);
            return found ? json(200, found) : json(404, { error: 'This package is no longer available.' });
        }
        if (wants('link')) {
            if (!uuid.test(params.get('link'))) return json(400, { error: 'Select a linked package.' });
            const found = await readPackageDetail(params.get('link'), actor, pool, load, readShop);
            return found ? json(200, found) : json(404, { error: 'This package is no longer linked.' });
        }

        const parentId = params.get('planId');
        const destinationsOnly = wants('destinations') === '1';
        const optionsOnly = wants('options') === '1';
        if (!destinationsOnly && !isRecordId(parentId)) return json(400, { error: 'Select a saved plan.' });
        if ((method !== 'GET' || optionsOnly || destinationsOnly) && !actor) return json(401, { error: 'Sign in to manage linked packages.' });
        if (destinationsOnly) {
            const sourceIds = [...new Set(params.getAll('sourcePlanId'))];
            if (!sourceIds.length || sourceIds.length > MAX_PACKAGES || !sourceIds.every(isRecordId)) {
                return json(400, { error: `Select up to ${MAX_PACKAGES} saved plans.` });
            }
            const result = await listPackageDestinations(sourceIds, actor, pool, MAX_PACKAGES, load);
            if (result.forbidden) return json(403, { error: 'You can only link plans you are a collaborator on. Remove any others from the selection and try again.' });
            return json(200, result);
        }
        if (method === 'GET' && !optionsOnly) {
            const { rows } = await pool.query(`SELECT id, child_plan_id, status, counts FROM plan_package_links
                WHERE parent_plan_id = $1 ORDER BY created_at, id`, [parentId]);
            const parent = rows.length || actor ? await load(`Sessions/${parentId}`) : null;
            if (!parent) return json(200, { canManage: false, packages: [], linkedDueCents: 0 });
            const [canManage, summaries] = await Promise.all([canEditPackages(parent, actor, load, pool), readPackageSummaries(parent, rows, actor, pool, load, readShop)]);
            if (!canManage && !isOpenPlan(parent)) {
                // Guests with their own price don't see what linked plans cost either.
                const { guestPage } = planRecordData(parent);
                if (totalHidden(guestPage)) {
                    summaries.linkedDueCents = null;
                    summaries.packages = summaries.packages.map(({ dueCents, totalCents, ...pack }) => pack);
                }
            }
            return json(200, { canManage, ...summaries });
        }

        const parent = await load(`Sessions/${parentId}`);
        if (!await canEditPackages(parent, actor, load, pool)) return json(403, { error: 'Only people who can edit this plan can manage its packages.' });
        if (optionsOnly) return json(200, { options: await listPackageOptions(parent, actor, pool, load) });

        const data = await request.json().catch(() => null);
        if (method === 'DELETE') {
            if (typeof data?.id !== 'string' || !uuid.test(data.id)) return json(400, { error: 'Select a linked package.' });
            const remove = async client => {
                const removed = await client.query('DELETE FROM plan_package_links WHERE parent_plan_id = $1 AND id = $2 RETURNING id, child_plan_id', [parentId, data.id]);
                await appendPlanRecords(client, parentId, actor, [{ type: 'details', text: 'Unlinked a plan package' }],
                    removed.rows.map(fields => ({ table: 'PlanPackages', id: fields.id, before: { id: fields.id, fields }, after: null })));
            };
            await packageLinks?.remove(pool, parentId, data.id);
            await (history ? history(pool, parent, remove) : remove(pool));
            return json(200, { ok: true });
        }

        if (method === 'PATCH') {
            if (typeof data?.id !== 'string' || !uuid.test(data.id) || !LINKED_PLAN_STATUSES.includes(data.status)) return json(400, { error: 'Choose a status for a linked plan.' });
            const update = async client => {
                const { rows: [before] } = await client.query('SELECT id, child_plan_id, status, counts FROM plan_package_links WHERE parent_plan_id = $1 AND id = $2 FOR UPDATE', [parentId, data.id]);
                if (!before) return json(404, { error: 'This plan is no longer linked.' });
                const after = { ...before, status: data.status, counts: countsAfter(data.status, before.counts !== false) };
                await client.query('UPDATE plan_package_links SET status = $2, counts = $3, status_at = now() WHERE id = $1', [data.id, after.status, after.counts]);
                await appendPlanRecords(client, parentId, actor, [{ type: 'details', text: 'Changed a linked plan’s status' }],
                    [{ table: 'PlanPackages', id: data.id, before: { id: data.id, fields: before }, after: { id: data.id, fields: after } }]);
                return json(200, { ok: true });
            };
            const response = await inTransaction(pool, parent, history, update);
            if (response.ok) await packageLinks?.sync(pool);
            return response;
        }

        const childIds = Array.isArray(data?.planIds) ? [...new Set(data.planIds)] : [];
        if (!childIds.length || childIds.length > MAX_PACKAGES || childIds.some(id => !isRecordId(id) || id === parentId)) {
            return json(400, { error: 'Choose up to 25 other saved plans.' });
        }
        const plans = await readRecords('Sessions', childIds, load);
        if (!childIds.every(id => plans.has(id)) || !await canLinkPlans([...plans.values()], actor, pool, load)) {
            return json(403, { error: 'You can only link plans you are a collaborator on, or packages shared with your shop’s team.' });
        }
        const response = await inTransaction(pool, parent, history, client => writeLinks(client, parentId, childIds, actor));
        if (response.ok) await packageLinks?.sync(pool);
        return response;
    } catch {
        return json(503, { error: 'Linked packages are temporarily unavailable. Please try again.' });
    }
}

const livePackages = createPlanPackagesHandler({ history: withPlanHistory, packageLinks: sharedPackageLinks });
const previewPackages = createPlanPackagesHandler({ history: withPlanHistory, readShop: readLiveShopItems, packageLinks: sharedPackageLinks });
export default request => (catalogAccess(new URL(request.url), process.env.NETLIFY_DEV) === 'read-only' ? previewPackages : livePackages)(request);
export const config = { path: '/api/plan-packages' };

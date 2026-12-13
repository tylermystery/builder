import { getDatabase } from '@netlify/database';
import jwt from 'jsonwebtoken';
import { canManagePackages, isRecordId, listPackageChoices, listPackageDestinations, readPackageSummaries, readRecords, requestAirtable } from './utils/plan-packages.mjs';

const MAX_PACKAGES = 25;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

function getActor(request) {
    const header = request.headers.get('authorization') || '';
    if (!header.startsWith('Bearer ') || !process.env.JWT_SECRET) return null;
    try {
        const { userId } = jwt.verify(header.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] });
        return isRecordId(userId) ? { id: userId } : null;
    } catch {
        return null;
    }
}

async function addLinks(pool, parentId, childIds) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout = '5s'");
        await client.query('LOCK TABLE plan_package_links IN SHARE ROW EXCLUSIVE MODE');
        const { rows } = await client.query(`SELECT parent_plan_id, child_plan_id FROM plan_package_links
            WHERE parent_plan_id = $1 OR child_plan_id = $1 OR parent_plan_id = ANY($2::text[])`, [parentId, childIds]);
        const children = new Set(rows.filter(row => row.parent_plan_id === parentId).map(row => row.child_plan_id));
        if (rows.some(row => row.child_plan_id === parentId || childIds.includes(row.parent_plan_id))) {
            await client.query('ROLLBACK');
            return json(409, { error: 'Plans can only be linked one level deep. Refresh the list and choose a plan without linked packages.' });
        }
        if (new Set([...children, ...childIds]).size > MAX_PACKAGES) {
            await client.query('ROLLBACK');
            return json(409, { error: `A plan can have up to ${MAX_PACKAGES} linked packages.` });
        }
        await client.query(`INSERT INTO plan_package_links (parent_plan_id, child_plan_id)
            SELECT $1::text, unnest($2::text[]) ON CONFLICT (parent_plan_id, child_plan_id) DO NOTHING`, [parentId, childIds]);
        await client.query('COMMIT');
        return json(200, { ok: true });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

export function createPlanPackagesHandler({ getPool = () => getDatabase().pool, load = requestAirtable, authenticate = getActor } = {}) {
    return request => planPackages(request, getPool, load, authenticate);
}

async function planPackages(request, getPool, load, authenticate) {
    const method = request.method;
    if (!['GET', 'POST', 'DELETE'].includes(method)) return json(405, { error: 'Method not allowed.' });
    const params = new URL(request.url).searchParams;
    const parentId = params.get('planId');
    const destinationsOnly = method === 'GET' && params.get('destinations') === '1';
    if (!destinationsOnly && !isRecordId(parentId)) return json(400, { error: 'Select a saved plan.' });
    const choicesOnly = method === 'GET' && params.get('choices') === '1';
    const actor = authenticate(request);
    if ((method !== 'GET' || choicesOnly || destinationsOnly) && !actor) return json(401, { error: 'Sign in to manage linked packages.' });

    try {
        const pool = getPool();
        if (destinationsOnly) {
            const sourceIds = [...new Set(params.getAll('sourcePlanId'))];
            if (!sourceIds.length || sourceIds.length > MAX_PACKAGES || !sourceIds.every(isRecordId)) {
                return json(400, { error: `Select up to ${MAX_PACKAGES} saved plans.` });
            }
            const result = await listPackageDestinations(sourceIds, actor, pool, MAX_PACKAGES, load);
            if (result.forbidden) return json(403, { error: 'You can only link plans you created. Remove any shared plans from the selection and try again.' });
            if (result.nested) return json(409, { error: 'A plan that already contains linked packages can’t be added as a package.' });
            return json(200, result);
        }
        if (method === 'GET' && !choicesOnly) {
            const { rows } = await pool.query(`SELECT id, child_plan_id FROM plan_package_links
                WHERE parent_plan_id = $1 ORDER BY created_at, id`, [parentId]);
            const parent = rows.length || actor ? await load(`Sessions/${parentId}`) : null;
            if (parent) {
                return json(200, { canManage: canManagePackages(parent, actor), packages: await readPackageSummaries(rows, actor, pool, load) });
            }
            return json(200, { canManage: false, packages: [] });
        }

        const parent = await load(`Sessions/${parentId}`);
        if (!canManagePackages(parent, actor)) return json(403, { error: 'Only the plan creator can manage its linked packages.' });
        if (choicesOnly) return json(200, await listPackageChoices(parentId, actor, pool, load));

        const data = await request.json().catch(() => null);
        if (method === 'DELETE') {
            if (typeof data?.id !== 'string' || !uuid.test(data.id)) return json(400, { error: 'Select a linked package.' });
            await pool.query('DELETE FROM plan_package_links WHERE parent_plan_id = $1 AND id = $2', [parentId, data.id]);
            return json(200, { ok: true });
        }

        const childIds = Array.isArray(data?.planIds) ? [...new Set(data.planIds)] : [];
        if (!childIds.length || childIds.length > MAX_PACKAGES || childIds.some(id => !isRecordId(id) || id === parentId)) {
            return json(400, { error: 'Choose up to 25 other saved plans.' });
        }
        const plans = await readRecords('Sessions', childIds, load);
        if (!childIds.every(id => canManagePackages(plans.get(id), actor))) {
            return json(403, { error: 'You can only share packages from plans you created.' });
        }
        return await addLinks(pool, parentId, childIds);
    } catch {
        return json(503, { error: 'Linked packages are temporarily unavailable. Please try again.' });
    }
}

export default createPlanPackagesHandler();
export const config = { path: '/api/plan-packages' };

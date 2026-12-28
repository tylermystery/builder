// Publish a plan as a package: to the shop's team, or to the public catalog.
//   GET    /api/package-publications?planId=   how the plan is published now
//   POST   /api/package-publications?planId=   { audience, detail, name, description, discount }
//   DELETE /api/package-publications?planId=   take it out of the catalog and the team's list
import { getDatabase } from '@netlify/database';
import { canEditPackages, isRecordId, ITEMS_TABLE, listRecords, requestAirtable, savedPlan, shopRole, UNPUBLISHED } from './utils/plan-packages.mjs';
import { sharedPackageLinks } from './utils/shared-package-links.mjs';
import { getActor } from './plan-packages.js';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

async function writeAirtable(path, method, fields) {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}`, {
        method, headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields, typecast: true }), signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error('Could not update the catalog');
    return response.json();
}

function readSettings(data) {
    const name = typeof data?.name === 'string' ? data.name.trim() : '';
    const description = typeof data?.description === 'string' ? data.description.trim() : '';
    const discount = data?.discount === '' || data?.discount == null ? 0 : Number(data.discount);
    if (!['team', 'public'].includes(data?.audience)) return { error: 'Choose who can find this package.' };
    if (!['totals', 'full'].includes(data?.detail)) return { error: 'Choose what people can see.' };
    if (!name || name.length > 200) return { error: 'Give the package a name of up to 200 characters.' };
    if (description.length > 5000) return { error: 'Keep the description under 5,000 characters.' };
    if (!Number.isFinite(discount) || discount < 0 || discount > 100) return { error: 'The discount must be between 0 and 100.' };
    return { settings: { audience: data.audience, detail: data.detail, name, description, discount: Math.round(discount * 100) / 100 } };
}

/** The plan's catalog item. Looked up from the item's side, because plans don't store which item they became. */
async function findCatalogItem(planId, itemId, load) {
    const saved = isRecordId(itemId) ? await load(`${ITEMS_TABLE}/${itemId}`) : null;
    if (saved) return saved;
    const items = await listRecords(ITEMS_TABLE, `AND({Item Type}='Package', FIND('${planId}', ARRAYJOIN({SessionRecordID (from Session Record ID)})))`, load);
    return items.find(item => item.fields?.Status !== UNPUBLISHED) || items[0] || null;
}

const describe = row => row && { audience: row.audience, detail: row.detail, name: row.name, description: row.description, discount: Number(row.discount) || 0 };

export function createPublicationsHandler({ getPool = () => getDatabase().pool, load = requestAirtable, write = writeAirtable, authenticate = getActor, packageLinks = null } = {}) {
    return async request => {
        const { method } = request;
        if (!['GET', 'POST', 'DELETE'].includes(method)) return json(405, { error: 'Method not allowed.' });
        const planId = new URL(request.url).searchParams.get('planId');
        if (!isRecordId(planId)) return json(400, { error: 'Save the plan before publishing it.' });
        const actor = authenticate(request);
        if (!actor) return json(401, { error: 'Sign in to publish packages.' });
        try {
            const pool = getPool();
            const plan = await load(`Sessions/${planId}`);
            if (!await canEditPackages(plan, actor, load, pool)) return json(403, { error: 'Only people who can edit this plan can publish it.' });
            const storeId = plan.fields.Stores?.[0];
            const role = await shopRole(storeId, actor, pool, load);
            if (!role) return json(403, { error: 'Only the shop’s team can publish packages.' });
            const { rows: [current] } = await pool.query('SELECT * FROM package_publications WHERE plan_id = $1', [planId]);
            // Packages published before these settings existed are only in the catalog.
            const item = await findCatalogItem(planId, current?.item_id, load);
            const inCatalog = Boolean(item && item.fields?.Status !== UNPUBLISHED && (!current || current.audience === 'public'));

            if (method === 'GET') {
                const older = !current && inCatalog ? { audience: 'public', detail: 'totals', name: item.fields.Name || '', description: item.fields.Description || '',
                    discount: Number(savedPlan(plan).packageMetadata?.discount) || 0 } : null;
                return json(200, { publication: describe(current) || older, canPublishPublic: role === 'owner' });
            }

            if (inCatalog && role !== 'owner') return json(403, { error: 'Only people who can publish for the shop can change a catalog package.' });
            if (method === 'DELETE') {
                // Out of the catalog first: if that fails, the package stays published as it was.
                if (inCatalog) await write(`${ITEMS_TABLE}/${item.id}`, 'PATCH', { Status: UNPUBLISHED });
                await pool.query('DELETE FROM package_publications WHERE plan_id = $1', [planId]);
                return json(200, { publication: null, itemId: item?.id || null });
            }

            const { settings, error } = readSettings(await request.json().catch(() => null));
            if (error) return json(400, { error });
            if (settings.audience === 'public' && role !== 'owner') return json(403, { error: 'Only people who can publish for the shop can add packages to the catalog.' });
            const data = savedPlan(plan);
            await packageLinks?.sync(pool); // links made in other releases
            const { rows: links } = await pool.query('SELECT 1 FROM plan_package_links WHERE parent_plan_id = $1 LIMIT 1', [planId]);
            if (!Object.keys(data.lockedInItems || {}).length && !links.length) return json(400, { error: 'Add items or packages to this plan before publishing it.' });

            const save = itemId => pool.query(`INSERT INTO package_publications (plan_id, store_id, audience, detail, name, description, discount, item_id, published_by)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                ON CONFLICT (plan_id) DO UPDATE SET store_id = EXCLUDED.store_id, audience = EXCLUDED.audience, detail = EXCLUDED.detail, name = EXCLUDED.name,
                    description = EXCLUDED.description, discount = EXCLUDED.discount, item_id = EXCLUDED.item_id, published_by = EXCLUDED.published_by, updated_at = now()`,
            [planId, storeId, settings.audience, settings.detail, settings.name, settings.description, settings.discount, itemId, actor.id]);

            let record = null;
            if (settings.audience === 'public') {
                const fields = { Name: settings.name, Description: settings.description, 'Item Type': 'Package', Status: 'Available',
                    LinkedSession: [planId], Categories: 'Packages', Stores: plan.fields.Stores };
                record = item ? await write(`${ITEMS_TABLE}/${item.id}`, 'PATCH', fields) : await write(ITEMS_TABLE, 'POST', fields);
                await save(record.id);
            } else {
                if (inCatalog) await write(`${ITEMS_TABLE}/${item.id}`, 'PATCH', { Status: UNPUBLISHED });
                await save(item?.id || null);
            }
            return json(200, { publication: settings, itemId: record?.id || item?.id || null, ...(record ? { record: { id: record.id, fields: record.fields } } : {}) });
        } catch (error) {
            console.warn('[package-publications] Failed', { method, reason: error?.code || error?.message });
            return json(503, { error: 'Packages can’t be published right now. Please try again.' });
        }
    };
}

export default createPublicationsHandler({ packageLinks: sharedPackageLinks });
export const config = { path: '/api/package-publications' };

import { getDatabase } from '@netlify/database';
import jwt from 'jsonwebtoken';
import { MATURITY_BATCH_SIZE, sharedMaturityItemId } from '../../utils/itemMaturity.mjs';
import { canManagePackages as isPlanOwner, isRecordId, requestAirtable, savedPlan } from './utils/plan-packages.mjs';

const publicItemId = /^public-([1-9]\d{0,9})$/;
const customItemId = /^(?:manual-|ai-|solution-)[\w-]{1,140}$/;
const catalogTable = 'tblUA4uuS8IYlhKpD';
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

function authenticate(request) {
    const header = request.headers.get('authorization') || '';
    if (!header.startsWith('Bearer ') || !process.env.JWT_SECRET) return null;
    try {
        const { userId } = jwt.verify(header.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] });
        return isRecordId(userId) ? userId : null;
    } catch {
        return null;
    }
}

async function getTarget(pool, itemId, userId, load) {
    const publicId = Number(publicItemId.exec(itemId)?.[1]);
    if (!(publicId > 0 && publicId <= 2147483647)) return null;
    const { rows: [row] } = await pool.query(`SELECT store_id, catalog_item_id, catalog_status FROM public_items
        WHERE id = $1 AND NOT hidden`, [publicId]);
    if (!row) return null;
    if (!['none', 'recommended', 'published'].includes(row.catalog_status) &&
        !(userId && await canPublish([row.store_id], userId, load))) return null;
    return isRecordId(row.catalog_item_id) ? { itemId: row.catalog_item_id } : { itemId, storeIds: [row.store_id] };
}

async function canPublish(storeIds, userId, load) {
    if (!Array.isArray(storeIds)) return false;
    for (const storeId of new Set(storeIds.filter(isRecordId))) {
        const store = await load(`Stores/${storeId}`);
        const publishers = store?.fields?.PublishPermission;
        if (Array.isArray(publishers) && publishers.includes(userId)) return true;
    }
    return false;
}

async function getMaturityBatch(pool, itemIds, userId, load) {
    const publicIds = itemIds.filter(itemId => publicItemId.test(itemId))
        .map(itemId => Number(itemId.slice(7))).filter(id => id <= 2147483647);
    const publicItems = publicIds.length ? (await pool.query(`SELECT id, store_id, catalog_item_id, catalog_status
        FROM public_items WHERE id = ANY($1::integer[]) AND NOT hidden`, [publicIds])).rows : [];
    const primaryIds = new Map(itemIds.filter(itemId => !publicItemId.test(itemId)).map(itemId => [itemId, itemId]));
    const permissions = new Map();
    for (const row of publicItems) {
        if (!['none', 'recommended', 'published'].includes(row.catalog_status)) {
            if (!userId) continue;
            if (!permissions.has(row.store_id)) permissions.set(row.store_id, await canPublish([row.store_id], userId, load));
            if (!permissions.get(row.store_id)) continue;
        }
        const publicKey = `public-${row.id}`;
        primaryIds.set(publicKey, isRecordId(row.catalog_item_id) ? row.catalog_item_id : publicKey);
    }
    if (!primaryIds.size) return {};
    const { rows } = await pool.query('SELECT item_id, maturity FROM item_maturity WHERE item_id = ANY($1::text[])', [[...new Set(primaryIds.values())]]);
    const stored = new Map(rows.map(row => [row.item_id, row.maturity]));
    return Object.fromEntries([...primaryIds].map(([itemId, primaryId]) => [itemId, stored.get(primaryId) ?? null]));
}

export function createItemMaturityHandler({ getPool = () => getDatabase().pool, load = requestAirtable, getUserId = authenticate } = {}) {
    return async request => {
        if (!['GET', 'PUT'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        const params = new URL(request.url).searchParams;
        const itemIds = params.getAll('itemIds');
        if (request.method === 'GET' && itemIds.length) {
            if (itemIds.length > MATURITY_BATCH_SIZE || itemIds.some(itemId => !sharedMaturityItemId.test(itemId))) {
                return json(400, { error: 'Invalid item list.' });
            }
            try {
                const maturities = await getMaturityBatch(getPool(), [...new Set(itemIds)], getUserId(request), load);
                return json(200, { maturities });
            } catch {
                return json(503, { error: 'Shared maturity is temporarily unavailable. Please try again.' });
            }
        }
        const itemId = params.get('itemId');
        if (!itemId || !(isRecordId(itemId) || publicItemId.test(itemId) || customItemId.test(itemId))) {
            return json(400, { error: 'Invalid item.' });
        }
        const writing = request.method === 'PUT';
        const userId = writing || publicItemId.test(itemId) ? getUserId(request) : null;
        if (writing && !userId) return json(401, { error: 'Sign in to change shared maturity.' });
        const body = writing ? await request.json().catch(() => null) : null;
        if (writing && (!Number.isInteger(body?.maturity) || body.maturity < 0 || body.maturity > 100)) {
            return json(400, { error: 'Maturity must be a whole percentage from 0 to 100.' });
        }

        try {
            const pool = getPool();
            const target = publicItemId.test(itemId) ? await getTarget(pool, itemId, userId, load) : { itemId };
            if (!target) return json(404, { error: 'Item not found.' });
            const { rows: [current] } = await pool.query('SELECT maturity, owner_plan_id FROM item_maturity WHERE item_id = $1', [target.itemId]);
            if (!writing) return json(200, { maturity: current?.maturity ?? null });

            let ownerPlanId = null;
            if (customItemId.test(target.itemId)) {
                ownerPlanId = current?.owner_plan_id ?? body.planId;
                if (!isRecordId(ownerPlanId)) return json(403, { error: 'Save the custom item in a plan you own before setting its maturity.' });
                const plan = await load(`Sessions/${ownerPlanId}`);
                if (!isPlanOwner(plan, { id: userId })) {
                    return json(403, { error: 'Only the owner of the custom item’s plan can change its shared maturity.' });
                }
                const data = savedPlan(plan);
                if (!current && !Object.hasOwn(data.aiRecords || {}, target.itemId)) {
                    return json(403, { error: 'Add the custom item to your plan and save the plan first.' });
                }
            } else {
                const storeIds = target.storeIds ?? (await load(`${catalogTable}/${target.itemId}`))?.fields?.Stores;
                if (!await canPublish(storeIds, userId, load)) {
                    return json(403, { error: 'Only a publisher for this item’s store can change its shared maturity.' });
                }
            }

            const { rows } = await pool.query(`INSERT INTO item_maturity (item_id, maturity, owner_plan_id)
                VALUES ($1, $2, $3) ON CONFLICT (item_id) DO UPDATE SET maturity = EXCLUDED.maturity
                WHERE item_maturity.owner_plan_id IS NOT DISTINCT FROM EXCLUDED.owner_plan_id
                RETURNING maturity`, [target.itemId, body.maturity, ownerPlanId]);
            if (!rows.length) return json(409, { error: 'The item’s shared maturity changed. Reopen Edit Item and try again.' });
            return json(200, { maturity: rows[0].maturity });
        } catch {
            return json(503, { error: 'Shared maturity is temporarily unavailable. Please try again.' });
        }
    };
}

export default createItemMaturityHandler();
export const config = { path: '/api/item-maturity' };

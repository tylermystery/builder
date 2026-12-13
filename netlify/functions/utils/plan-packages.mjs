import { getPlanLineTotal, remainingCents } from '../../../utils/planPackageTotals.mjs';
import { paymentTotal } from '../../../utils/paymentHistory.mjs';
const ITEMS_TABLE = 'tblUA4uuS8IYlhKpD';
export const isRecordId = value => typeof value === 'string' && /^rec[A-Za-z0-9]{10,20}$/.test(value);

export function savedPlan(plan) {
    const data = JSON.parse(plan?.fields?.['Items with Variations'] || '{}');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid saved plan');
    return data;
}

export function canManagePackages(plan, actor) {
    if (!plan || !actor) return false;
    const members = plan.fields?.Collaborators;
    if (!Array.isArray(members) || !members.includes(actor.id)) return false;
    let data;
    try { data = savedPlan(plan); } catch { return false; }
    const creatorId = data.planActivity?.createdBy || members.find(isRecordId);
    if (creatorId !== actor.id) return false;
    const { leftCollaborators } = data;
    return !Array.isArray(leftCollaborators) || !leftCollaborators.includes(actor.id);
}

export async function requestAirtable(path, params) {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}${params ? `?${params}` : ''}`, {
        headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` },
        signal: AbortSignal.timeout(8000)
    });
    if (response.status === 404 && !params) return null;
    if (!response.ok) throw new Error('Could not read saved plans');
    return response.json();
}

export async function listRecords(table, filter, load = requestAirtable) {
    const params = new URLSearchParams({ filterByFormula: filter });
    const records = [];
    do {
        const page = await load(table, params);
        records.push(...page.records);
        if (!page.offset) return records;
        params.set('offset', page.offset);
    } while (true);
}

export async function readRecords(table, ids, load) {
    const uniqueIds = [...new Set(ids.filter(isRecordId))];
    const output = new Map();
    for (let start = 0; start < uniqueIds.length; start += 40) {
        const batch = uniqueIds.slice(start, start + 40);
        const formula = `OR(${batch.map(id => `RECORD_ID()='${id}'`).join(',')})`;
        for (const record of await listRecords(table, formula, load)) {
            if (batch.includes(record.id)) output.set(record.id, record);
        }
    }
    return output;
}

const firstLabel = (...labels) => labels.find(label => typeof label === 'string' && label.trim());
const planName = (plan, data) => firstLabel(data.eventDetails?.eventName, data.eventDetails?.['Event Name'], plan.fields?.Name, 'Untitled plan');

function includedEntries(data) {
    return Object.entries(data.lockedInItems || {}).filter(([, info]) => info && typeof info === 'object');
}

function received(fields) {
    try {
        const history = JSON.parse(fields.PaymentHistory || '[]');
        const payments = Array.isArray(history) ? history.filter(entry => entry && typeof entry === 'object') : [];
        if (payments.length) return paymentTotal(payments);
    } catch {}
    return Number(fields['Amount Received']) || 0;
}

export function summarizePackage(plan, data, records, discounts, variations) {
    const order = new Map((Array.isArray(data.planItemOrder) ? data.planItemOrder : []).map((id, index) => [id, index]));
    let subtotal = 0;
    let complete = true;
    const items = includedEntries(data).sort(([first], [second]) =>
        (order.get(first) ?? Infinity) - (order.get(second) ?? Infinity)
    ).map(([id, info]) => {
        const custom = data.aiRecords?.[id];
        const record = custom || records.get(id);
        const source = isRecordId(custom?.planSourceId) ? records.get(custom.planSourceId) : null;
        const sourceId = source?.id || custom?.planSourceId || id;
        const fields = { ...record?.fields };
        if (source && !info.generatedOptions) fields.Options = source.fields?.Options;
        if (info.generatedOptions) fields.Options = info.generatedOptions;
        const version = variations.get(String(info.variationId));
        const hasVersion = version && (version.catalog_item_id === sourceId || version.origin_item_id === sourceId)
            && version.store_id === plan.fields?.Stores?.[0];
        if (hasVersion) {
            if (version.name) fields.Name = version.name;
            if (version.price != null) fields.Price = version.price;
        }
        const iterationIndex = Number(data.activeVariationIndices?.[id]);
        const iteration = iterationIndex > 0 ? data.itemIterations?.[id]?.iterations?.[iterationIndex] : null;
        const discount = info.packageId ? discounts.get(info.packageId) : 0;
        const amount = getPlanLineTotal({ fields }, info, discount);
        if ((!record && info.overridePrice == null) || (info.variationId && !hasVersion && info.overridePrice == null)
            || (info.packageId && discount == null) || !Number.isFinite(amount)) complete = false;
        else subtotal += amount;
        return {
            name: firstLabel(iteration?.title, fields.Name, info.itemName, info.name, 'Unavailable item'),
            quantity: parseFloat(info.quantity) || 1
        };
    });

    return {
        name: planName(plan, data),
        items,
        dueCents: complete ? remainingCents(subtotal, received(plan.fields || {})) : null
    };
}

export async function readPackageSummaries(links, actor, pool, load = requestAirtable) {
    const plans = await readRecords('Sessions', links.map(link => link.child_plan_id), load);
    const sources = new Map();
    for (const plan of plans.values()) {
        try { sources.set(plan.id, savedPlan(plan)); } catch {}
    }
    const ids = new Set();
    const packageIds = new Set();
    const variationIds = new Set();
    for (const data of sources.values()) {
        for (const [id, info] of includedEntries(data)) {
            ids.add(id);
            ids.add(data.aiRecords?.[id]?.planSourceId);
            if (isRecordId(info.packageId)) packageIds.add(info.packageId);
            const versionId = Number(info.variationId);
            if (Number.isInteger(versionId) && versionId > 0 && versionId <= 2147483647) variationIds.add(versionId);
        }
    }

    const [records, versions] = await Promise.all([
        readRecords(ITEMS_TABLE, [...ids, ...packageIds], load),
        variationIds.size ? pool.query(`SELECT v.id, v.name, v.price, p.store_id, p.catalog_item_id, p.origin_item_id
            FROM item_variations v JOIN public_items p ON p.id = v.public_item_id
            WHERE v.id = ANY($1::int[]) AND p.hidden = false AND v.hidden = false AND v.status = 'approved'`, [[...variationIds]]) : { rows: [] }
    ]);
    const variations = new Map(versions.rows.map(version => [String(version.id), version]));
    const discountPlans = await readRecords('Sessions', [...packageIds].map(id => records.get(id)?.fields?.LinkedSession?.[0]), load);
    const discounts = new Map();
    for (const id of packageIds) {
        const record = records.get(id);
        const linkedId = record?.fields?.LinkedSession?.[0];
        if (!record || (linkedId && !discountPlans.has(linkedId))) continue;
        try {
            const data = savedPlan(discountPlans.get(linkedId));
            discounts.set(id, Number(data.packageMetadata?.discount ?? record.fields?.['Package Discount']) || 0);
        } catch {}
    }
    return links.map(link => {
        const plan = plans.get(link.child_plan_id);
        const data = sources.get(link.child_plan_id);
        if (!data) return { id: link.id, unavailable: true, items: [], dueCents: null };
        return {
            id: link.id,
            ...summarizePackage(plan, data, records, discounts, variations),
            ...(canManagePackages(plan, actor) ? { sourcePlanId: plan.id } : {})
        };
    });
}

export async function listPackageChoices(parentId, actor, pool, load = requestAirtable) {
    const { rows } = await pool.query(`SELECT parent_plan_id, child_plan_id FROM plan_package_links
        WHERE parent_plan_id = $1 OR child_plan_id = $1`, [parentId]);
    if (rows.some(row => row.child_plan_id === parentId)) return { nested: true, choices: [] };
    const excluded = new Set([parentId, ...rows.map(row => row.child_plan_id)]);
    const plans = await listRecords('Sessions', `FIND('${actor.id}', ARRAYJOIN({Collaborators}))`, load);
    const owned = plans.filter(plan => !excluded.has(plan.id) && canManagePackages(plan, actor));
    const parents = await pool.query('SELECT DISTINCT parent_plan_id FROM plan_package_links WHERE parent_plan_id = ANY($1::text[])', [owned.map(plan => plan.id)]);
    const bundled = new Set(parents.rows.map(row => row.parent_plan_id));
    return { choices: owned.filter(plan => !bundled.has(plan.id)).map(plan => ({ id: plan.id, name: planName(plan, savedPlan(plan)) }))
        .sort((first, second) => first.name.localeCompare(second.name)) };
}

export async function listPackageDestinations(sourceIds, actor, pool, maxPackages, load = requestAirtable) {
    const plans = await listRecords('Sessions', `FIND('${actor.id}', ARRAYJOIN({Collaborators}))`, load);
    const owned = plans.filter(plan => canManagePackages(plan, actor));
    const ownedIds = new Set(owned.map(plan => plan.id));
    if (!sourceIds.every(id => ownedIds.has(id))) return { forbidden: true };

    const { rows } = await pool.query(`SELECT parent_plan_id, child_plan_id FROM plan_package_links
        WHERE parent_plan_id = ANY($1::text[]) OR child_plan_id = ANY($1::text[])`, [[...ownedIds]]);
    const sources = new Set(sourceIds);
    const childrenByParent = new Map();
    const linkedChildren = new Set();
    for (const row of rows) {
        if (sources.has(row.parent_plan_id)) return { nested: true };
        linkedChildren.add(row.child_plan_id);
        const children = childrenByParent.get(row.parent_plan_id) || new Set();
        children.add(row.child_plan_id);
        childrenByParent.set(row.parent_plan_id, children);
    }
    const choices = owned.flatMap(plan => {
        if (sources.has(plan.id) || linkedChildren.has(plan.id)) return [];
        const children = childrenByParent.get(plan.id) || new Set();
        const toAdd = sourceIds.filter(id => !children.has(id)).length;
        if (!toAdd || children.size + toAdd > maxPackages) return [];
        return [{ id: plan.id, name: planName(plan, savedPlan(plan)), toAdd }];
    });
    return { choices: choices.sort((first, second) => first.name.localeCompare(second.name)) };
}

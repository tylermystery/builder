import { getPlanLineTotal, remainingCents } from '../../../utils/planPackageTotals.mjs';
import { richTextToPlain } from '../../../utils/richText.mjs';
import { packageDiscounts } from '../../../utils/packageInstances.mjs';
import { amountsDue, plansPaidTogether, whyNotPaidTogether } from '../../../utils/linkedPlanBilling.mjs';
import { guestRoleRecords } from './plan-guests.mjs';
import { paymentTotal } from '../../../utils/paymentHistory.mjs';
import { catalogRecordsFor, isShopItemId, readShopItems } from './package-catalog-items.mjs';
export const ITEMS_TABLE = 'tblUA4uuS8IYlhKpD';
export const UNPUBLISHED = 'Unavailable'; // the catalog status of a package that has been taken out
export const MAX_TREE = 200;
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

export async function listRecords(table, filter, load = requestAirtable, fields = []) {
    const params = new URLSearchParams({ filterByFormula: filter });
    fields.forEach(field => params.append('fields[]', field));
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

/**
 * Every confirmed item in a plan with its name, options and price. Catalog items use their newest
 * version, like the plan's total and checkout; `info.variationId` only affects the plan's own rows.
 */
function resolveLines(data, records, discounts) {
    const order = new Map((Array.isArray(data.planItemOrder) ? data.planItemOrder : []).map((id, index) => [id, index]));
    const discountFor = packageDiscounts(data.lockedInItems, id => discounts.get(id));
    let subtotal = 0;
    let complete = true;
    const lines = includedEntries(data).sort(([first], [second]) =>
        (order.get(first) ?? Infinity) - (order.get(second) ?? Infinity)
    ).map(([id, info]) => {
        const custom = data.aiRecords?.[id];
        const record = custom || records.get(id);
        const source = custom?.planSourceId ? records.get(custom.planSourceId) : null;
        const sourceId = source?.id || custom?.planSourceId || id;
        const fields = { ...record?.fields };
        if (typeof info.generatedOptions === 'string') fields.Options = info.generatedOptions;
        else if (isRecordId(source?.id)) fields.Options = source.fields?.Options;
        const iterationIndex = Number(data.activeVariationIndices?.[id]);
        const iteration = iterationIndex > 0 ? data.itemIterations?.[id]?.iterations?.[iterationIndex] : null;
        const discount = discountFor(info);
        const amount = getPlanLineTotal({ fields }, info, discount);
        if ((!record && info.overridePrice == null) || discount == null || !Number.isFinite(amount)) complete = false;
        else subtotal += amount;
        const quantity = parseFloat(info.quantity) || 1;
        return {
            id, info, fields, discount, quantity,
            itemId: records.has(sourceId) ? sourceId : null,
            name: firstLabel(iteration?.title, fields.Name, info.itemName, info.name, 'Unavailable item'),
            unitPrice: Number.isFinite(amount) ? amount / quantity : null
        };
    });
    return { lines, subtotal, complete };
}

const imageOf = fields => [fields['Image URL'], fields._customImages?.[0]?.url, fields._customImages?.[0]]
    .find(url => typeof url === 'string' && url.startsWith('https://'));

const publicItem = ({ name, quantity, itemId, fields }) => ({
    name, quantity, ...(itemId ? { itemId } : {}), ...(imageOf(fields) ? { image: imageOf(fields) } : {})
});

export function summarizePackage(plan, data, records, discounts) {
    const { lines, subtotal, complete } = resolveLines(data, records, discounts);
    return {
        name: planName(plan, data),
        items: lines.map(publicItem),
        dueCents: complete ? remainingCents(subtotal, received(plan.fields || {})) : null
    };
}

/** Is this person on the plan? Someone who left it no longer is. */
export function isPlanMember(plan, actor) {
    if (!plan || !actor || !plan.fields?.Collaborators?.includes(actor.id)) return false;
    try {
        const { leftCollaborators } = savedPlan(plan);
        return !Array.isArray(leftCollaborators) || !leftCollaborators.includes(actor.id);
    } catch { return false; }
}

/** Members can link packages, except people invited only to view. */
export async function canEditPackages(plan, actor, load = requestAirtable, pool = null) {
    if (canManagePackages(plan, actor)) return true;
    if (!isPlanMember(plan, actor)) return false;
    const permissions = await listRecords('Collaborator_Permissions', `FIND('${actor.id}', ARRAYJOIN({UserId}))`, load);
    if (pool) permissions.push(...await guestRoleRecords(actor.id, pool));
    const roles = permissions.filter(row => row.fields?.UserId?.includes(actor.id) && row.fields?.ProjectId?.includes(plan.id))
        .map(row => String(row.fields.Role || '').toLowerCase());
    return roles.every(role => role === 'editor' || role === 'owner');
}

/** 'owner' can publish for the shop, 'member' is on its team, otherwise null. */
export async function shopRole(storeId, actor, pool, load = requestAirtable) {
    if (!actor || !isRecordId(storeId)) return null;
    const store = await load(`Stores/${storeId}`);
    if (!store) return null;
    if (store.fields?.PublishPermission?.includes(actor.id)) return 'owner';
    const { rows } = await pool.query("SELECT 1 FROM store_members WHERE store_id = $1 AND user_id = $2 AND status = 'member'", [storeId, actor.id]);
    return rows.length ? 'member' : null;
}

/** All links below these plans, at any depth. */
export async function readPackageTree(rootIds, pool) {
    const { rows } = await pool.query(`WITH RECURSIVE tree AS (
            SELECT parent_plan_id, child_plan_id FROM plan_package_links WHERE parent_plan_id = ANY($1::text[])
            UNION
            SELECT below.parent_plan_id, below.child_plan_id FROM plan_package_links below JOIN tree ON below.parent_plan_id = tree.child_plan_id
        )
        SELECT links.id, links.parent_plan_id, links.child_plan_id, links.status, links.counts FROM plan_package_links links
        JOIN tree USING (parent_plan_id, child_plan_id) ORDER BY links.created_at, links.id`, [rootIds]);
    const children = new Map();
    for (const row of rows) children.set(row.parent_plan_id, [...(children.get(row.parent_plan_id) || []), row]);
    return children;
}

/** A plan and everything inside it, each plan once. */
export function plansWithin(planId, children) {
    const seen = new Set([planId]);
    for (const id of seen) for (const row of children.get(id) || []) seen.add(row.child_plan_id);
    return seen;
}

/** Every plan that already contains this one, directly or through other packages, and the plan itself. */
export async function readPlansContaining(planId, pool) {
    const { rows } = await pool.query(`WITH RECURSIVE above(plan_id) AS (
            SELECT $1::text
            UNION
            SELECT links.parent_plan_id FROM plan_package_links links JOIN above ON links.child_plan_id = above.plan_id
        ) SELECT plan_id FROM above`, [planId]);
    return new Set([planId, ...rows.map(row => row.plan_id)]);
}

const commentPrefix = /^\s*\[PLAN_COMMENT:[^\]]*\]\s*/;
const messageFields = ['SessionID', 'SenderID', 'SenderName', 'Content', 'Item Link', 'IsDeleted', 'Reactions', 'Timestamp', 'ParentMessageID'];

/** Comments on a plan or its items. General chat, system notes and task threads are not comments. */
async function readComments(planIds, load) {
    const comments = new Map([...planIds].map(id => [id, []]));
    const ids = [...comments.keys()];
    for (let start = 0; start < ids.length; start += 20) {
        const batch = ids.slice(start, start + 20);
        const messages = await listRecords('Messages', `OR(${batch.map(id => `FIND('${id}', {SessionID_Rollup})`).join(',')})`, load, messageFields);
        const isComment = new Set(messages.filter(({ fields }) => commentPrefix.test(fields?.Content || '') || fields?.['Item Link']?.length).map(message => message.id));
        for (const message of messages) {
            const { fields = {} } = message;
            const parentId = [].concat(fields.ParentMessageID || [])[0];
            if (fields.IsDeleted || fields.SenderID === 'system' || !(isComment.has(message.id) || isComment.has(parentId))) continue;
            if (/^\s*\[(?:CHAT_TASK|TASK):/.test(String(fields.Content || '').replace(commentPrefix, ''))) continue;
            for (const id of [].concat(fields.SessionID || [])) if (batch.includes(id)) comments.get(id).push(message);
        }
    }
    return comments;
}

function countReactions(data, comments) {
    const emojis = new Map();
    const add = (emoji, count = 1) => { if (typeof emoji === 'string' && emoji && count > 0) emojis.set(emoji, (emojis.get(emoji) || 0) + count); };
    for (const people of Object.values(data.itemReactions || {})) {
        for (const reactions of Object.values(people || {})) new Set([].concat(reactions || [])).forEach(emoji => add(emoji));
    }
    for (const { fields } of comments) {
        try { for (const [emoji, people] of Object.entries(JSON.parse(fields.Reactions || '{}'))) if (Array.isArray(people)) add(emoji, new Set(people).size); } catch {}
    }
    return emojis;
}

/** Load plans with their items priced, plus who each is published to and its comments. */
async function loadPlans(planIds, pool, load, readShop, withComments = true) {
    const [plans, publications] = await Promise.all([
        readRecords('Sessions', [...planIds], load),
        pool.query('SELECT plan_id, store_id, audience, detail, name, description, discount, item_id FROM package_publications WHERE plan_id = ANY($1::text[])', [[...planIds]])
    ]);
    const sources = new Map();
    for (const plan of plans.values()) {
        try { sources.set(plan.id, savedPlan(plan)); } catch {}
    }
    const ids = new Set();
    const packageIds = new Set();
    for (const data of sources.values()) {
        for (const [id, info] of includedEntries(data)) {
            ids.add(id);
            ids.add(data.aiRecords?.[id]?.planSourceId);
            if (isRecordId(info.packageId)) packageIds.add(info.packageId);
        }
        Object.keys(data.ideasItems || {}).filter(isShopItemId).forEach(id => ids.add(id));
    }

    const [records, shopItems, comments] = await Promise.all([
        readRecords(ITEMS_TABLE, [...ids, ...packageIds], load),
        readShop(ids, pool, [...plans.values()].map(plan => plan.fields?.Stores?.[0])),
        withComments ? readComments(sources.keys(), load).catch(() => null) : null // counts are extra: never lose the package over them
    ]);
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
    const published = new Map(publications.rows.map(row => [row.plan_id, { ...row, discount: Number(row.discount) || 0 }]));
    return new Map([...sources].map(([id, data]) => {
        const plan = plans.get(id);
        const catalog = catalogRecordsFor(plan, records, shopItems);
        const { lines, subtotal, complete } = resolveLines(data, catalog, discounts);
        return [id, {
            plan, data, lines,
            addOns: Object.entries(data.ideasItems || {}).filter(([itemId]) => isRecordId(itemId) || (isShopItemId(itemId) && catalog.has(itemId))),
            storeId: plan.fields?.Stores?.[0] || null, published: published.has(id),
            publication: published.get(id) || null, comments: comments?.get(id) || null,
            totalCents: complete ? Math.round(subtotal * 100) : null,
            dueCents: complete ? remainingCents(subtotal, received(plan.fields || {})) : null
        }];
    }));
}

/** What is still due on each plan and the linked plans paid with it, in cents, or null when an item's price is unknown. */
export async function readPlansDue(planIds, pool, load = requestAirtable, readShop = readShopItems) {
    const children = await readPackageTree(planIds, pool);
    const plans = await loadPlans(new Set(planIds.flatMap(id => [...plansWithin(id, children)])), pool, load, readShop, false);
    return new Map(planIds.filter(id => plans.has(id)).map(id => [id, amountsDue(plansPaidTogether(id, children, plans)
        .map(row => ({ totalCents: plans.get(row.id)?.totalCents ?? null, dueCents: plans.get(row.id)?.dueCents ?? null }))).totalDueCents]));
}

/**
 * What is paid at a plan's checkout: the plan itself and everything confirmed inside it.
 * `lines` has one row per linked plan, including what is inside it. `unknown` names plans whose
 * balance can't be worked out, which have to be fixed or moved to Ideas before anything is charged.
 */
export async function readPlanBill(planId, pool, load = requestAirtable, readShop = readShopItems) {
    const children = await readPackageTree([planId], pool);
    const links = children.get(planId) || [];
    if (!links.length) return null;
    const plans = await loadPlans(plansWithin(planId, children), pool, load, readShop, false);
    const own = plans.get(planId);
    if (!own) return null;
    const together = plansPaidTogether(planId, children, plans);
    if (together.length === 1) return null;
    const rows = together.map(({ id, via }) => ({ id, via, name: plans.has(id) ? planName(plans.get(id).plan, plans.get(id).data) : 'Unavailable plan',
        totalCents: plans.get(id)?.totalCents ?? null, dueCents: plans.get(id)?.dueCents ?? null }));
    return {
        rows,
        quote: {
            ownTotalCents: own.totalCents, ownDueCents: own.dueCents, ...amountsDue(rows),
            unknown: rows.filter(row => row.dueCents === null).map(row => row.name),
            lines: links.filter(link => together.some(row => row.via === link.id && row.id === link.child_plan_id)).map(link => {
                const inside = rows.filter(row => row.via === link.id);
                return { id: link.id, name: inside[0].name, inside: inside.slice(1).map(row => row.name),
                    dueCents: inside.some(row => row.dueCents === null) ? null : inside.reduce((total, row) => total + row.dueCents, 0) };
            })
        }
    };
}

/** Everything needed to describe these plans and whatever is inside them to one viewer. */
export async function openPackages(rootIds, actor, pool, load = requestAirtable, readShop = readShopItems) {
    const children = await readPackageTree(rootIds, pool);
    const ids = new Set(rootIds.flatMap(id => [...plansWithin(id, children)]));
    const tooMany = ids.size > MAX_TREE;
    const plans = await loadPlans(tooMany ? new Set([...rootIds, ...rootIds.flatMap(id => (children.get(id) || []).map(row => row.child_plan_id))]) : ids, pool, load, readShop);
    const teamStores = new Map();
    for (const { publication } of plans.values()) {
        if (publication?.audience === 'team' && !teamStores.has(publication.store_id)) {
            teamStores.set(publication.store_id, Boolean(await shopRole(publication.store_id, actor, pool, load)));
        }
    }

    /** 'member' and 'full' see the plan read-only, 'totals' sees items, 'private' only the name and numbers. */
    const access = id => {
        const { plan, publication } = plans.get(id) || {};
        if (isPlanMember(plan, actor)) return 'member';
        if (publication?.audience === 'public' || (publication && teamStores.get(publication.store_id))) return publication.detail;
        return 'private';
    };
    const sum = (planIds, key) => {
        let total = 0;
        for (const id of planIds) {
            const cents = plans.get(id)?.[key];
            if (!Number.isSafeInteger(cents)) return null;
            total += cents;
        }
        return total;
    };
    const activity = planIds => {
        const emojis = new Map();
        let comments = 0;
        for (const id of planIds) {
            const entry = plans.get(id);
            if (!entry) continue;
            for (const [emoji, count] of countReactions(entry.data, entry.comments || [])) emojis.set(emoji, (emojis.get(emoji) || 0) + count);
            comments = entry.comments && comments !== null ? comments + entry.comments.length : null;
        }
        const top = [...emojis].sort((first, second) => second[1] - first[1]).slice(0, 3).map(([emoji]) => emoji);
        return { reactions: [...emojis.values()].reduce((total, count) => total + count, 0), topEmojis: top, comments };
    };
    /** The plans paid with this one. Plans loaded without what is inside them stand alone. */
    const together = planId => (plans.has(planId) ? plansPaidTogether(planId, children, plans).map(row => row.id) : [planId]);
    const summary = (planId, linkId, level = access(planId)) => {
        const entry = plans.get(planId);
        if (!entry) return { id: linkId, unavailable: true, items: [], dueCents: null };
        const inside = plansWithin(planId, children);
        const member = level === 'member';
        const base = {
            id: linkId, name: planName(entry.plan, entry.data), dueCents: sum(together(planId), 'dueCents'), ...activity(inside)
        };
        if (level === 'private') return { ...base, private: true, items: [] };
        return {
            ...base,
            items: entry.lines.map(publicItem),
            packages: (children.get(planId) || []).map(row => row.child_plan_id === planId ? null : packageChip(row)).filter(Boolean),
            ...(member ? { sourcePlanId: planId, totalCents: sum(together(planId), 'totalCents') } : {})
        };
    };
    const packageChip = row => {
        const entry = plans.get(row.child_plan_id);
        if (!entry) return { id: row.id, unavailable: true };
        const visible = access(row.child_plan_id) !== 'private';
        return { id: row.id, name: planName(entry.plan, entry.data), ...(visible ? { count: entry.lines.length } : { private: true }), dueCents: sum(together(row.child_plan_id), 'dueCents'), ...(row.counts === false ? { status: 'idea' } : {}) };
    };
    return { plans, children, access, sum, activity, summary, packageChip, tooMany };
}

/**
 * The tiles for a plan's linked packages, and what they add to its total with each plan counted once.
 * `separate` says why a confirmed one is paid on its own instead: 'store' or 'package'.
 */
export async function readPackageSummaries(parent, links, actor, pool, load = requestAirtable, readShop = readShopItems) {
    const direct = links.map(link => link.child_plan_id);
    if (!links.length) return { packages: [], linkedDueCents: 0 };
    const view = await openPackages(direct, actor, pool, load, readShop);
    const storeId = parent.fields?.Stores?.[0] || null;
    const plans = new Map([...view.plans, [parent.id, { storeId }]]);
    const together = plansPaidTogether(parent.id, new Map(view.children).set(parent.id, links), plans).slice(1);
    return {
        packages: links.map(link => {
            const separate = whyNotPaidTogether({ ...link, counts: true }, plans, storeId);
            return { ...view.summary(link.child_plan_id, link.id), status: link.status || 'confirmed', counts: link.counts !== false, ...(separate ? { separate } : {}) };
        }),
        linkedDueCents: view.sum(together.map(row => row.id), 'dueCents')
    };
}

const text = value => typeof value === 'string' ? value.trim() : '';
const detailOf = (data, ...keys) => keys.map(key => text(data.eventDetails?.[key])).find(Boolean) || '';

/** The read-only plan behind a package shared with full detail. No payments or contact details. */
async function readFullPlan(entry, load) {
    const { plan, data, lines } = entry;
    const tasks = await listRecords('Tasks', `FIND('${plan.id}', ARRAYJOIN({ProjectId}))`, load);
    return {
        notes: lines.filter(line => text(line.info.note)).map(line => ({ item: line.name, text: text(line.info.note) })),
        schedule: lines.filter(line => line.info.itemDate || line.info.itemStartTime).map(line => ({
            item: line.name, date: text(line.info.itemDate), start: text(line.info.itemStartTime), end: text(line.info.itemEndTime)
        })),
        tasks: tasks.filter(task => task.fields?.ProjectId?.includes(plan.id) && task.fields?.Status !== 'archived').map(({ fields }) => ({
            name: text(fields.Name).replace(/^\[[^\]]*\]\s*/, '') || 'Untitled task', status: text(fields.Status), due: text(fields.DueDate)
        })),
        comments: (entry.comments || []).map(({ fields, createdTime }) => ({
            author: text(fields.SenderName) || 'Someone', at: fields.Timestamp || createdTime || '',
            text: text(fields.Content).replace(commentPrefix, '').replace(/^\s*\[IDEA\]\s*/, '').replace(/\[ATTACHMENTS:[\s\S]*\]\s*$/, '').trim()
        })).filter(comment => comment.text).sort((first, second) => String(second.at).localeCompare(String(first.at))).slice(0, 100)
    };
}

/** One linked package, opened. */
export async function readPackageDetail(linkId, actor, pool, load = requestAirtable, readShop = readShopItems) {
    const { rows } = await pool.query('SELECT id, child_plan_id FROM plan_package_links WHERE id = $1', [linkId]);
    if (!rows.length) return null;
    const planId = rows[0].child_plan_id;
    const view = await openPackages([planId], actor, pool, load, readShop);
    const entry = view.plans.get(planId);
    const level = view.access(planId);
    const summary = view.summary(planId, linkId, level);
    if (!entry || level === 'private') return summary;
    return {
        ...summary,
        description: entry.publication?.description || (level === 'totals' ? '' : richTextToPlain(detailOf(entry.data, 'goals', 'Goals'))),
        ...(level === 'totals' ? {} : { full: await readFullPlan(entry, load) })
    };
}

const instanceFields = ['Name', 'Description', 'Price', 'Options', 'Pricing Type', 'Headcount min', 'Item Type', 'Image URL', 'Media Tags',
    'Category', 'Categories', 'Subcategories', 'Curated Images', '_customImages', 'Duration (hours)', 'Capacity'];
const pickFields = fields => Object.fromEntries(instanceFields.filter(key => fields[key] != null).map(key => [key, fields[key]]));

/** A package in the catalog: what it contains, ready to be shown or added to a plan as a new instance. */
export async function readCatalogPackage(itemId, actor, pool, load = requestAirtable, readShop = readShopItems) {
    const item = await load(`${ITEMS_TABLE}/${itemId}`);
    if (!item || item.fields?.['Item Type'] !== 'Package' || item.fields?.Status === UNPUBLISHED) return null;
    const planId = item.fields.LinkedSession?.[0];
    if (!isRecordId(planId)) return null;
    const view = await openPackages([planId], actor, pool, load, readShop);
    const entry = view.plans.get(planId);
    if (!entry || view.tooMany) return null;
    const { publication } = entry;
    if (publication && publication.audience !== 'public') return null;
    const detail = publication?.detail || 'totals';
    const contentLine = line => ({
        id: line.id, quantity: line.quantity, options: line.info.selections || {}, selectedOptionIndex: line.info.selectedOptionIndex || 0,
        fields: { ...pickFields(line.fields), Name: line.name },
        ...(line.itemId ? { itemId: line.itemId } : {}),
        // Prices set by hand, and discounts from a package inside this plan, carry over as they are.
        ...(line.info.overridePrice != null || line.discount > 0 ? { overridePrice: line.unitPrice } : {})
    });
    const nested = (view.children.get(planId) || []).map(row => {
        const child = view.plans.get(row.child_plan_id);
        const totalCents = view.sum(plansWithin(row.child_plan_id, view.children), 'totalCents');
        const visible = child?.publication?.audience === 'public';
        const names = visible ? child.lines.map(line => line.quantity > 1 ? `${line.name} ×${line.quantity}` : line.name) : [];
        return {
            id: `package-${row.id}`, nested: true, quantity: 1, options: {}, selectedOptionIndex: 0,
            overridePrice: totalCents == null ? null : totalCents / 100,
            fields: { Name: child ? planName(child.plan, child.data) : 'Unavailable package', 'Item Type': 'Bookable Item',
                Description: names.length ? `Includes ${names.join(', ')}.` : 'An included package.' }
        };
    });
    const inside = plansWithin(planId, view.children);
    return {
        itemId, name: item.fields.Name || planName(entry.plan, entry.data), description: item.fields.Description || '',
        discount: publication ? publication.discount : Number(entry.data.packageMetadata?.discount ?? item.fields['Package Discount']) || 0,
        available: view.sum(inside, 'totalCents') !== null,
        tiers: Array.isArray(entry.data.packageMetadata?.tiers) ? entry.data.packageMetadata.tiers : [],
        includedItems: [...entry.lines.map(contentLine), ...nested],
        addOnItems: entry.addOns.map(([id, info]) => ({
            id, itemId: id, quantity: parseFloat(info?.quantity) || 1, options: info?.selections || {}
        })),
        ...view.activity(inside),
        detail,
        canLink: isPlanMember(entry.plan, actor), ...(isPlanMember(entry.plan, actor) ? { sourcePlanId: planId } : {}),
        ...(detail === 'full' ? { full: await readFullPlan(entry, load) } : {})
    };
}

/** Packages this person can link to a plan: plans they are on, and ones shared with their shop's team. */
export async function listPackageOptions(parent, actor, pool, load = requestAirtable) {
    const storeId = parent.fields?.Stores?.[0];
    const [blocked, linked, mine, role] = await Promise.all([
        readPlansContaining(parent.id, pool),
        pool.query('SELECT child_plan_id FROM plan_package_links WHERE parent_plan_id = $1', [parent.id]),
        listRecords('Sessions', `FIND('${actor.id}', ARRAYJOIN({Collaborators}))`, load),
        shopRole(storeId, actor, pool, load)
    ]);
    const unavailable = new Set([...blocked, ...linked.rows.map(row => row.child_plan_id)]);
    const plans = mine.filter(plan => isPlanMember(plan, actor) && !unavailable.has(plan.id) && !plan.fields?.Archived);
    const nested = await pool.query('SELECT parent_plan_id, COUNT(*)::int AS count FROM plan_package_links WHERE parent_plan_id = ANY($1::text[]) GROUP BY parent_plan_id', [plans.map(plan => plan.id)]);
    const nestedCounts = new Map(nested.rows.map(row => [row.parent_plan_id, row.count]));
    const options = plans.map(plan => {
        const data = savedPlan(plan);
        return { planId: plan.id, name: planName(plan, data), count: includedEntries(data).length + (nestedCounts.get(plan.id) || 0), kind: 'plan' };
    });
    if (role) {
        const known = new Set(options.map(option => option.planId));
        const { rows } = await pool.query("SELECT plan_id, name FROM package_publications WHERE store_id = $1 AND audience = 'team' ORDER BY name", [storeId]);
        options.push(...rows.filter(row => !known.has(row.plan_id) && !unavailable.has(row.plan_id)).map(row => ({ planId: row.plan_id, name: row.name, kind: 'team' })));
    }
    return options.sort((first, second) => first.name.localeCompare(second.name));
}

/** Can this person link that plan? Members can, and so can the shop's team once it is shared with them. */
export async function canLinkPlans(plans, actor, pool, load = requestAirtable) {
    const others = plans.filter(plan => !isPlanMember(plan, actor));
    if (!others.length) return true;
    const { rows } = await pool.query("SELECT plan_id, store_id FROM package_publications WHERE plan_id = ANY($1::text[]) AND audience = 'team'", [others.map(plan => plan.id)]);
    if (rows.length !== others.length) return false;
    for (const storeId of new Set(rows.map(row => row.store_id))) if (!await shopRole(storeId, actor, pool, load)) return false;
    return true;
}

/** Plans these packages could be added to, leaving out any that would make a loop. */
export async function listPackageDestinations(sourceIds, actor, pool, maxPackages, load = requestAirtable) {
    const plans = await listRecords('Sessions', `FIND('${actor.id}', ARRAYJOIN({Collaborators}))`, load);
    const mine = plans.filter(plan => isPlanMember(plan, actor));
    if (!sourceIds.every(id => mine.some(plan => plan.id === id))) return { forbidden: true };
    const inside = await readPackageTree(sourceIds, pool);
    const loops = new Set(sourceIds.flatMap(id => [...plansWithin(id, inside)]));
    const candidates = mine.filter(plan => !loops.has(plan.id) && !plan.fields?.Archived);
    const { rows } = await pool.query('SELECT parent_plan_id, child_plan_id FROM plan_package_links WHERE parent_plan_id = ANY($1::text[])', [candidates.map(plan => plan.id)]);
    const childrenByParent = new Map();
    for (const row of rows) childrenByParent.set(row.parent_plan_id, (childrenByParent.get(row.parent_plan_id) || new Set()).add(row.child_plan_id));
    const choices = candidates.flatMap(plan => {
        const children = childrenByParent.get(plan.id) || new Set();
        const toAdd = sourceIds.filter(id => !children.has(id)).length;
        return toAdd && children.size + toAdd <= maxPackages ? [{ id: plan.id, name: planName(plan, savedPlan(plan)), toAdd }] : [];
    });
    return { choices: choices.sort((first, second) => first.name.localeCompare(second.name)) };
}

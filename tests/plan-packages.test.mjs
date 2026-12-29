import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { createPlanPackagesHandler } from '../netlify/functions/plan-packages.js';
import { readLiveShopItems } from '../netlify/functions/utils/package-catalog-items.mjs';
import { summarizePackage } from '../netlify/functions/utils/plan-packages.mjs';
import { createPublicationsHandler } from '../netlify/functions/package-publications.js';
import checkoutEmails from '../netlify/functions/utils/checkout-emails.js';

const { getCheckoutItems } = checkoutEmails;
const owner = 'recOwner111111111';
const guest = 'recGuest111111111';
const parent = 'recParent11111111';
const child = 'recChild111111111';
const other = 'recOther111111111';
const catalog = 'recCatalog1111111';
const store = 'recStore111111111';
const link = '00000000-0000-0000-0000-000000000001';

function plan(id, creator, data = {}, fields = {}) {
    return { id, fields: { Name: id, Stores: [store], Collaborators: [creator], ...fields, 'Items with Variations': JSON.stringify({ planActivity: { createdBy: creator }, ...data }) } };
}

function fixture({ useActualAuth = false } = {}) {
    const plans = new Map([[parent, plan(parent, owner)], [child, plan(child, owner, {
        eventDetails: { eventName: 'Weekend trip', goals: 'Private notes' },
        lockedInItems: { [catalog]: { quantity: 2, note: 'Private item memo' } },
        ideasItems: { unpublishedIdea: {} }, userProfiles: { private: {} }
    }, { PaymentHistory: JSON.stringify([{ amount: 23 }, { amount: 50, status: 'voided' }]) })], [other, plan(other, guest)]]);
    const items = [{ id: catalog, fields: { Name: 'Kayak', Price: 50, Description: 'Private description' } }];
    const linkRow = { id: link, parent_plan_id: parent, child_plan_id: child };
    const rows = [linkRow];
    const operations = [];
    const publications = [];
    const team = new Set();
    const shopItems = [];
    const query = async (sql, args = []) => {
        operations.push(sql);
        if (sql.includes('RECURSIVE tree')) {
            const reached = new Set(args[0]);
            for (const id of reached) rows.filter(row => row.parent_plan_id === id).forEach(row => reached.add(row.child_plan_id));
            return { rows: rows.filter(row => reached.has(row.parent_plan_id)) };
        }
        if (sql.includes('RECURSIVE above')) {
            const reached = new Set([args[0]]);
            for (const id of reached) rows.filter(row => row.child_plan_id === id).forEach(row => reached.add(row.parent_plan_id));
            return { rows: [...reached].map(plan_id => ({ plan_id })) };
        }
        if (sql.includes('FROM package_publications WHERE store_id')) return { rows: publications.filter(row => row.store_id === args[0] && row.audience === 'team') };
        if (sql.includes("audience = 'team'")) return { rows: publications.filter(row => args[0].includes(row.plan_id) && row.audience === 'team') };
        if (sql.includes('FROM package_publications')) return { rows: publications.filter(row => args[0].includes(row.plan_id)) };
        if (sql.includes('FROM public_items')) return { rows: shopItems.filter(row => args[0].includes(row.id) || args[1].includes(row.catalog_item_id)) };
        if (sql.includes('FROM store_members')) return { rows: team.has(args[1]) ? [{}] : [] };
        if (sql.includes('FROM plan_package_links WHERE id')) return { rows: rows.filter(row => row.id === args[0]) };
        if (sql.includes('parent_plan_id = ANY')) return { rows: rows.filter(row => args[0].includes(row.parent_plan_id)) };
        if (sql.includes('FOR UPDATE')) return { rows: rows.filter(row => row.parent_plan_id === args[0] && row.id === args[1]).map(row => ({ ...row })) };
        if (sql.startsWith('SELECT') && sql.includes('FROM plan_package_links')) return { rows: rows.filter(row => row.parent_plan_id === args[0]) };
        if (sql.startsWith('UPDATE plan_package_links')) Object.assign(rows.find(row => row.id === args[0]), { status: args[1], counts: args[2] });
        return { rows: [] };
    };
    const messages = [];
    const permissions = [];
    const tasks = [];
    const handler = createPlanPackagesHandler({
        getPool: () => ({ query, connect: async () => ({ query, release() {} }) }),
        authenticate: useActualAuth ? undefined : request => request.headers.has('authorization') ? { id: request.headers.get('authorization') } : null,
        load: async (path, params) => {
            if (path.startsWith('Stores/')) return { id: store, fields: { PublishPermission: [] } };
            if (!params) return plans.get(path.split('/').at(-1)) || items.find(item => item.id === path.split('/').at(-1));
            const formula = params.get('filterByFormula');
            if (path === 'Messages') return { records: messages };
            if (path === 'Tasks') return { records: tasks };
            if (path === 'Collaborator_Permissions') return { records: permissions };
            const records = path === 'Sessions' ? [...plans.values()] : items;
            return { records: records.filter(record => formula.startsWith('FIND(')
                ? record.fields.Collaborators?.some(id => formula.includes(id)) : formula.includes(record.id)) };
        }
    });
    const request = ({ planId = parent, actor, method = 'GET', body, options = false, sourceIds, item, linkId } = {}) => {
        const params = new URLSearchParams(item ? { item } : linkId ? { link: linkId } : sourceIds ? { destinations: '1' } : { planId });
        sourceIds?.forEach(id => params.append('sourcePlanId', id));
        if (options) params.set('options', '1');
        return handler(new Request(`https://example.test/api/plan-packages?${params}`, {
            method, headers: actor ? { Authorization: actor } : {}, body: body && JSON.stringify(body)
        }));
    };
    return { request, plans, items, rows, operations, publications, team, messages, tasks, permissions, shopItems };
}

const quiet = { reactions: 0, topEmojis: [], comments: 0 };
const kayak = { name: 'Kayak', quantity: 2, itemId: catalog };
const nestedPlan = 'recNested11111111';
const linkTo = (rows, parentId, childId, number) => rows.push({ id: `00000000-0000-0000-0000-${String(number).padStart(12, '0')}`, parent_plan_id: parentId, child_plan_id: childId });
const publish = (publications, planId, audience, detail = 'totals', extra = {}) => publications.push({ plan_id: planId, store_id: store, audience, detail, name: planId, description: '', discount: '0', ...extra });

test('people who are not on a private plan see its name and numbers, never what is inside', async () => {
    const { request } = fixture();
    const response = await request();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const hidden = { id: link, name: 'Weekend trip', dueCents: 7700, ...quiet, private: true, items: [] };
    assert.deepEqual(await response.json(), { canManage: false, linkedDueCents: 7700, packages: [{ ...hidden, status: 'confirmed', counts: true }] });
    assert.deepEqual(await (await request({ linkId: link, actor: guest })).json(), hidden);
    const authorized = await (await request({ actor: owner })).json();
    assert.equal(authorized.canManage, true);
    assert.equal(authorized.packages[0].sourcePlanId, child);
    assert.deepEqual(authorized.packages[0].items, [kayak]);
});

test('stored links resolve the latest titles, contents and payments and flag unavailable plans', async () => {
    const { request, plans } = fixture();
    plans.set(child, plan(child, owner, {
        eventDetails: { eventName: 'Updated trip' },
        lockedInItems: { manualBoat: { quantity: 3, overridePrice: 30 } },
        aiRecords: { manualBoat: { fields: { Name: 'Canoe' } } }
    }, { 'Amount Received': 15 }));
    const updated = (await (await request({ actor: owner })).json()).packages[0];
    assert.deepEqual([updated.name, updated.items, updated.dueCents, updated.totalCents], ['Updated trip', [{ name: 'Canoe', quantity: 3 }], 7500, 9000]);
    plans.set(child, plan(child, owner, { lockedInItems: { a: { quantity: 1, overridePrice: 10 } } }, { 'Amount Received': 35 }));
    const overpaid = await (await request({ actor: owner })).json();
    assert.deepEqual([overpaid.packages[0].dueCents, overpaid.linkedDueCents], [-2500, -2500]);
    plans.delete(child);
    const gone = await (await request()).json();
    assert.deepEqual(gone.packages[0], { id: link, unavailable: true, items: [], dueCents: null, status: 'confirmed', counts: true });
    assert.equal(gone.linkedDueCents, null);
});

test('published packages show items and totals, or the read-only plan, but never payments', async () => {
    const { request, publications, tasks, messages } = fixture();
    publish(publications, child, 'public');
    tasks.push({ id: 'recTask', fields: { Name: 'Book the van', Status: 'pending', ProjectId: [child] } });
    messages.push({ id: 'recNote', fields: { SessionID: [child], SenderName: 'Sam', Content: '[PLAN_COMMENT:header] Looks great' } });
    let seen = await (await request({ linkId: link })).json();
    assert.deepEqual(seen.items, [kayak]);
    assert.equal(seen.full, undefined);
    assert.doesNotMatch(JSON.stringify(seen), /Private notes|Private item memo|Book the van|Looks great|totalCents|sourcePlanId/);
    publications[0].detail = 'full';
    seen = await (await request({ linkId: link })).json();
    assert.deepEqual(seen.full.notes, [{ item: 'Kayak', text: 'Private item memo' }]);
    assert.deepEqual(seen.full.tasks, [{ name: 'Book the van', status: 'pending', due: '' }]);
    assert.deepEqual(seen.full.comments, [{ author: 'Sam', at: '', text: 'Looks great' }]);
    assert.doesNotMatch(JSON.stringify(seen), /PaymentHistory|totalCents|recOwner/);
});

test('team packages open only for the shop’s team, who can link them without being on the plan', async () => {
    const { request, publications, team, plans, rows } = fixture();
    const mine = 'recGuestPlan11111';
    plans.set(mine, plan(mine, guest));
    publish(publications, child, 'team');
    const add = { planId: mine, method: 'POST', body: { planIds: [child] }, actor: guest };
    assert.equal((await request({ linkId: link, actor: guest }).then(response => response.json())).private, true);
    assert.equal((await request(add)).status, 403);
    assert.deepEqual((await (await request({ planId: mine, actor: guest, options: true })).json()).options.map(option => option.planId), [other]);
    team.add(guest);
    assert.deepEqual((await (await request({ linkId: link, actor: guest })).json()).items, [kayak]);
    assert.deepEqual((await (await request({ planId: mine, actor: guest, options: true })).json()).options.map(option => [option.planId, option.kind]), [[child, 'team'], [other, 'plan']]);
    assert.equal((await request(add)).status, 200);
    assert.equal(rows.length, 1);
});

test('packages nest, loops are refused at any depth, and shared plans count once', async () => {
    const { request, plans, rows, operations, messages } = fixture();
    const second = 'recSecond11111111';
    plans.set(second, plan(second, owner, { lockedInItems: { a: { quantity: 1, overridePrice: 10 } } }));
    plans.set(nestedPlan, plan(nestedPlan, owner, {
        lockedInItems: { b: { quantity: 1, overridePrice: 5 } },
        itemReactions: { b: { ann: ['👍', '🎉'], bo: ['👍'] } }
    }));
    linkTo(rows, parent, second, 2);
    linkTo(rows, child, nestedPlan, 3);
    linkTo(rows, second, nestedPlan, 4);
    messages.push(
        { id: 'recM1', fields: { SessionID: [nestedPlan], Content: '[PLAN_COMMENT:item:b] Nice', Reactions: '{"👍":["cy"]}' } },
        { id: 'recM2', fields: { SessionID: [nestedPlan], Content: 'A reply', ParentMessageID: 'recM1' } },
        { id: 'recM3', fields: { SessionID: [nestedPlan], Content: 'General chat' } },
        { id: 'recM4', fields: { SessionID: [nestedPlan], Content: '[PLAN_COMMENT:item:b] Gone', IsDeleted: true } }
    );
    const data = await (await request({ actor: owner })).json();
    assert.deepEqual(data.packages.map(pack => pack.dueCents), [8200, 1500]);
    assert.equal(data.linkedDueCents, 9200); // 7700 + 1000 + the shared 500 once
    assert.deepEqual(data.packages.map(pack => [pack.reactions, pack.comments, pack.topEmojis[0]]), [[4, 2, '👍'], [4, 2, '👍']]);
    assert.deepEqual(data.packages[0].packages, [{ id: rows[2].id, name: nestedPlan, count: 1, dueCents: 500 }]);

    // Credit on one plan comes off what the others owe, all the way up.
    plans.get(nestedPlan).fields['Amount Received'] = 25;
    const credited = await (await request({ actor: owner })).json();
    assert.deepEqual([credited.packages.map(pack => pack.dueCents), credited.linkedDueCents], [[5700, -1000], 6700]);

    const inserts = () => operations.filter(sql => sql.includes('INSERT')).length;
    for (const [planId, target] of [[child, parent], [nestedPlan, parent], [nestedPlan, child]]) {
        assert.equal((await request({ planId, actor: owner, method: 'POST', body: { planIds: [target] } })).status, 409);
    }
    assert.equal(inserts(), 0);
    assert.deepEqual((await (await request({ planId: nestedPlan, actor: owner, options: true })).json()).options, []);
});

test('collaborators can link their plans, but guests, viewers and self-links are refused', async () => {
    const { request, plans, permissions } = fixture();
    const add = { method: 'POST', body: { planIds: [child] } };
    assert.equal((await request(add)).status, 401);
    assert.equal((await request({ ...add, actor: guest })).status, 403);
    assert.equal((await request({ ...add, actor: owner, body: { planIds: [other] } })).status, 403);
    assert.equal((await request({ ...add, actor: owner, body: { planIds: [parent] } })).status, 400);
    plans.get(parent).fields.Collaborators.push(guest);
    assert.equal((await request({ ...add, actor: guest })).status, 403); // not on the package's plan
    plans.get(child).fields.Collaborators.push(guest);
    assert.equal((await request({ ...add, actor: guest })).status, 200);
    permissions.push({ fields: { UserId: [guest], ProjectId: [parent], Role: 'Viewer' } });
    assert.equal((await request({ ...add, actor: guest })).status, 403);
    assert.equal((await request({ method: 'DELETE', body: { id: link }, actor: guest })).status, 403);
    assert.equal((await request({ method: 'DELETE', body: { id: link }, actor: owner })).status, 200);
});

test('a catalog package carries what a new instance needs, with nested packages as one priced item', async () => {
    const { request, plans, rows, items, publications } = fixture();
    const item = 'recPackage1111111';
    items.push({ id: item, fields: { Name: 'Trip package', 'Item Type': 'Package', Status: 'Available', LinkedSession: [child] } });
    plans.set(nestedPlan, plan(nestedPlan, owner, { lockedInItems: { b: { quantity: 2, overridePrice: 5, note: 'secret' } } }));
    linkTo(rows, child, nestedPlan, 3);
    publish(publications, child, 'public', 'totals', { discount: '10.00' });
    const found = await (await request({ item })).json();
    assert.equal(found.discount, 10);
    assert.deepEqual(found.includedItems.map(ref => [ref.fields.Name, ref.quantity, ref.overridePrice, ref.nested]), [['Kayak', 2, undefined, undefined], [nestedPlan, 1, 10, true]]);
    assert.doesNotMatch(JSON.stringify(found), /secret|Private item memo|sourcePlanId/);
    publications[0].audience = 'team';
    assert.equal((await request({ item })).status, 404);
});

test('items from the shop’s own catalog carry their newest name, photo, options and price into packages', async () => {
    const { request, plans, items, publications, shopItems } = fixture();
    const item = 'recPackage1111111';
    const photo = 'https://example.test/meal.png';
    items.push({ id: item, fields: { Name: 'Full day', 'Item Type': 'Package', Status: 'Available', LinkedSession: [child] } });
    const shopItem = (id, extra) => ({ id, store_id: store, catalog_item_id: null, catalog_status: 'published', author_id: guest,
        name: `Item ${id}`, description: '', image_url: null, price: '0', data: { fields: { Price: 0 } }, version: null, ...extra });
    shopItems.push(
        shopItem(15, { name: 'Old meals', version: { name: 'Meal packs', price: '15', data: { photos: [{ url: photo }], options: '[Add-ons] (optional)\nSnack [price: +5]\nDrink [price: +3]' } } }),
        shopItem(12, { image_url: photo, data: null, price: '30' }),
        shopItem(9, { catalog_status: 'pending' }),
        shopItem(40, { catalog_item_id: catalog, version: { name: 'Sea kayak', price: '60', data: null } })
    );
    const contents = lockedInItems => plans.set(child, plan(child, owner, { lockedInItems, ideasItems: { 'public-12': {}, 'public-9': {} } }));
    contents({ 'public-15': { quantity: 2, variationId: 1, selections: { group0: [0, 1] } }, 'public-12': { quantity: 2 }, [catalog]: { quantity: 1, variationId: null } });
    publish(publications, child, 'public');
    let found = await (await request({ item })).json();
    assert.equal(found.available, true);
    assert.deepEqual(found.includedItems.map(ref => [ref.itemId, ref.fields.Name, ref.fields.Price, ref.fields._customImages?.[0].url]),
        [['public-15', 'Meal packs', '15', photo], ['public-12', 'Item 12', '30', photo], [catalog, 'Sea kayak', '60', undefined]]);
    assert.deepEqual(found.addOnItems.map(ref => ref.id), ['public-12']);
    const linked = (await (await request({ actor: owner })).json()).packages[0];
    assert.equal(linked.totalCents, 16600); // (15 + 5 + 3) × 2 + 30 × 2 + 60
    assert.equal(linked.items[0].image, photo);

    // An idea still awaiting review stays hidden unless its author is on the plan.
    contents({ 'public-9': { quantity: 1 } });
    found = await (await request({ item })).json();
    assert.deepEqual([found.available, found.includedItems[0].fields.Name], [false, 'Unavailable item']);
    plans.get(child).fields.Collaborators.push(guest);
    assert.equal((await (await request({ item })).json()).available, true);
});

test('previews read shop items from the live catalog at their newest version', async () => {
    const asked = [];
    const version = { id: 7, name: 'New', price: '9', imageUrl: 'https://example.test/new.png', data: null };
    const fetchCatalog = async storeId => { asked.push(storeId); return [{ id: 15, storeId, catalogStatus: 'published', name: 'Old', price: '0', data: { fields: {} }, currentVariationId: 7, variations: [version] }, { id: 16, storeId, variations: [] }]; };
    const rows = await readLiveShopItems(new Set(['public-15', catalog]), null, [store, store, undefined], fetchCatalog);
    assert.deepEqual(asked, [store]);
    assert.deepEqual(rows.map(row => [row.id, row.version.name, row.version.price, row.version.image_url]), [[15, 'New', '9', version.imageUrl]]);
    assert.deepEqual(await readLiveShopItems(new Set([catalog]), null, [store], fetchCatalog), []);
    assert.equal(asked.length, 1);
});

test('destinations leave out the sources, plans they contain, full plans, and ones already linked', async () => {
    const { request, plans, rows } = fixture();
    const available = 'recAvailable11111';
    const full = 'recFull1111111111';
    const nested = 'recNested11111111';
    for (const [id, name] of [[available, 'Available'], [full, 'Full'], [nested, 'Nested']]) {
        plans.set(id, plan(id, owner, {}, { Name: name }));
    }
    rows.push({ parent_plan_id: child, child_plan_id: nested });
    for (let index = 0; index < 25; index++) rows.push({ parent_plan_id: full, child_plan_id: `child-${index}` });

    assert.deepEqual(await (await request({ sourceIds: [child], actor: owner })).json(), {
        choices: [{ id: available, name: 'Available', toAdd: 1 }]
    });
    assert.equal((await request({ sourceIds: [child] })).status, 401);
    assert.equal((await request({ sourceIds: [child, other], actor: owner })).status, 403);
    assert.equal((await request({ sourceIds: [], actor: owner })).status, 400);
});

test('a destination that already links part of a selection can still add the remaining plans', async () => {
    const { request, plans, operations } = fixture();
    const second = 'recSecond11111111';
    plans.set(second, plan(second, owner));
    assert.deepEqual(await (await request({ sourceIds: [child, second], actor: owner })).json(), {
        choices: [{ id: parent, name: parent, toAdd: 1 }]
    });
    assert.equal((await request({ method: 'POST', actor: owner, body: { planIds: [child, second] } })).status, 200);
    assert.equal(operations.filter(sql => sql.includes('INSERT INTO plan_package_links')).length, 1);
});

test('legacy creator records still load destinations while unrelated malformed and departed plans stay out', async () => {
    const { request, plans } = fixture();
    const legacy = 'recLegacy11111111';
    const broken = 'recBroken11111111';
    const departed = 'recDeparted111111';
    plans.set(child, plan(child, owner, { planActivity: { createdBy: null } }));
    plans.set(legacy, plan(legacy, owner, { planActivity: { createdBy: null } }, { Name: 'Legacy destination' }));
    const malformed = plan(broken, owner);
    malformed.fields['Items with Variations'] = '{';
    plans.set(broken, malformed);
    plans.set(departed, plan(departed, owner, { leftCollaborators: [owner] }));
    assert.deepEqual(await (await request({ sourceIds: [child], actor: owner })).json(), {
        choices: [{ id: legacy, name: 'Legacy destination', toAdd: 1 }]
    });
});

test('destination requests verify real app JWTs before listing plans', async () => {
    const previous = process.env.JWT_SECRET;
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    try {
        const { request } = fixture({ useActualAuth: true });
        const invalid = jwt.sign({ userId: owner }, process.env.JWT_SECRET, { algorithm: 'HS384' });
        assert.equal((await request({ sourceIds: [child], actor: `Bearer ${invalid}` })).status, 401);
        const valid = jwt.sign({ userId: owner }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1m' });
        assert.equal((await request({ sourceIds: [child], actor: `Bearer ${valid}` })).status, 200);
    } finally {
        if (previous === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previous;
    }
});

test('summary prices quantities, option modifiers, and discounts before subtracting payments', () => {
    const source = plan(child, owner, {}, { 'Amount Received': 15 });
    const data = {
        lockedInItems: { [catalog]: { quantity: 2, selections: { group0: 0, group1: 0 }, packageId: 'old-package' } }
    };
    const records = new Map([[catalog, { fields: { Name: 'Kayak', Price: 100, Options: '[Upgrade]\nDeluxe [price: +20]\n[Discount]\nEarly [price: -10%]' } }]]);
    const summary = summarizePackage(source, data, records, new Map([['old-package', 25]]));
    assert.deepEqual(summary.items, [{ name: 'Kayak', quantity: 2, itemId: catalog }]);
    assert.equal(summary.dueCents, 14700);
    assert.equal(summarizePackage(source, data, records, new Map()).dueCents, null);
});

test('a new instance’s discount applies only while all of its items are in the plan', () => {
    const tag = { id: 'one', name: 'Trip', discount: 50, size: 2 };
    const items = { a: { quantity: 1, overridePrice: 10, packageInstance: tag }, b: { quantity: 1, overridePrice: 30, packageInstance: tag } };
    const due = lockedInItems => summarizePackage(plan(child, owner), { lockedInItems }, new Map(), new Map()).dueCents;
    assert.equal(due(items), 2000);
    assert.equal(due({ a: items.a }), 1000);
    const receipt = lockedInItems => getCheckoutItems({ lockedInItems }).map(item => item.unitPrice);
    assert.deepEqual(receipt(items), [5, 15]);
    assert.deepEqual(receipt({ a: items.a }), [10]);
});

test('publishing checks the shop role, keeps team packages out of the catalog, and archives on unpublish', async () => {
    const { plans } = fixture();
    const saved = new Map();
    const writes = [];
    let publishers = [];
    const query = async (sql, args) => {
        if (sql.startsWith('SELECT * FROM package_publications')) return { rows: saved.has(args[0]) ? [saved.get(args[0])] : [] };
        if (sql.startsWith('INSERT')) saved.set(args[0], { plan_id: args[0], audience: args[2], detail: args[3], name: args[4], description: args[5], discount: args[6], item_id: args[7] });
        if (sql.startsWith('DELETE')) saved.delete(args[0]);
        return { rows: sql.includes('store_members') ? [{}] : [] };
    };
    const itemId = 'recPackage1111111';
    const catalogItem = { id: itemId, fields: {} };
    const handler = createPublicationsHandler({
        getPool: () => ({ query }), authenticate: request => request.headers.has('authorization') ? { id: request.headers.get('authorization') } : null,
        load: async (path, params) => params ? { records: path === 'tblUA4uuS8IYlhKpD' && catalogItem.fields.Name ? [catalogItem] : [] } : path.startsWith('Stores/') ? { id: store, fields: { PublishPermission: publishers } }
            : path.endsWith(itemId) ? catalogItem : plans.get(path.split('/').at(-1)),
        write: async (path, method, fields) => { writes.push([method, fields.Status]); if (!path.startsWith('Sessions')) Object.assign(catalogItem.fields, fields); return catalogItem; }
    });
    const send = async (method, body, actor = owner) => {
        const response = await handler(new Request(`https://example.test/?planId=${child}`, { method, headers: actor ? { Authorization: actor } : {}, body: body && JSON.stringify(body) }));
        return { status: response.status, data: await response.json() };
    };
    const settings = { audience: 'public', detail: 'totals', name: 'Trip', description: '', discount: '10' };
    assert.equal((await send('POST', settings, null)).status, 401);
    assert.equal((await send('POST', settings, guest)).status, 403);
    assert.equal((await send('POST', settings)).status, 403); // on the team, but can't publish for the shop
    assert.equal((await send('POST', { ...settings, audience: 'team' })).status, 200);
    assert.deepEqual(writes, []);
    publishers = [owner];
    assert.equal((await send('POST', { ...settings, discount: 101 })).status, 400);
    assert.equal((await send('POST', settings)).data.record.id, itemId);
    assert.deepEqual(writes, [['POST', 'Available']]);
    assert.equal((await send('GET')).data.publication.discount, 10);
    assert.equal((await send('DELETE')).status, 200);
    assert.deepEqual(writes.at(-1), ['PATCH', 'Unavailable']);
    assert.equal((await send('GET')).data.publication, null);
    // Publishing again reuses the plan's catalog item instead of making a second one.
    assert.equal((await send('POST', settings)).status, 200);
    assert.deepEqual(writes.at(-1), ['PATCH', 'Available']);
});


test('only confirmed plans for the same store count, and editors choose which are confirmed', async () => {
    const { request, plans, rows, publications } = fixture();
    const [second, elsewhere, shared] = ['recSecond11111111', 'recElsewhere11111', 'recShared11111111'];
    const costs = price => ({ lockedInItems: { a: { quantity: 1, overridePrice: price } } });
    plans.set(second, plan(second, owner, costs(10)));
    plans.set(elsewhere, plan(elsewhere, owner, costs(20), { Stores: ['recStore222222222'] }));
    plans.set(shared, plan(shared, owner, costs(40)));
    publish(publications, shared, 'team');
    linkTo(rows, parent, second, 2);
    linkTo(rows, parent, elsewhere, 3);
    linkTo(rows, parent, shared, 4);
    const read = async () => (await request({ actor: owner })).json();
    let data = await read();
    assert.equal(data.linkedDueCents, 8700); // 7700 + 1000
    assert.deepEqual(data.packages.map(pack => pack.separate), [undefined, undefined, 'store', 'package']);

    const change = (status, actor = owner, id = link) => request({ method: 'PATCH', actor, body: { id, status } });
    assert.equal((await change('idea', null)).status, 401);
    assert.equal((await change('idea', guest)).status, 403);
    assert.equal((await change('paid')).status, 400);
    assert.equal((await change('idea', owner, '00000000-0000-0000-0000-000000000099')).status, 404);
    // Done and Archived leave whether it counts as it was, like items.
    for (const [status, counts, due] of [['done', true, 8700], ['idea', false, 1000], ['archived', false, 1000], ['confirmed', true, 8700]]) {
        assert.equal((await change(status)).status, 200);
        data = await read();
        assert.deepEqual([data.packages[0].status, data.packages[0].counts, data.linkedDueCents], [status, counts, due]);
    }
});

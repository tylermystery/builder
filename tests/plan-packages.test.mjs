import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { createPlanPackagesHandler } from '../netlify/functions/plan-packages.js';
import { summarizePackage } from '../netlify/functions/utils/plan-packages.mjs';
import { combinedPackageCents, remainingCents } from '../utils/planPackageTotals.mjs';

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
    const query = async (sql, args = []) => {
        operations.push(sql);
        if (sql.includes('ORDER BY created_at')) return { rows: rows.filter(row => row.parent_plan_id === args[0]) };
        if (sql.includes('OR child_plan_id = ANY')) {
            return { rows: rows.filter(row => args[0].includes(row.parent_plan_id) || args[0].includes(row.child_plan_id)) };
        }
        if (sql.includes('OR child_plan_id')) {
            return { rows: rows.filter(row => row.parent_plan_id === args[0] || row.child_plan_id === args[0] || args[1]?.includes(row.parent_plan_id)) };
        }
        if (sql.includes('SELECT DISTINCT')) return { rows: rows.filter(row => args[0].includes(row.parent_plan_id)) };
        return { rows: [] };
    };
    const handler = createPlanPackagesHandler({
        getPool: () => ({ query, connect: async () => ({ query, release() {} }) }),
        authenticate: useActualAuth ? undefined : request => request.headers.has('authorization') ? { id: request.headers.get('authorization') } : null,
        load: async (path, params) => {
            if (!params) return plans.get(path.split('/').at(-1));
            const formula = params.get('filterByFormula');
            const records = path === 'Sessions' ? [...plans.values()] : items;
            return { records: records.filter(record => formula.startsWith('FIND(')
                ? record.fields.Collaborators?.some(id => formula.includes(id)) : formula.includes(record.id)) };
        }
    });
    const request = ({ planId = parent, actor, method = 'GET', body, choices = false, sourceIds } = {}) => {
        const params = new URLSearchParams(sourceIds ? { destinations: '1' } : { planId });
        sourceIds?.forEach(id => params.append('sourcePlanId', id));
        if (choices) params.set('choices', '1');
        return handler(new Request(`https://example.test/api/plan-packages?${params}`, {
            method, headers: actor ? { Authorization: actor } : {}, body: body && JSON.stringify(body)
        }));
    };
    return { request, plans, items, rows, operations };
}

test('shared parent exposes only the package summary, not the underlying plan data or link', async () => {
    const { request } = fixture();
    const response = await request();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), {
        canManage: false,
        packages: [{ id: link, name: 'Weekend trip', items: [{ name: 'Kayak', quantity: 2 }], dueCents: 7700 }]
    });
    const authorized = await (await request({ actor: owner })).json();
    assert.equal(authorized.canManage, true);
    assert.equal(authorized.packages[0].sourcePlanId, child);
});

test('stored links resolve the latest titles, contents and payments and flag unavailable plans', async () => {
    const { request, plans } = fixture();
    plans.set(child, plan(child, owner, {
        eventDetails: { eventName: 'Updated trip' },
        lockedInItems: { manualBoat: { quantity: 3, overridePrice: 30 } },
        aiRecords: { manualBoat: { fields: { Name: 'Canoe' } } }
    }, { 'Amount Received': 15 }));
    const updated = (await (await request()).json()).packages[0];
    assert.deepEqual(updated, { id: link, name: 'Updated trip', items: [{ name: 'Canoe', quantity: 3 }], dueCents: 7500 });
    plans.delete(child);
    assert.deepEqual((await (await request()).json()).packages[0], { id: link, unavailable: true, items: [], dueCents: null });
});

test('only creators can link their own plans, and self-links and nested bundles are rejected', async () => {
    const { request, operations } = fixture();
    const add = { method: 'POST', body: { planIds: [child] } };
    assert.equal((await request(add)).status, 401);
    assert.equal((await request({ ...add, actor: guest })).status, 403);
    assert.equal((await request({ ...add, actor: owner, body: { planIds: [other] } })).status, 403);
    assert.equal((await request({ ...add, actor: owner, body: { planIds: [parent] } })).status, 400);
    assert.equal((await request({ planId: child, actor: owner, method: 'POST', body: { planIds: [parent] } })).status, 409);
    assert.equal(operations.some(sql => sql.includes('INSERT')), false);
    assert.equal(await request({ ...add, actor: owner }).then(result => result.status), 200);
    assert.ok(operations.some(sql => sql.includes('ON CONFLICT (parent_plan_id, child_plan_id) DO NOTHING')));
    assert.equal((await request({ method: 'DELETE', body: { id: link }, actor: guest })).status, 403);
    assert.equal((await request({ method: 'DELETE', body: { id: link }, actor: owner })).status, 200);
    assert.ok(operations.some(sql => sql.includes('DELETE FROM plan_package_links WHERE parent_plan_id = $1 AND id = $2')));
});

test('the picker excludes linked plans, other creators, and plans already acting as parents', async () => {
    const { request, plans, rows } = fixture();
    const available = 'recAvailable11111';
    const bundle = 'recBundle11111111';
    plans.set(available, plan(available, owner, {}, { Name: 'Available plan' }));
    plans.set(bundle, plan(bundle, owner));
    rows.push({ parent_plan_id: bundle, child_plan_id: child });
    assert.deepEqual(await (await request({ choices: true, actor: owner })).json(), { choices: [{ id: available, name: 'Available plan' }] });
    assert.deepEqual(await (await request({ planId: child, choices: true, actor: owner })).json(), { nested: true, choices: [] });
});

test('destinations must belong to the creator and cannot be selected sources, nested packages, full, or already linked', async () => {
    const { request, plans, rows } = fixture();
    const available = 'recAvailable11111';
    const full = 'recFull1111111111';
    const nested = 'recNested11111111';
    for (const [id, name] of [[available, 'Available'], [full, 'Full'], [nested, 'Nested']]) {
        plans.set(id, plan(id, owner, {}, { Name: name }));
    }
    rows.push({ parent_plan_id: parent, child_plan_id: nested });
    for (let index = 0; index < 25; index++) rows.push({ parent_plan_id: full, child_plan_id: `child-${index}` });

    assert.deepEqual(await (await request({ sourceIds: [child], actor: owner })).json(), {
        choices: [{ id: available, name: 'Available', toAdd: 1 }]
    });
    assert.equal((await request({ sourceIds: [child] })).status, 401);
    assert.equal((await request({ sourceIds: [child, other], actor: owner })).status, 403);
    assert.equal((await request({ sourceIds: [parent], actor: owner })).status, 409);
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

test('summary prices selected versions, quantities, option modifiers, and discounts before subtracting payments', () => {
    const source = plan(child, owner, {}, { 'Amount Received': 15 });
    const data = {
        lockedInItems: { [catalog]: { quantity: 2, variationId: 11, selections: { group0: 0, group1: 0 }, packageId: 'old-package' } }
    };
    const records = new Map([[catalog, { fields: { Name: 'Base', Price: 50, Options: '[Upgrade]\nDeluxe [price: +20]\n[Discount]\nEarly [price: -10%]' } }]]);
    const versions = new Map([['11', { name: 'New version', price: 100, catalog_item_id: catalog, store_id: store }]]);
    const summary = summarizePackage(source, data, records, new Map([['old-package', 25]]), versions);
    assert.deepEqual(summary.items, [{ name: 'New version', quantity: 2 }]);
    assert.equal(summary.dueCents, 14700);
    assert.equal(summarizePackage(source, data, records, new Map(), versions).dueCents, null);
    assert.equal(summarizePackage(source, data, records, new Map([['old-package', 25]]), new Map()).dueCents, null);
});

test('combined balance does not offset a plan with another plan’s overpayment or silently omit unavailable packages', () => {
    const paidOff = remainingCents(50, 100);
    assert.equal(combinedPackageCents(2000, [{ dueCents: paidOff }, { dueCents: 3500 }]), 5500);
    assert.equal(combinedPackageCents(2000, [{ dueCents: null }]), null);
    assert.equal(combinedPackageCents(null, [{ dueCents: 2000 }]), null);
});

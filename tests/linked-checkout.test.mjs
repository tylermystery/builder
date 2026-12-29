import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amountsDue, plansPaidTogether, sharesAfterRefund, sharesFromMetadata, sharesToMetadata, splitPayment } from '../utils/linkedPlanBilling.mjs';
import { createLinkedCheckoutHandler } from '../netlify/functions/linked-checkout.mjs';

const plan = number => `rec${String(number).padStart(14, '0')}`;
const row = (number, totalCents, paidCents = 0) => ({ id: plan(number), totalCents, dueCents: totalCents - paidCents });
const parts = shares => shares.map(share => share.cents);
const total = shares => parts(shares).reduce((sum, cents) => sum + cents, 0);

test('one payment settles every plan, and credit is used for the ones that owe money', () => {
    const rows = [row(1, 10000), row(2, 5000, 2000), row(3, 4000, 5500)];
    assert.deepEqual(amountsDue(rows), { totalDueCents: 11500, depositCents: 2000 }); // 3500 + 0 (already past its deposit) - 1500 credit
    assert.deepEqual(splitPayment(rows, 11500), [{ planId: plan(1), cents: 10000 }, { planId: plan(2), cents: 3000 }, { planId: plan(3), cents: -1500 }]);
});

test('a part payment goes to the plan itself first, then to linked plans from oldest to newest', () => {
    const rows = [row(1, 10000), row(2, 5000), row(3, 5000)];
    assert.deepEqual(parts(splitPayment(rows, 4000)), [4000]);
    assert.deepEqual(parts(splitPayment(rows, 12000)), [10000, 2000]);
    assert.deepEqual(parts(splitPayment([row(1, 0), row(2, 5000)], 3000)), [0, 3000]);
    assert.deepEqual(parts(splitPayment([row(1, 1000, 3000), row(2, 5000)], 3000)), [-2000, 5000], 'credit on the plan itself');
});

test('a deposit covers every plan’s own deposit, so it is not asked for again', () => {
    const rows = [row(1, 10000), row(2, 5001), row(3, 2000, 700)];
    const { depositCents } = amountsDue(rows);
    assert.equal(depositCents, 3500 + 1750);
    const shares = splitPayment(rows, depositCents, { deposit: true });
    assert.deepEqual(parts(shares), [3500, 1750]);
    const after = rows.map((entry, index) => ({ ...entry, dueCents: entry.dueCents - (parts(shares)[index] || 0) }));
    assert.equal(amountsDue(after).depositCents, 0);
});

test('shares always add up to the payment and never overpay or overdraw a plan', () => {
    let seed = 7;
    const random = limit => (seed = (seed * 48271) % 2147483647) % limit;
    for (let round = 0; round < 3000; round++) {
        const rows = Array.from({ length: 1 + random(6) }, (_, index) => row(index + 1, random(20000), random(25000)));
        const { totalDueCents, depositCents } = amountsDue(rows);
        if (totalDueCents < 50) continue;
        const deposit = random(2) === 1;
        const amount = deposit && depositCents ? depositCents : 50 + random(totalDueCents - 49);
        const shares = splitPayment(rows, amount, { deposit });
        assert.equal(total(shares), amount);
        for (const { planId, cents } of shares) {
            const { dueCents } = rows.find(entry => entry.id === planId);
            assert.ok(dueCents < 0 ? cents === dueCents : cents >= 0 && cents <= dueCents);
        }
        const refund = random(amount + 1);
        assert.equal(total(sharesAfterRefund(shares, refund, amount + 300)), amount - refund);
        assert.ok(parts(sharesAfterRefund(shares, amount + 300, amount + 300)).every(cents => cents === 0), 'a full refund undoes everything');
        assert.deepEqual(sharesFromMetadata(sharesToMetadata(shares), amount), shares);
    }
});

test('the split fits in Stripe’s limits for the largest plan, and one that doesn’t add up is ignored', () => {
    const shares = Array.from({ length: 200 }, (_, index) => ({ planId: plan(index), cents: index % 2 ? -99999999 : 99999999 }));
    const metadata = sharesToMetadata(shares);
    assert.ok(Object.keys(metadata).length <= 30);
    assert.ok(Object.values(metadata).every(value => value.length <= 500));
    assert.deepEqual(sharesFromMetadata(metadata, 0), shares);
    assert.equal(sharesFromMetadata(metadata, 5), null);
    assert.equal(sharesFromMetadata({}, 5), null);
});

test('plans inside linked plans count once, unless they are ideas, published, or for another store', () => {
    const link = (parent, child, counts = true) => ({ id: `${parent}-${child}`, child_plan_id: plan(child), counts });
    const children = new Map([[plan(1), [link(1, 2), link(1, 3), link(1, 4, false)]], [plan(2), [link(2, 5), link(2, 6)]], [plan(3), [link(3, 5), link(3, 7)]], [plan(4), [link(4, 8)]]]);
    const plans = new Map([1, 2, 3, 4, 5, 6, 7, 8].map(number => [plan(number), { storeId: number === 6 ? 'other' : 'store', published: number === 7 }]));
    assert.deepEqual(plansPaidTogether(plan(1), children, plans), [{ id: plan(1), via: null }, { id: plan(2), via: '1-2' }, { id: plan(3), via: '1-3' }, { id: plan(5), via: '1-2' }]);
});

function checkout({ counts = true, childPrice = 50 } = {}) {
    const record = (id, name, price, paid = 0) => ({ id, fields: { Name: name, Stores: ['recStore111111111'], 'Amount Received': paid,
        'Items with Variations': JSON.stringify({ lockedInItems: { a: { quantity: 1, overridePrice: price, ...(price == null ? {} : { itemName: 'Item' }) } } }) } });
    const plans = [record(plan(1), 'Parent', 100), record(plan(2), 'June', childPrice), record(plan(3), 'July', 20, 35)];
    const links = [2, 3].map(number => ({ id: `link-${number}`, parent_plan_id: plan(1), child_plan_id: plan(number), counts: number === 2 ? counts : true }));
    const sent = [];
    const handler = createLinkedCheckoutHandler({
        getPool: () => ({ query: async (sql, [ids]) => ({ rows: sql.includes('RECURSIVE') ? links.filter(link => ids.includes(link.parent_plan_id)) : [] }) }),
        load: async (path, params) => ({ records: path === 'Sessions' ? plans.filter(entry => params.get('filterByFormula').includes(entry.id)) : [] }),
        readShop: async () => [],
        createIntent: async (body, split) => { sent.push({ body, shared: split(body.amount - (body.tip || 0), 0), split }); return Response.json({ clientSecret: 's' }); }
    });
    const get = async (id = 1) => (await handler(new Request(`https://x.test/api/linked-checkout?planId=${plan(id)}`))).json();
    const pay = async body => {
        const response = await handler(new Request('https://x.test/api/linked-checkout', { method: 'POST', body: JSON.stringify({ sessionId: plan(1), ...body }) }));
        return { status: response.status, data: await response.json() };
    };
    return { get, pay, plans, sent };
}

test('checkout lists each confirmed linked plan, and charges and divides what the server works out', async () => {
    const { get, pay, plans, sent } = checkout();
    const quote = await get();
    assert.deepEqual([quote.linked, quote.ownDueCents, quote.totalDueCents], [true, 10000, 13500]);
    assert.deepEqual(quote.lines.map(line => [line.name, line.dueCents]), [['June', 5000], ['July', -1500]]);
    assert.deepEqual(await get(2), { linked: false });

    // An amount that isn't what these plans come to is refused, not corrected.
    assert.equal((await pay({ pay: 'full', amount: 2500, expectedDueCents: 13500 })).status, 400);
    assert.equal((await pay({ pay: 'full', amount: 14000, tip: 500, expectedDueCents: 13500 })).status, 200);
    assert.equal(sent[0].body.amount, 14000);
    assert.equal(sent[0].shared.ownInCents, 10000);
    assert.deepEqual(sharesFromMetadata(sent[0].shared.metadata, 13500).map(share => share.cents), [10000, 5000, -1500]);
    // A promotion takes from the plan's own part, not from the linked plans.
    assert.deepEqual(sharesFromMetadata(sent[0].split(12500, 1000).metadata, 12500).map(share => share.cents), [9000, 5000, -1500]);

    assert.equal((await pay({ pay: 'custom', amount: 20000, expectedDueCents: 13500 })).status, 400);
    assert.equal((await pay({ pay: 'custom', amount: 2500, tip: 500, expectedDueCents: 13500 })).status, 200);
    assert.deepEqual(sharesFromMetadata(sent[1].shared.metadata, 2000).map(share => share.cents), [3500, -1500]);

    // Someone else paid part of June in the meantime.
    plans[1].fields['Amount Received'] = 10;
    const changed = await pay({ pay: 'full', expectedDueCents: 13500 });
    assert.deepEqual([changed.status, changed.data.quote.totalDueCents, sent.length], [409, 12500, 2]);
});

test('ideas are not charged, and nothing is charged while a price is unknown', async () => {
    const idea = checkout({ counts: false });
    assert.equal((await idea.get()).totalDueCents, 8500);
    const { get, pay, sent } = checkout({ childPrice: null });
    const quote = await get();
    assert.deepEqual([quote.unknown, quote.totalDueCents], [['June'], null]);
    assert.equal((await pay({ pay: 'full', expectedDueCents: null })).status, 409);
    assert.equal(sent.length, 0);
});

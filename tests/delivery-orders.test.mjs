// Orders from start to finish, on a real database. Runs only when one is given, and only a local one:
//   DELIVERY_TEST_DB=<connection string in .netlify/state.json while `netlify dev` runs, migrations applied>
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createDeliveryDesk } from '../netlify/functions/utils/delivery-desk.mjs';

const url = process.env.DELIVERY_TEST_DB;
const skip = !/@(localhost|127\.0\.0\.1):/.test(url || '') && 'needs a local database';
const pool = skip ? null : new pg.Pool({ connectionString: url, max: 1 });
after(() => pool?.end());

const run = randomUUID().slice(0, 6);
const [storeId, ann, bob] = [`rec${run}Shop0000`, `rec${run}Ann00000`, `rec${run}Bob00000`];
const store = { id: storeId, fields: { Name: 'Test Bodega', App_Pay_JSON: '{"venmo":"@bodega"}' } };
const places = { shop: { lat: 37.7969, lng: -122.2784, label: 'shop' }, near: { lat: 37.8, lng: -122.275, label: 'near' }, far: { lat: 37.95, lng: -122.3, label: 'far' } };
const emails = [];
const intents = new Map();
const stripe = { paymentIntents: {
    create: async input => { const intent = { id: `pi_${intents.size}_${run}`, status: 'requires_payment_method', client_secret: 'secret', ...input }; intents.set(intent.id, intent); return intent; },
    retrieve: async id => intents.get(id),
    cancel: async id => Object.assign(intents.get(id), { status: 'canceled' }),
} };
const account = { source: 'store', storeId, stripe, publishableKey: 'pk_test_x', test: true };
const desk = createDeliveryDesk({
    services: { rated: async () => {} },
    pool, live: true, secret: () => 'test', loadStore: async () => store, accounts: { forStore: async () => account, forOrder: async () => account },
    sendEmail: async (kind, details) => { emails.push({ kind, ...details }); }, find: async text => places[text] || null,
    soonest: async ({ people }) => (people[0] ? { userId: people[0].userId, minutes: 20, miles: 1 } : null),
});
const { customers, team, shop } = desk;
const settings = { enabled: true, address: 'shop', prepMinutes: 5, maxMiles: 3, baseFeeCents: 400, perMileCents: 100, minimumCents: 500, payInPerson: true };
const who = { name: 'Cy Customer', email: `${run}@example.com`, phone: '510 555 0100' };
const rejects = (work, status) => assert.rejects(work, error => error.status === status || assert.fail(`${error.status}: ${error.message}`));
const stockOf = async id => (await shop.view(storeId)).items.find(item => item.id === id).stock;
let item;
const order = async (extra = {}) => {
    const { quote } = await customers.quote({ storeId, address: 'near' });
    const input = { orderId: randomUUID(), key: randomUUID(), storeId, quote, items: [{ id: item.id, quantity: 1 }], method: 'venmo', tipCents: 200, totalCents: 1000 + 500 + 200, ...who, ...extra };
    return { input, ...await customers.order(input) };
};

test('deliveries', { skip }, async t => {
    await pool.query('UPDATE delivery_providers SET available_until = NULL'); // whoever earlier runs left available
    await t.test('setting up: a shop, an item, and people who need approval', async () => {
        await shop.saveSettings(store, { userId: ann }, settings);
        await shop.saveItem(storeId, { name: 'Print', priceCents: 1000, stock: 3 });
        await rejects(shop.saveItem(storeId, { name: 'Red wine', priceCents: 1000 }), 400);
        [item] = (await shop.view(storeId)).items;
        const details = { name: 'Ann Smith', phone: '5105550101', mode: 'bike', start: 'shop', radius: 3 };
        await team.save({ userId: ann, email: 'ann@x.test' }, details);
        await team.save({ userId: bob, email: 'bob@x.test' }, { ...details, name: 'Bob', mode: 'walk' });
        await rejects(team.available(ann, 2), 403);
        await rejects(customers.quote({ storeId, address: 'near' }), 409); // nobody yet
        for (const userId of [ann, bob]) {
            await pool.query(`INSERT INTO service_providers (user_id, name, email, phone, area_label, area_lat, area_lng, travel_miles) VALUES ($1, 'x', 'x@x.test', '5', 'x', 0, 0, 5)`, [userId]);
            await pool.query(`INSERT INTO service_certifications (user_id, service, status, certified_until) VALUES ($1, 'delivery', 'certified', now() + interval '1 year')`, [userId]);
            await rejects(team.available(userId, 2), 403); // certified, but the agreement isn't signed
            await pool.query('UPDATE service_providers SET agreement_version = 1 WHERE user_id = $1', [userId]);
            await team.available(userId, 2);
        }
        await rejects(team.save({ userId: ann, email: 'ann@x.test' }, { ...details, mode: 'car' }), 409); // no license or insurance seen
        await team.save({ userId: ann, email: 'ann@x.test' }, details);
        assert.equal((await team.view(ann)).me.ready, true); // changing details keeps it
    });

    await t.test('quotes: distance, signature and price are checked', async () => {
        await rejects(customers.quote({ storeId, address: 'far' }), 409);
        await rejects(customers.quote({ storeId, address: 'unknown' }), 400);
        assert.equal((await customers.quote({ storeId, address: 'near' })).feeCents, 500);
        await rejects(order({ quote: 'made-up' }), 409);
        await rejects(order({ totalCents: 1 }), 409);
        assert.equal(await stockOf(item.id), 3); // refused orders keep nothing
    });

    await t.test('a direct order, from placing to paying out', async () => {
        const { input, order: placed } = await order();
        assert.equal(placed.status, 'placed');
        assert.equal((await customers.order(input)).order.id, placed.id); // sent twice, ordered once
        assert.equal(await stockOf(item.id), 2);
        await rejects(customers.track({ orderId: placed.id, key: randomUUID() }), 404);
        assert.equal((await team.view(ann)).offers.length, 0); // not before the shop says yes
        await shop.accept(storeId, placed.id);
        await rejects(shop.accept(storeId, placed.id), 409);
        const [offer] = (await team.view(ann)).offers;
        assert.ok(!JSON.stringify(offer).includes('Cy Customer') && !JSON.stringify(offer).includes('"near"'));
        const takes = await Promise.allSettled([team.take(ann, placed.id), team.take(bob, placed.id)]);
        assert.deepEqual(takes.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
        const [driver, other] = takes[0].status === 'fulfilled' ? [ann, bob] : [bob, ann];
        assert.equal((await team.view(driver)).jobs[0].customer.address, 'near');
        await rejects(team.pickedUp(other, placed.id), 409);
        await team.giveBack(driver, placed.id);
        await team.take(ann, placed.id);
        await shop.ready(storeId, placed.id);
        await team.pickedUp(ann, placed.id);
        await rejects(team.giveBack(ann, placed.id), 409);
        await rejects(shop.cancel(storeId, placed.id), 409);
        const tracked = (await customers.track(input)).order;
        assert.equal(tracked.provider.name, 'Ann');
        assert.ok(tracked.etaAt && !JSON.stringify(tracked).includes('lat'));
        await team.location(ann, { lat: 37.798, lng: -122.277 });
        await team.delivered(ann, placed.id);
        assert.ok(!('customer' in (await team.view(ann)).done[0])); // the address is gone once delivered
        await rejects(customers.rate({ ...input, key: randomUUID(), stars: 5 }), 404);
        await rejects(customers.rate({ ...input, stars: 6 }), 400);
        assert.equal((await customers.rate({ ...input, stars: 2, comment: ' Late ' })).rated.comment, 'Late');
        await rejects(customers.rate({ ...input, stars: 5 }), 409); // once
        assert.equal((await customers.track(input)).providerRating.average, null); // one rating isn't a score
        await shop.paid(storeId, placed.id, 'Venmo');
        await rejects(shop.paid(storeId, placed.id, 'Venmo'), 409);
        const [owed] = (await shop.view(storeId)).owed;
        assert.equal(owed.cents, 700);
        await shop.paidOut(storeId, { userId: 'boss' }, { providerId: owed.userId, orders: owed.orders });
        assert.deepEqual((await team.view(ann)).earned, { owed: 0, paid: 700, deliveries: 1 });
        assert.deepEqual(emails.filter(({ order: about }) => about?.id === placed.id).map(({ kind }) => kind), ['placed', 'offer', 'offer', 'on-the-way', 'delivered']);
    });

    await t.test('a card order: counted once, and given up cleanly', async () => {
        const total = 1700 + Math.round(17 * 2.9 + 30);
        const { input, order: started, clientSecret } = await order({ method: 'card', totalCents: total });
        assert.equal(started.status, 'checkout');
        assert.equal(clientSecret, 'secret');
        assert.equal((await shop.view(storeId)).orders.some(({ id }) => id === started.id), false); // the shop sees it once paid
        const intent = [...intents.values()].at(-1);
        assert.equal(intent.amount, total);
        intent.status = 'succeeded';
        await Promise.all([customers.finish(input), desk.fromStripe(account, intent.id)]);
        assert.equal((await customers.track(input)).order.paymentStatus, 'paid');
        assert.equal(emails.filter(({ kind, order: about }) => kind === 'placed' && about.id === started.id).length, 1);
        await rejects(customers.cancel(input), 409);
        await shop.cancel(storeId, started.id);
        await rejects(shop.refunded(storeId, started.id), 409); // not in Stripe yet
        intent.latest_charge = { amount_refunded: total };
        await shop.refunded(storeId, started.id);
        assert.equal((await customers.track(input)).order.paymentStatus, 'refunded');
        assert.equal(await stockOf(item.id), 2);

        const second = await order({ method: 'card', totalCents: total });
        assert.equal(await stockOf(item.id), 1);
        assert.equal((await customers.finish(second.input, true)).order.status, 'expired');
        assert.equal([...intents.values()].at(-1).status, 'canceled');
        assert.equal(await stockOf(item.id), 2);
        assert.equal(await desk.fromStripe({ ...account, storeId: 'recOther' }, intent.id), false); // another store's account
    });

    await t.test('the last one sells once, and going offline forgets where someone was', async () => {
        await shop.saveItem(storeId, { id: item.id, name: 'Print', priceCents: 1000, stock: 1 });
        const both = await Promise.allSettled([order(), order()]);
        assert.deepEqual(both.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
        const { input } = both.find(({ status }) => status === 'fulfilled').value;
        await customers.cancel(input);
        assert.equal(await stockOf(item.id), 1);
        await team.location(bob, { lat: 37.798, lng: -122.277 });
        await team.available(bob, 0);
        await team.available(ann, 1);
        await pool.query("UPDATE service_certifications SET certified_until = now() WHERE user_id = $1", [ann]);
        assert.equal((await team.view(ann)).offers.length, 0);
        await rejects(customers.quote({ storeId, address: 'near' }), 409); // an ended certification takes no orders
        const { rows: [row] } = await pool.query('SELECT live_lat, live_at FROM delivery_providers WHERE user_id = $1', [bob]);
        assert.deepEqual(row, { live_lat: null, live_at: null });
    });
});

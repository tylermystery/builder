import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliveryAmounts, isOpenNow, minutesRange, needsAgeCheck } from '../utils/delivery.mjs';
import { findAddress, soonestDelivery } from '../netlify/functions/utils/delivery-travel.mjs';
import { buildDeliveryEmails } from '../netlify/functions/utils/delivery-email.mjs';
import { createDeliveryShopHandler } from '../netlify/functions/delivery-shop.mjs';
import { createDeliveryTeamHandler } from '../netlify/functions/delivery-team.mjs';
import { createStoreWebhookHandler } from '../netlify/functions/store-stripe-webhook.mjs';

const shop = { lat: 37.7969, lng: -122.2784 };
const drop = { lat: 37.8044, lng: -122.2712 };
const person = (userId, mode, extra = {}) => ({ userId, mode, active: 0, lat: 37.7975, lng: -122.277, ...extra });
const offline = async () => { throw new Error('offline'); };
const quiet = async (t, work) => { t.mock.method(console, 'warn', () => {}); return work(); };

test('totals add the card fee only for cards, and hours can pass midnight', () => {
    const order = { lines: [{ priceCents: 500, quantity: 2 }], feeCents: 400, tipCents: 200 };
    assert.equal(deliveryAmounts(order).totalCents, 1600);
    assert.equal(deliveryAmounts({ ...order, card: true }).totalCents, 1600 + 76);
    const late = { openFrom: '18:00', openUntil: '02:00' };
    assert.equal(isOpenNow(late, new Date('2027-01-02T09:00:00Z')), true); // 1 AM Pacific
    assert.equal(isOpenNow(late, new Date('2027-01-02T20:00:00Z')), false); // noon
    assert.equal(isOpenNow({}), true);
    assert.equal(minutesRange(27), '25–35 min');
});

test('things that need an age check are recognised', () => {
    for (const name of ['IPA six pack', 'Red wine', 'Cigarettes', 'Hard seltzer']) assert.equal(needsAgeCheck({ name }), true, name);
    for (const name of ['Ginger beer', 'Ceramic bowl', 'Original painting', 'Oat milk']) assert.equal(needsAgeCheck({ name }), false, name);
});

test('how someone travels decides the time, without routing too', t => quiet(t, async () => {
    const time = async mode => (await soonestDelivery({ shop, drop, people: [person('a', mode)] }, { fetcher: offline })).minutes;
    const [walk, bike, ebike] = [await time('walk'), await time('bike'), await time('ebike')];
    assert.ok(walk > bike && bike > ebike, `${walk} ${bike} ${ebike}`);
    const best = await soonestDelivery({ shop, drop, people: [person('walker', 'walk'), person('rider', 'ebike')] }, { fetcher: offline });
    assert.equal(best.userId, 'rider');
    const busy = await soonestDelivery({ shop, drop, people: [person('rider', 'ebike', { active: 2 }), person('free', 'bike')] }, { fetcher: offline });
    assert.equal(busy.userId, 'free');
    assert.equal(await soonestDelivery({ shop, drop, people: [] }), null);
}));

test('street times are used per way of travelling, with rounded coordinates and nothing else', async () => {
    const asked = [];
    const fetcher = async url => { asked.push(url); return Response.json({ code: 'Ok', durations: [[0, 600, 0], [600, 0, 0], [300, 0, 0]], distances: [[0, 1609.34, 0], [0, 0, 0], [500, 0, 0]] }); };
    const input = { shop, drop, people: [person('recSecret', 'walk', { lat: 37.79751234 })] };
    assert.deepEqual(await soonestDelivery(input, { fetcher }), { userId: 'recSecret', minutes: 5 + 3 + 10 + 3, miles: 1 });
    assert.equal((await soonestDelivery({ ...input, prepMinutes: 15 }, { fetcher })).minutes, 15 + 3 + 10 + 3); // the walk over overlaps with preparing
    assert.match(asked[0], /routed-foot/);
    assert.match(asked[0], /37\.7975[;?]/);
    assert.doesNotMatch(asked[0], /recSecret/);
});

test('an address nobody knows is different from a lookup that failed', async () => {
    const none = async url => Response.json(String(url).includes('census') ? { result: { addressMatches: [] } } : []);
    assert.equal(await findAddress('1 Nowhere Lane', { fetcher: none }), null);
    await assert.rejects(findAddress('534 2nd St Oakland', { fetcher: offline }));
});

test('emails escape what people typed and never share addresses between people', () => {
    const order = { id: 'abc', key: 'k', code: 'ABC', storeId: 'rec', storeName: 'Corner', lines: [{ name: '<b>Soup</b>', quantity: 1 }], address: '1 Main', totalCents: 900, earnCents: 500, tipCents: 0, miles: 1, quoted: '10–20 min', payName: 'Venmo', payMethod: 'venmo', paymentStatus: 'unpaid', name: 'Ann', shop: { name: 'Corner', address: '2 Main' } };
    const placed = buildDeliveryEmails('placed', { order, email: 'ann@example.com', phone: '5', store: { fields: { ContactEmail: 'shop@example.com' } } }, 'https://x.test');
    assert.deepEqual(placed.map(({ to }) => to), ['ann@example.com', 'shop@example.com']);
    assert.doesNotMatch(placed[0].html, /<b>Soup/);
    const offers = buildDeliveryEmails('offer', { order, people: [{ name: 'A', email: 'a@x.test' }, { name: 'B', email: 'b@x.test' }] }, 'https://x.test');
    assert.deepEqual(offers.map(({ to }) => to), ['a@x.test', 'b@x.test']);
    assert.ok(offers.every(({ html, text }) => !/1 Main|Ann/.test(html + text))); // the customer isn't named before someone takes it
});

const storeId = 'recStore1111111111'.slice(0, 17);
const post = (path, body) => new Request(`https://example.test/api/${path}`, { method: 'POST', body: JSON.stringify(body) });

test('only a store’s publishers reach its deliveries, and only platform publishers approve people', async () => {
    const desk = () => ({ shop: { view: async () => ({ ok: true }), accept: async () => {} }, team: { view: async () => ({ me: null }), people: async () => [], decide: async () => {} } });
    const refuse = async () => { throw Object.assign(new Error('no'), { status: 403 }); };
    const request = post('delivery-shop', { storeId, action: 'accept', orderId: 'x' });
    assert.equal((await createDeliveryShopHandler({ desk, authenticate: () => null })(request.clone())).status, 401);
    assert.equal((await createDeliveryShopHandler({ desk, authenticate: () => ({ userId: 'a' }), loadStore: refuse })(request.clone())).status, 403);
    assert.equal((await createDeliveryShopHandler({ desk, authenticate: () => ({ userId: 'a' }), loadStore: async () => ({}) })(request.clone())).status, 200);
    const decide = isPublisher => createDeliveryTeamHandler({ desk, authenticate: () => ({ userId: 'a' }), isPublisher: async () => isPublisher })(post('delivery-team', { action: 'decide', userId: 'b', status: 'approved' }));
    assert.equal((await decide(false)).status, 403);
    assert.equal((await decide(true)).status, 200);
});

test('a store’s Stripe events go to deliveries or tickets, never both', async () => {
    const seen = [];
    const desk = name => ({ fromStripe: async (account, id) => { seen.push(`${name}:${id}`); } });
    const send = metadata => createStoreWebhookHandler({ accounts: { readEvent: async () => ({ account: {}, event: { type: 'payment_intent.succeeded', data: { object: { id: 'pi_1', metadata } } } }) }, office: desk('tickets'), deliveries: desk('deliveries') })(post('x', {}), { params: { storeId } });
    await send({ deliveryOrderId: 'x' });
    await send({ ticketPlanId: 'y' });
    assert.deepEqual(seen, ['deliveries:pi_1', 'tickets:pi_1']);
});

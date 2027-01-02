// Local delivery: orders, the people who deliver, and what shops see. The three addresses in front of it
// are delivery.mjs (customers), delivery-team.mjs (people who deliver) and delivery-shop.mjs (publishers).
//
// An order: checkout (a card not paid yet) → placed → accepted by the shop → on_the_way → delivered, or
// cancelled / expired. Every step is one UPDATE that names the status it expects, so two people pressing
// at once can't both succeed, and whoever's update succeeded sends its email.
//
// Money goes straight to the shop: into its own Stripe account or by its own payment apps. What a person
// who delivers has earned is only recorded here; the shop pays them.
import { getDatabase } from '@netlify/database';
import jwt from 'jsonwebtoken';
import { deliveryAmounts, isOpenNow, MAX_PER_ITEM, MAX_RADIUS, minutesRange, MODES, needsAgeCheck } from '../../../utils/delivery.mjs';
import { sendDeliveryEmail } from './delivery-email.mjs';
import { createServicesDesk } from './services-desk.mjs';
import { addRating, isReady, readRating } from './services-store.mjs';
import { findAddress, soonestDelivery, straightMiles } from './delivery-travel.mjs';
import { directOptions } from './event-ticket-orders.mjs';
import { createStoreStripe } from './store-stripe.mjs';
import { airtable } from '../store-settings.mjs';

const fail = (status, message, extra) => { throw Object.assign(new Error(message), { status }, extra); };
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const MOST_ACTIVE = 3;
const FRESH = 10 * 60000; // how long a shared position is used
const HOLD = 20; // minutes to finish a card payment
const IN_PERSON = 'in-person';

const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const need = (value, max, message) => text(value, max) || fail(400, message);
const phoneOf = value => { const phone = text(value, 30); return phone.replace(/\D/g, '').length >= 10 ? phone : fail(400, 'Enter a phone number with its area code.'); };
const emailOf = value => { const email = text(value, 200).toLowerCase(); return EMAIL.test(email) ? email : fail(400, 'Enter a valid email address.'); };
const whole = (value, low, high, message) => { const number = Number(value); return value !== '' && value != null && Number.isInteger(number) && number >= low && number <= high ? number : fail(400, message); };
const decimal = (value, low, high, message) => { const number = Math.round(Number(value) * 10) / 10; return number >= low && number <= high ? number : fail(400, message); };
const firstName = name => String(name || '').split(' ')[0];

const shopOf = row => ({
    storeId: row.store_id, name: row.name, enabled: row.enabled, address: row.address, lat: row.lat, lng: row.lng, prepMinutes: row.prep_minutes,
    maxMiles: Number(row.max_miles), baseFeeCents: row.base_fee_cents, perMileCents: row.per_mile_cents, minimumCents: row.minimum_cents,
    payInPerson: row.pay_in_person, openFrom: row.open_from, openUntil: row.open_until, pickupNote: row.pickup_note,
});
const itemOf = row => ({ id: Number(row.id), name: row.name, description: row.description, priceCents: row.price_cents, image: row.image_url, stock: row.stock, active: row.active, catalogItemId: row.catalog_item_id });

/** Where someone is for matching: their shared position while it is recent, or else their starting point. */
function whereIs(row, now = Date.now()) {
    const live = row.live_at && now - new Date(row.live_at).getTime() < FRESH;
    return { lat: live ? row.live_lat : row.start_lat, lng: live ? row.live_lng : row.start_lng, live: Boolean(live) };
}
const personOf = row => ({ userId: row.user_id, mode: row.mode, radius: Number(row.radius_miles), active: Number(row.active_orders || 0), ...whereIs(row) });
const reaches = (person, ...places) => places.every(place => straightMiles(person, place) <= person.radius);

const PEOPLE = `SELECT p.*, (SELECT count(*) FROM delivery_orders o WHERE o.provider_user_id = p.user_id AND o.status IN ('accepted', 'on_the_way')) AS active_orders,
    ${isReady('p.user_id', "'delivery'")} AS ready FROM delivery_providers p`;
const AVAILABLE = `${PEOPLE} WHERE p.available_until > now() AND ${isReady('p.user_id', "'delivery'")}`;
const ORDERS = `SELECT o.*, p.name AS provider_name, p.phone AS provider_phone, p.mode AS provider_mode, p.live_at AS provider_live_at FROM delivery_orders o LEFT JOIN delivery_providers p ON p.user_id = o.provider_user_id`;

const baseOrder = row => ({
    id: row.id, code: row.id.slice(0, 8).toUpperCase(), storeId: row.store_id, storeName: row.store_name, status: row.status, lines: row.lines,
    createdAt: row.created_at, acceptedAt: row.accepted_at, pickedUpAt: row.picked_up_at, deliveredAt: row.delivered_at, etaAt: row.eta_at, ready: Boolean(row.ready_at), selfDelivered: row.self_delivered,
    miles: Number(row.miles), note: row.note, quoted: minutesRange(row.quoted_minutes), totalCents: row.total_cents, payMethod: row.pay_method, payName: row.pay_name, paymentStatus: row.payment_status, test: row.test,
});
const amountsOf = row => ({ itemsCents: row.items_cents, feeCents: row.delivery_fee_cents, tipCents: row.tip_cents, cardFeeCents: row.card_fee_cents });
/** What the customer sees: who is coming, never where they are. */
export const forCustomer = row => ({
    ...baseOrder(row), ...amountsOf(row), key: row.key, name: row.customer_name, address: row.address, refundedCents: row.refunded_cents,
    provider: row.provider_user_id ? { name: firstName(row.provider_name), mode: MODES[row.provider_mode]?.name, ...(['accepted', 'on_the_way'].includes(row.status) && { phone: row.provider_phone }) } : null,
});
const forShop = row => ({
    ...baseOrder(row), ...amountsOf(row), paidHow: row.paid_how, refundedCents: row.refunded_cents, byCard: Boolean(row.payment_intent_id),
    customer: { name: row.customer_name, email: row.customer_email, phone: row.customer_phone, address: row.address },
    provider: row.provider_user_id ? { name: row.provider_name, phone: row.provider_phone, mode: MODES[row.provider_mode]?.name } : null,
    providerPaidAt: row.provider_paid_at,
});
/** What someone who delivers sees. The address and customer only while the order is theirs to bring. */
function forProvider(row, shop) {
    const mine = Boolean(row.provider_user_id);
    const working = mine && ['accepted', 'on_the_way'].includes(row.status);
    const { note, totalCents, ...rest } = baseOrder(row);
    return {
        ...rest, earnCents: row.delivery_fee_cents + row.tip_cents, tipCents: row.tip_cents, items: row.lines.reduce((sum, { quantity }) => sum + quantity, 0), paidOut: Boolean(row.provider_paid_at),
        shop: shop && { name: shop.name, address: shop.address, pickupNote: shop.pickup_note },
        ...(!mine && { lines: undefined }),
        ...(working && { note, customer: { name: row.customer_name, phone: row.customer_phone, address: row.address }, collectCents: row.payment_status === 'unpaid' && row.pay_method === IN_PERSON ? totalCents : 0 }),
    };
}

export function createDeliveryDesk({
    pool = null, live = false, accounts = createStoreStripe(), loadStore = id => airtable(`Stores/${id}`), sendEmail = sendDeliveryEmail, services = createServicesDesk({ pool, live }),
    find = findAddress, soonest = soonestDelivery, secret = () => process.env.JWT_SECRET,
} = {}) {
    let opened = pool;
    const db = () => (opened ||= getDatabase().pool);
    const query = async (sql, args) => (await db().query(sql, args)).rows;
    const one = async (sql, args) => (await query(sql, args))[0] || null;
    const readOrder = id => one(`${ORDERS} WHERE o.id = $1`, [id]);

    async function transaction(work) {
        const client = await db().connect();
        try {
            await client.query('BEGIN');
            const result = await work(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally { client.release(); }
    }

    // Previews have their own orders and email nobody. An email that fails never undoes what was done.
    async function tell(kind, details) {
        if (!live) return;
        await sendEmail(kind, details).catch(error => console.error('[delivery] An email could not be sent.', { kind, name: error?.name, code: error?.code }));
    }

    const lookUp = async (address, missing = 'That address wasn’t found. Include the street number, city and ZIP code.') => {
        const place = await find(address).catch(error => {
            console.error('[delivery] An address could not be looked up.', { name: error?.name });
            return fail(503, 'Addresses can’t be looked up right now. Try again shortly.');
        });
        return place || fail(400, missing);
    };

    /** Whoever can be counted on now, with how much each already has. */
    const availablePeople = async () => (await query(AVAILABLE)).map(personOf).filter(({ active }) => active < MOST_ACTIVE);

    async function openShop(storeId) {
        const row = await one('SELECT * FROM delivery_shops WHERE store_id = $1 AND enabled', [storeId]);
        return row ? shopOf(row) : fail(404, 'This shop doesn’t offer delivery right now.');
    }

    async function waysToPay(shop, { inPerson = true } = {}) {
        const [store, account] = await Promise.all([loadStore(shop.storeId), accounts.forStore(shop.storeId)]);
        return {
            store, account: account && (live || account.test) ? account : null, // a preview never charges a real card
            direct: [...directOptions(store), ...(inPerson && shop.payInPerson ? [{ key: IN_PERSON, name: 'Pay in person', handle: 'Pay when your order arrives' }] : [])],
        };
    }

    const giveBackStock = async (client, row) => {
        for (const { id, quantity } of row.lines) await client.query('UPDATE delivery_items SET stock = stock + $2 WHERE id = $1 AND stock IS NOT NULL', [id, quantity]);
    };
    /** End an order that won't happen, and put its items back. Null when it has moved on meanwhile. */
    const endOrder = (id, from, to) => transaction(async client => {
        const { rows: [row] } = await client.query('UPDATE delivery_orders SET status = $3 WHERE id = $1 AND status = ANY($2) RETURNING *', [id, from, to]);
        if (row) await giveBackStock(client, row);
        return row || null;
    });

    async function announcePlaced(id) {
        const row = await readOrder(id);
        const store = live ? await loadStore(row.store_id).catch(() => null) : null;
        await tell('placed', { order: forCustomer(row), email: row.customer_email, phone: row.customer_phone, store });
    }

    /** Bring an order in line with its Stripe payment. */
    async function settle(row, intent) {
        if (intent.id !== row.payment_intent_id) return row;
        if (intent.status === 'canceled') { await endOrder(row.id, ['checkout'], 'expired'); return readOrder(row.id); }
        if (intent.status !== 'succeeded') return row;
        const placed = await one("UPDATE delivery_orders SET payment_status = 'paid', paid_how = 'Card', status = CASE WHEN status IN ('checkout', 'expired') THEN 'placed' ELSE status END WHERE id = $1 AND payment_status = 'unpaid' RETURNING id", [row.id]);
        if (placed) await announcePlaced(row.id);
        const refunded = intent.latest_charge?.amount_refunded || 0;
        if (refunded) await query("UPDATE delivery_orders SET refunded_cents = GREATEST(refunded_cents, $2), payment_status = CASE WHEN $2 >= total_cents THEN 'refunded' ELSE payment_status END WHERE id = $1", [row.id, refunded]);
        return readOrder(row.id);
    }
    const look = (stripe, id) => stripe.paymentIntents.retrieve(id, { expand: ['latest_charge'] });

    /** See how a card payment went. One nobody finished (or `giveUp`) is cancelled in Stripe first, so it can't be paid later. */
    async function check(row, giveUp) {
        if (!row.payment_intent_id) { if (giveUp) await endOrder(row.id, ['checkout'], 'expired'); return readOrder(row.id); }
        const account = await accounts.forOrder({ account: row.stripe_account, storeId: row.store_id });
        if (!account) { if (giveUp) await endOrder(row.id, ['checkout'], 'expired'); return readOrder(row.id); }
        let intent = await look(account.stripe, row.payment_intent_id);
        if (giveUp && !['succeeded', 'processing', 'canceled'].includes(intent.status)) {
            intent = await account.stripe.paymentIntents.cancel(row.payment_intent_id).catch(() => look(account.stripe, row.payment_intent_id));
        }
        return settle(row, intent);
    }

    async function sweep(storeId) {
        const stale = await query(`SELECT * FROM delivery_orders WHERE store_id = $1 AND status = 'checkout' AND created_at < now() - interval '${HOLD} minutes' ORDER BY created_at LIMIT 5`, [storeId]);
        await Promise.all(stale.map(row => check(row, true).catch(error => console.error('[delivery] An unfinished payment could not be checked.', { type: error?.type, name: error?.name }))));
    }

    async function customersOrder({ orderId, key }) {
        const row = UUID.test(orderId || '') && UUID.test(key || '') ? await readOrder(orderId) : null;
        return row && row.key === key ? row : fail(404, 'That order could not be found.');
    }

    /** When an order should arrive, from where the person bringing it is now. */
    async function refreshEta(row) {
        const [person, shop] = await Promise.all([one(`${PEOPLE} WHERE p.user_id = $1`, [row.provider_user_id]), one('SELECT * FROM delivery_shops WHERE store_id = $1', [row.store_id])]);
        if (!person || !shop) return;
        const pickedUp = row.status === 'on_the_way';
        const where = personOf(person);
        // Just picked up and not sharing a position: they are at the shop, not at their starting point.
        if (pickedUp && !where.live) Object.assign(where, { lat: shop.lat, lng: shop.lng });
        const waited = row.accepted_at ? (Date.now() - new Date(row.accepted_at).getTime()) / 60000 : 0;
        const best = await soonest({ shop, drop: row, people: [{ ...where, active: Math.max(0, where.active - 1) }], prepMinutes: row.ready_at ? 0 : Math.max(0, shop.prep_minutes - waited), pickedUp });
        if (best) await query("UPDATE delivery_orders SET eta_at = now() + $2 * interval '1 minute', eta_checked_at = now() WHERE id = $1", [row.id, best.minutes]);
    }
    const tryEta = row => refreshEta(row).catch(error => console.error('[delivery] An arrival time could not be worked out.', { name: error?.name }));

    async function offer(row) {
        const shop = await one('SELECT * FROM delivery_shops WHERE store_id = $1', [row.store_id]);
        const near = (await query(AVAILABLE)).filter(person => personOf(person).active < MOST_ACTIVE && reaches(personOf(person), shop, row));
        await tell('offer', { order: forProvider({ ...row, provider_user_id: null }, shop), people: near.map(({ name, email }) => ({ name, email })) });
    }

    const canRate = row => row.status === 'delivered' && Boolean(row.provider_user_id) && Date.now() - new Date(row.delivered_at) < 60 * 86400000;

    const customers = {
        /** Where a place is, for finding providers near it. */
        place: text => lookUp(String(text).slice(0, 200), 'That place wasn’t found. Try a ZIP code, or a city and state.'),

        /** Shops that deliver, and whether anyone can right now. */
        async shops() {
            const [rows, people] = await Promise.all([query('SELECT * FROM delivery_shops WHERE enabled ORDER BY name'), availablePeople()]);
            return rows.map(shopOf).map(shop => ({
                storeId: shop.storeId, name: shop.name, address: shop.address, maxMiles: shop.maxMiles, minimumCents: shop.minimumCents, baseFeeCents: shop.baseFeeCents,
                openFrom: shop.openFrom, openUntil: shop.openUntil, open: isOpenNow(shop), available: people.some(person => reaches(person, shop)),
            }));
        },

        async menu(storeId) {
            await sweep(storeId);
            const shop = await openShop(storeId);
            const [items, people, pay] = await Promise.all([
                query('SELECT * FROM delivery_items WHERE store_id = $1 AND active AND NOT removed ORDER BY created_at, id', [storeId]), availablePeople(), waysToPay(shop),
            ]);
            return {
                shop: { storeId, name: shop.name, address: shop.address, maxMiles: shop.maxMiles, minimumCents: shop.minimumCents, baseFeeCents: shop.baseFeeCents, perMileCents: shop.perMileCents, openFrom: shop.openFrom, openUntil: shop.openUntil, open: isOpenNow(shop), available: people.some(person => reaches(person, shop)) },
                items: items.map(itemOf).map(({ active, catalogItemId, ...item }) => item),
                card: pay.account && { publishableKey: pay.account.publishableKey, test: pay.account.test }, direct: pay.direct, practice: !live,
            };
        },

        /** Whether an address can be delivered to now, for how much and how soon. The answer is signed, so ordering doesn't look everything up again. */
        async quote({ storeId, address }) {
            const shop = await openShop(storeId);
            if (!isOpenNow(shop)) fail(409, `${shop.name} is closed right now.`);
            const typed = need(address, 200, 'Enter the delivery address.');
            const drop = await lookUp(typed);
            const tooFar = () => fail(409, `That address is too far. ${shop.name} delivers up to ${shop.maxMiles} miles.`);
            if (straightMiles(shop, drop) > shop.maxMiles) tooFar();
            const people = (await availablePeople()).filter(person => reaches(person, shop, drop));
            const best = people.length ? await soonest({ shop, drop, people, prepMinutes: shop.prepMinutes }) : null;
            if (!best) fail(409, 'Nobody is available to deliver there right now. Try again a little later.', { unavailable: true });
            if (best.miles > shop.maxMiles) tooFar();
            const feeCents = shop.baseFeeCents + Math.round(shop.perMileCents * best.miles);
            const token = jwt.sign({ kind: 'delivery-quote', storeId, address: typed, lat: drop.lat, lng: drop.lng, miles: best.miles, minutes: best.minutes, feeCents }, secret(), { expiresIn: '20m' });
            return { quote: token, address: typed, found: drop.label, miles: best.miles, minutes: best.minutes, range: minutesRange(best.minutes), feeCents };
        },

        /** Place an order, or begin its card payment. Sending the same order id again returns the same order. */
        async order(input) {
            if (!UUID.test(input.orderId || '') || !UUID.test(input.key || '')) fail(400, 'Reload the page and try again.');
            const known = await readOrder(input.orderId);
            if (known) {
                if (known.key !== input.key) fail(409, 'Reload the page and try again.');
                if (known.status !== 'checkout' || !known.payment_intent_id) return { order: forCustomer(known) };
                const account = await accounts.forOrder({ account: known.stripe_account, storeId: known.store_id });
                const intent = account && await look(account.stripe, known.payment_intent_id);
                return { order: forCustomer(intent ? await settle(known, intent) : known), clientSecret: intent?.client_secret };
            }
            let quote;
            try { quote = jwt.verify(input.quote, secret(), { algorithms: ['HS256'] }); } catch { /* expired or changed */ }
            if (quote?.kind !== 'delivery-quote' || quote.storeId !== input.storeId) fail(409, 'The delivery estimate is out of date. Check your address again.', { requote: true });
            const shop = await openShop(input.storeId);
            if (!isOpenNow(shop)) fail(409, `${shop.name} is closed right now.`);
            if (!(await availablePeople()).some(person => reaches(person, shop, quote))) fail(409, 'The last person available just went offline. Try again a little later.', { requote: true });

            const who = { name: need(input.name, 100, 'Enter your name.'), email: emailOf(input.email), phone: phoneOf(input.phone) };
            const tipCents = whole(input.tipCents ?? 0, 0, 50000, 'Enter a tip between $0 and $500.');
            const wanted = (Array.isArray(input.items) ? input.items : []).slice(0, 60).map(({ id, quantity } = {}) => ({ id: Number(id), quantity: whole(quantity, 1, MAX_PER_ITEM, `Choose from 1 to ${MAX_PER_ITEM} of each item.`) }));
            if (!wanted.length || wanted.some(({ id }) => !Number.isSafeInteger(id)) || new Set(wanted.map(({ id }) => id)).size !== wanted.length) fail(400, 'Choose something to order.');

            const byCard = input.method === 'card';
            const pay = await waysToPay(shop);
            const option = byCard ? pay.account && { key: 'card', name: 'Card' } : pay.direct.find(({ key }) => key === input.method);
            if (!option) fail(400, 'Choose a way to pay.');
            const unpaid = await one("SELECT count(*)::int AS count FROM delivery_orders WHERE customer_email = $1 AND payment_status = 'unpaid' AND status IN ('placed', 'accepted', 'on_the_way')", [who.email]);
            if (!byCard && unpaid.count >= 3) fail(429, 'There are already unpaid orders for this email address. Pay for those first, or contact the shop.');

            const row = await transaction(async client => {
                const lines = [];
                for (const { id, quantity } of [...wanted].sort((a, b) => a.id - b.id)) {
                    const { rows: [item] } = await client.query(`UPDATE delivery_items SET stock = stock - $3 WHERE id = $1 AND store_id = $2 AND active AND NOT removed AND (stock IS NULL OR stock >= $3) RETURNING *`, [id, shop.storeId, quantity]);
                    if (!item) fail(409, 'Something in your order just sold out. Check your order again.', { changed: true });
                    lines.push({ id, name: item.name, priceCents: item.price_cents, quantity });
                }
                const due = deliveryAmounts({ lines, feeCents: quote.feeCents, tipCents, card: byCard });
                if (due.itemsCents < shop.minimumCents) fail(409, `${shop.name} delivers orders of $${(shop.minimumCents / 100).toFixed(2)} or more.`);
                // The page shows a total before it asks; never charge a different one.
                if (input.totalCents !== due.totalCents) fail(409, 'A price just changed. Check the new total, then try again.', { changed: true });
                const { rows: [saved] } = await client.query(
                    `INSERT INTO delivery_orders (id, key, store_id, store_name, status, lines, items_cents, delivery_fee_cents, tip_cents, card_fee_cents, total_cents, customer_name, customer_email, customer_phone,
                        address, lat, lng, miles, note, quoted_minutes, pay_method, pay_name, stripe_account, test)
                     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23::jsonb, $24) ON CONFLICT (id) DO NOTHING RETURNING *`,
                    [input.orderId, input.key, shop.storeId, shop.name, byCard ? 'checkout' : 'placed', JSON.stringify(lines), due.itemsCents, due.feeCents, tipCents, due.cardFeeCents, due.totalCents, who.name, who.email, who.phone,
                        quote.address, quote.lat, quote.lng, quote.miles, text(input.note, 300) || null, quote.minutes, option.key, option.name,
                        byCard ? JSON.stringify({ source: pay.account.source, publishableKey: pay.account.publishableKey }) : null, !live || Boolean(byCard && pay.account.test)]);
                return saved || fail(409, 'That order is already being placed.');
            });
            if (!byCard) { await announcePlaced(row.id); return { order: forCustomer(await readOrder(row.id)) }; }
            try {
                const intent = await pay.account.stripe.paymentIntents.create({
                    amount: row.total_cents, currency: 'usd', payment_method_types: ['card'], description: `Delivery from ${shop.name}`.slice(0, 200),
                    // Never `sessionId`: that would make this a payment on a plan, with the plan's receipt.
                    metadata: { deliveryOrderId: row.id, customerName: who.name, customerEmail: who.email },
                }, { idempotencyKey: `delivery-${row.id}` });
                await query('UPDATE delivery_orders SET payment_intent_id = $2 WHERE id = $1', [row.id, intent.id]);
                return { order: forCustomer(await readOrder(row.id)), clientSecret: intent.client_secret };
            } catch (error) {
                console.error('[delivery] Stripe did not start a payment.', { type: error?.type, code: error?.code });
                await endOrder(row.id, ['checkout'], 'expired');
                return fail(502, 'The payment could not be started. Nothing was charged. Try again shortly.', { restart: true });
            }
        },

        /** After paying: see what Stripe says. `giveUp` is someone changing their order or leaving without paying. */
        async finish(input, giveUp = false) {
            const row = await customersOrder(input);
            return { order: forCustomer(row.status === 'checkout' ? await check(row, giveUp) : row) };
        },

        async track(input) {
            const row = await customersOrder(input);
            let payTo = null;
            if (row.payment_status === 'unpaid' && !['cancelled', 'expired', 'checkout'].includes(row.status) && row.pay_method !== IN_PERSON) {
                payTo = directOptions(await loadStore(row.store_id).catch(() => null)).find(({ key }) => key === row.pay_method) || null;
            }
            const rated = row.status === 'delivered' && row.provider_user_id ? await one("SELECT stars, comment, reply FROM service_ratings WHERE source = 'delivery' AND source_id = $1", [row.id]) : null;
            const providerRating = row.provider_user_id ? await readRating(db(), row.provider_user_id, 'delivery') : null;
            return { order: forCustomer(row), payTo, rated, providerRating, canRate: canRate(row) && !rated };
        },

        /** Say how the delivery went, once. The shop's own deliveries have nobody to rate. */
        async rate(input) {
            const row = await customersOrder(input);
            if (!canRate(row)) fail(409, 'This delivery can’t be rated.');
            const person = await one('SELECT email FROM delivery_providers WHERE user_id = $1', [row.provider_user_id]);
            if (person.email === row.customer_email) fail(409, 'You can’t rate your own delivery.');
            const rating = await addRating(db(), { source: 'delivery', sourceId: row.id, providerId: row.provider_user_id, service: 'delivery', stars: input.stars, comment: input.comment });
            await services.rated(rating);
            return customers.track(input);
        },

        /** Only before the shop says yes, and only while nothing was paid. */
        async cancel(input) {
            const row = await customersOrder(input);
            if (row.payment_status !== 'unpaid') fail(409, 'This order is paid. Contact the shop to cancel it.');
            if (!await endOrder(row.id, ['placed'], 'cancelled')) fail(409, 'The shop is already working on this order. Contact them to cancel it.');
            return { order: forCustomer(await readOrder(row.id)) };
        },
    };

    /** Ask the customer how it went, unless the shop brought it. */
    async function askHow(id) {
        const row = await readOrder(id);
        if (row.provider_user_id) await tell('delivered', { order: forCustomer(row), email: row.customer_email });
    }

    const readProvider = userId => one(`${PEOPLE} WHERE p.user_id = $1`, [userId]);
    const mustDeliver = async userId => { const row = await readProvider(userId); return row?.ready ? row : fail(403, 'You need to be certified to deliver first.'); };
    /** By car only with a license and insurance a reviewer has seen. Certification ends when either does. */
    const mustDrive = async (userId, mode) => {
        if (mode !== 'car') return;
        const certification = await one("SELECT credentials FROM service_certifications WHERE user_id = $1 AND service = 'delivery'", [userId]);
        const seen = (certification?.credentials || []).filter(item => item.seen).map(({ key }) => key);
        if (!['drivers-license', 'vehicle-insurance'].every(key => seen.includes(key))) fail(409, 'To deliver by car, add your driver’s license and vehicle insurance to your certification first.');
    };
    const aboutMe = row => row && ({
        name: row.name, phone: row.phone, ready: row.ready, mode: row.mode, startLabel: row.start_label, radius: Number(row.radius_miles),
        availableUntil: row.available_until && new Date(row.available_until) > new Date() ? row.available_until : null, sharing: whereIs(row).live,
    });

    const team = {
        async view(userId) {
            const row = await readProvider(userId);
            const certification = await one("SELECT status, note, certified_until > now() AS certified FROM service_certifications WHERE user_id = $1 AND service = 'delivery'", [userId]);
            if (!row) return { me: null, certification };
            const person = personOf(row);
            const isOn = row.ready && row.available_until && new Date(row.available_until) > new Date();
            const [mine, open, shops, [totals]] = await Promise.all([
                query(`${ORDERS} WHERE o.provider_user_id = $1 AND (o.status IN ('accepted', 'on_the_way') OR (o.status = 'delivered' AND o.delivered_at > now() - interval '30 days')) ORDER BY o.accepted_at DESC LIMIT 60`, [userId]),
                isOn ? query(`${ORDERS} WHERE o.status = 'accepted' AND o.provider_user_id IS NULL AND NOT o.self_delivered ORDER BY o.accepted_at LIMIT 50`) : [],
                query('SELECT * FROM delivery_shops'),
                query(`SELECT COALESCE(sum(delivery_fee_cents + tip_cents) FILTER (WHERE provider_paid_at IS NULL), 0)::int AS owed, COALESCE(sum(delivery_fee_cents + tip_cents) FILTER (WHERE provider_paid_at IS NOT NULL), 0)::int AS paid, count(*)::int AS deliveries
                    FROM delivery_orders WHERE provider_user_id = $1 AND status = 'delivered'`, [userId]),
            ]);
            const shopFor = order => shops.find(shop => shop.store_id === order.store_id);
            return {
                me: aboutMe(row), certification, earned: totals, full: person.active >= MOST_ACTIVE,
                jobs: mine.filter(order => order.status !== 'delivered').map(order => forProvider(order, shopFor(order))),
                done: mine.filter(order => order.status === 'delivered').map(order => forProvider(order, shopFor(order))),
                offers: open.filter(order => shopFor(order) && reaches(person, shopFor(order), order)).map(order => forProvider(order, shopFor(order))),
                shopsInReach: shops.filter(shop => shop.enabled && reaches(person, shop)).map(({ name }) => name),
            };
        },

        /** Sign up, or change your details. Whether someone is certified is separate (services-desk.mjs). */
        async save(user, input) {
            if (!MODES[input.mode]) fail(400, 'Choose how you’ll travel.');
            const before = await readProvider(user.userId);
            if (before?.available_until && new Date(before.available_until) > new Date()) await mustDrive(user.userId, input.mode);
            const details = { name: need(input.name, 100, 'Enter your name.'), phone: phoneOf(input.phone), radius: decimal(input.radius, 0.5, MAX_RADIUS, `Enter a distance from 0.5 to ${MAX_RADIUS} miles.`) };
            const label = need(input.start, 200, 'Enter where you usually start from.');
            const start = before && before.start_label === label ? { lat: before.start_lat, lng: before.start_lng } : await lookUp(label);
            if (!user.email) fail(400, 'Your account has no email yet. Add one under Sign-in & security first.');
            const email = emailOf(user.email);
            await query(`INSERT INTO delivery_providers (user_id, name, email, phone, mode, start_label, start_lat, start_lng, radius_miles) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                ON CONFLICT (user_id) DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email, phone = EXCLUDED.phone, mode = EXCLUDED.mode, start_label = EXCLUDED.start_label,
                    start_lat = EXCLUDED.start_lat, start_lng = EXCLUDED.start_lng, radius_miles = EXCLUDED.radius_miles`,
            [user.userId, details.name, email, details.phone, input.mode, label, start.lat, start.lng, details.radius]);
        },

        /** Available for some hours, after which it turns itself off. Going offline forgets the shared position. */
        async available(userId, hours) {
            const on = whole(hours, 0, 12, 'Choose how long you’re available.');
            if (on) await mustDrive(userId, (await mustDeliver(userId)).mode);
            await query(`UPDATE delivery_providers SET available_until = CASE WHEN $2 > 0 THEN now() + $2 * interval '1 hour' END ${on ? '' : ', live_lat = NULL, live_lng = NULL, live_at = NULL'} WHERE user_id = $1`, [userId, on]);
        },

        /** The newest position only. Null stops sharing. */
        async location(userId, { lat, lng }) {
            if (lat == null) { await query('UPDATE delivery_providers SET live_lat = NULL, live_lng = NULL, live_at = NULL WHERE user_id = $1', [userId]); return; }
            // Someone finishing a delivery they already took still keeps its arrival time right.
            if (!(await readProvider(userId))?.ready && !await one("SELECT 1 FROM delivery_orders WHERE provider_user_id = $1 AND status IN ('accepted', 'on_the_way')", [userId])) fail(403, 'You need to be certified to deliver first.');
            if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) fail(400, 'That isn’t a position.');
            await query('UPDATE delivery_providers SET live_lat = $2, live_lng = $3, live_at = now() WHERE user_id = $1', [userId, lat, lng]);
            const behind = await query("SELECT * FROM delivery_orders WHERE provider_user_id = $1 AND status = 'on_the_way' AND (eta_checked_at IS NULL OR eta_checked_at < now() - interval '2 minutes')", [userId]);
            await Promise.all(behind.map(tryEta));
        },

        async take(userId, orderId) {
            const row = await mustDeliver(userId);
            const order = UUID.test(orderId || '') && await readOrder(orderId);
            const shop = order && await one('SELECT * FROM delivery_shops WHERE store_id = $1', [order.store_id]);
            if (!shop || !reaches(personOf(row), shop, order)) fail(404, 'That delivery isn’t in your area any more.');
            if (!row.available_until || new Date(row.available_until) < new Date()) fail(409, 'Turn on “available” first.');
            const taken = await one(`UPDATE delivery_orders SET provider_user_id = $2 WHERE id = $1 AND status = 'accepted' AND provider_user_id IS NULL AND NOT self_delivered
                AND (SELECT count(*) FROM delivery_orders WHERE provider_user_id = $2 AND status IN ('accepted', 'on_the_way')) < ${MOST_ACTIVE} RETURNING *`, [orderId, userId]);
            if (!taken) fail(409, Number(row.active_orders) >= MOST_ACTIVE ? `You already have ${MOST_ACTIVE} deliveries. Finish one first.` : 'Someone else just took that delivery.');
            await tryEta(taken);
        },

        /** Hand a delivery back before picking it up; it is offered to others again. */
        async giveBack(userId, orderId) {
            const row = UUID.test(orderId || '') && await one("UPDATE delivery_orders SET provider_user_id = NULL, eta_at = NULL WHERE id = $1 AND provider_user_id = $2 AND status = 'accepted' RETURNING *", [orderId, userId]);
            if (!row) fail(409, 'You can’t hand this one back any more. Call the shop.');
            await offer(row);
        },

        async pickedUp(userId, orderId) {
            const row = UUID.test(orderId || '') && await one("UPDATE delivery_orders SET status = 'on_the_way', picked_up_at = now() WHERE id = $1 AND provider_user_id = $2 AND status = 'accepted' RETURNING *", [orderId, userId]);
            if (!row) fail(409, 'This delivery just changed. Look at it again.');
            await tryEta(row);
            const order = await readOrder(row.id);
            await tell('on-the-way', { order: forCustomer(order), email: order.customer_email });
        },

        async delivered(userId, orderId) {
            const row = UUID.test(orderId || '') && await one("UPDATE delivery_orders SET status = 'delivered', delivered_at = now() WHERE id = $1 AND provider_user_id = $2 AND status = 'on_the_way' RETURNING id", [orderId, userId]);
            if (!row) fail(409, 'This delivery just changed. Look at it again.');
            await askHow(row.id);
        },
    };

    const change = async (storeId, orderId, sql, args = []) => (UUID.test(orderId || '') && await one(`${sql} RETURNING *`, [orderId, storeId, ...args])) || fail(409, 'This order just changed. Look at it again.');

    const shopDesk = {
        async view(storeId) {
            await sweep(storeId);
            const row = await one('SELECT * FROM delivery_shops WHERE store_id = $1', [storeId]);
            if (!row) return { shop: null, items: [], orders: [], owed: [], peopleNow: 0 };
            const shop = shopOf(row);
            const [items, orders, owed, people, pay] = await Promise.all([
                query('SELECT * FROM delivery_items WHERE store_id = $1 AND NOT removed ORDER BY created_at, id', [storeId]),
                query(`${ORDERS} WHERE o.store_id = $1 AND o.status NOT IN ('checkout', 'expired') AND (o.status IN ('placed', 'accepted', 'on_the_way') OR o.created_at > now() - interval '30 days' OR (o.payment_status = 'unpaid' AND o.status = 'delivered')) ORDER BY o.created_at DESC LIMIT 100`, [storeId]),
                query(`SELECT p.user_id, p.name, p.phone, p.email, sum(o.delivery_fee_cents + o.tip_cents)::int AS cents, array_agg(o.id::text) AS orders FROM delivery_orders o JOIN delivery_providers p ON p.user_id = o.provider_user_id
                    WHERE o.store_id = $1 AND o.status = 'delivered' AND o.provider_paid_at IS NULL GROUP BY p.user_id ORDER BY p.name`, [storeId]),
                availablePeople(), waysToPay(shop),
            ]);
            return {
                shop, items: items.map(itemOf), orders: orders.map(forShop), owed: owed.map(({ user_id: userId, ...rest }) => ({ userId, ...rest })),
                peopleNow: people.filter(person => reaches(person, shop)).length, pay: { card: Boolean(pay.account), direct: pay.direct.map(({ name }) => name) }, practice: !live,
            };
        },

        async saveSettings(store, user, input) {
            const before = await one('SELECT * FROM delivery_shops WHERE store_id = $1', [store.id]);
            const address = need(input.address, 200, 'Enter the address orders are picked up from.');
            const place = before?.address === address ? before : await lookUp(address);
            const hours = [input.openFrom, input.openUntil].map(value => text(value, 5) || null);
            if (hours.some(value => value && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) || Boolean(hours[0]) !== Boolean(hours[1])) fail(400, 'Enter both an opening and a closing time, or neither.');
            const cents = (value, high, label) => whole(value, 0, high, `Enter ${label} between $0 and $${high / 100}.`);
            const values = [store.id, text(store.fields?.Name, 120) || 'Shop', input.enabled === true, address, place.lat, place.lng,
                whole(input.prepMinutes, 0, 240, 'Enter a preparation time from 0 to 240 minutes.'), decimal(input.maxMiles, 0.5, MAX_RADIUS, `Enter a distance from 0.5 to ${MAX_RADIUS} miles.`),
                cents(input.baseFeeCents, 10000, 'a delivery fee'), cents(input.perMileCents, 5000, 'an amount per mile'), cents(input.minimumCents, 50000, 'a minimum order'),
                input.payInPerson === true, ...hours, text(input.pickupNote, 300) || null, user.userId];
            await query(`INSERT INTO delivery_shops (store_id, name, enabled, address, lat, lng, prep_minutes, max_miles, base_fee_cents, per_mile_cents, minimum_cents, pay_in_person, open_from, open_until, pickup_note, updated_by)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
                ON CONFLICT (store_id) DO UPDATE SET name = EXCLUDED.name, enabled = EXCLUDED.enabled, address = EXCLUDED.address, lat = EXCLUDED.lat, lng = EXCLUDED.lng, prep_minutes = EXCLUDED.prep_minutes, max_miles = EXCLUDED.max_miles,
                    base_fee_cents = EXCLUDED.base_fee_cents, per_mile_cents = EXCLUDED.per_mile_cents, minimum_cents = EXCLUDED.minimum_cents, pay_in_person = EXCLUDED.pay_in_person, open_from = EXCLUDED.open_from,
                    open_until = EXCLUDED.open_until, pickup_note = EXCLUDED.pickup_note, updated_by = EXCLUDED.updated_by, updated_at = now()`, values);
        },

        /** Add an item, or change one. `catalog` is the catalog item it was made from: { id, image }. */
        async saveItem(storeId, input, catalog = null) {
            const item = { name: need(input.name, 120, 'Enter a name.'), description: text(input.description, 500) || null };
            const priceCents = whole(input.priceCents, 50, 1000000, 'Enter a price from $0.50 to $10,000.');
            const stock = input.stock == null || input.stock === '' ? null : whole(input.stock, 0, 100000, 'Enter how many you have, or leave it empty.');
            if (needsAgeCheck(item)) fail(400, 'Alcohol, tobacco and cannabis can’t be sold for delivery here, because nobody checks ages at the door.');
            if (input.id) {
                const row = await one('UPDATE delivery_items SET name = $3, description = $4, price_cents = $5, stock = $6, active = $7 WHERE id = $1 AND store_id = $2 AND NOT removed RETURNING id', [Number(input.id), storeId, item.name, item.description, priceCents, stock, input.active !== false]);
                if (!row) fail(404, 'That item is no longer there.');
                return;
            }
            const { count } = await one('SELECT count(*)::int AS count FROM delivery_items WHERE store_id = $1 AND NOT removed', [storeId]);
            if (count >= 500) fail(409, 'That’s the most items a shop can have here.');
            const row = await one(`INSERT INTO delivery_items (store_id, catalog_item_id, name, description, price_cents, image_url, stock) VALUES ($1, $2, $3, $4, $5, $6, $7)
                ON CONFLICT (store_id, catalog_item_id) WHERE catalog_item_id IS NOT NULL AND NOT removed DO NOTHING RETURNING id`, [storeId, catalog?.id || null, item.name, item.description, priceCents, catalog?.image || null, stock]);
            if (!row) fail(409, 'That item is already on the list.');
        },
        removeItem: (storeId, id) => query('UPDATE delivery_items SET removed = true WHERE id = $1 AND store_id = $2', [Number(id), storeId]),

        async accept(storeId, orderId) { await offer(await change(storeId, orderId, "UPDATE delivery_orders SET status = 'accepted', accepted_at = now(), eta_at = now() + quoted_minutes * interval '1 minute' WHERE id = $1 AND store_id = $2 AND status = 'placed'")); },
        ready: (storeId, orderId) => change(storeId, orderId, "UPDATE delivery_orders SET ready_at = COALESCE(ready_at, now()) WHERE id = $1 AND store_id = $2 AND status = 'accepted'"),
        /** The shop brings it itself, when nobody took it. */
        ourselves: (storeId, orderId) => change(storeId, orderId, "UPDATE delivery_orders SET self_delivered = true WHERE id = $1 AND store_id = $2 AND status = 'accepted' AND provider_user_id IS NULL"),
        async sent(storeId, orderId) {
            const row = await change(storeId, orderId, "UPDATE delivery_orders SET status = 'on_the_way', picked_up_at = now() WHERE id = $1 AND store_id = $2 AND status = 'accepted' AND self_delivered");
            await tell('on-the-way', { order: forCustomer(await readOrder(row.id)), email: row.customer_email });
        },
        /** The shop can also finish one for whoever forgot to. */
        async arrived(storeId, orderId) { await askHow((await change(storeId, orderId, "UPDATE delivery_orders SET status = 'delivered', delivered_at = now() WHERE id = $1 AND store_id = $2 AND status = 'on_the_way'")).id); },
        async cancel(storeId, orderId) {
            const before = UUID.test(orderId || '') && await readOrder(orderId);
            if (!before || before.store_id !== storeId) fail(404, 'That order could not be found.');
            if (!await endOrder(orderId, ['placed', 'accepted'], 'cancelled')) fail(409, 'This order just changed. Look at it again.');
            const person = before.provider_user_id && await readProvider(before.provider_user_id);
            await tell('cancelled', { order: forCustomer(await readOrder(orderId)), email: before.customer_email, person: person || null });
        },
        /** A payment that reached the shop directly or was handed over. */
        paid: (storeId, orderId, how) => change(storeId, orderId, "UPDATE delivery_orders SET payment_status = 'paid', paid_how = $3 WHERE id = $1 AND store_id = $2 AND payment_status = 'unpaid' AND payment_intent_id IS NULL AND status NOT IN ('checkout', 'expired')", [need(how, 40, 'Say how it was paid.')]),
        async refunded(storeId, orderId) {
            const row = UUID.test(orderId || '') && await readOrder(orderId);
            if (!row || row.store_id !== storeId) fail(404, 'That order could not be found.');
            if (row.payment_intent_id) {
                const checked = await check(row, false);
                if (checked.payment_status !== 'refunded') fail(409, checked.refunded_cents ? `Stripe shows $${(checked.refunded_cents / 100).toFixed(2)} of this refunded so far.` : 'Stripe doesn’t show this refund yet. Refund it in Stripe first, then choose this again.');
                return;
            }
            await change(storeId, orderId, "UPDATE delivery_orders SET payment_status = 'refunded', refunded_cents = total_cents WHERE id = $1 AND store_id = $2 AND payment_status = 'paid'");
        },
        /** Exactly the deliveries the publisher was looking at, so one finished meanwhile isn't counted as paid. */
        async paidOut(storeId, user, { providerId, orders }) {
            const ids = (Array.isArray(orders) ? orders : []).filter(id => UUID.test(id));
            const rows = await query("UPDATE delivery_orders SET provider_paid_at = now(), provider_paid_by = $4 WHERE store_id = $1 AND provider_user_id = $2 AND id = ANY($3::uuid[]) AND status = 'delivered' AND provider_paid_at IS NULL RETURNING id", [storeId, String(providerId), ids, user.userId]);
            if (!rows.length) fail(409, 'Those deliveries were already marked as paid.');
        },
    };

    return {
        customers, team, shop: shopDesk,
        /** A Stripe event about an order. `account` is the one it came from; an order paid elsewhere is left alone. */
        async fromStripe(account, intentId) {
            const intent = await look(account.stripe, intentId);
            const id = intent.metadata?.deliveryOrderId;
            const row = UUID.test(id || '') ? await readOrder(id) : null;
            if (!row || row.stripe_account?.source !== account.source || (account.source === 'store' && row.store_id !== account.storeId)) {
                console.warn('[delivery] A payment has no matching order.', { orderId: id });
                return false;
            }
            // Stripe can be quicker than the save of its own payment id.
            if (!row.payment_intent_id) { await query('UPDATE delivery_orders SET payment_intent_id = $2 WHERE id = $1 AND payment_intent_id IS NULL', [id, intent.id]); row.payment_intent_id = intent.id; }
            await settle(row, intent);
            return true;
        },
    };
}

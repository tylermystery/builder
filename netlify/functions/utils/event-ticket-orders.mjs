// Ticket orders for an event. One shared record per plan holds them all, so the ticket limit counts
// every sale, whichever release of the site took it:
//
//   { orders: [{ id, key, name, email, userId, storeId, quantity, lines, unitCents, feeCents, totalCents, method, methodName,
//                status, heldUntil, account, paymentIntentId, emailPaymentId, test, refundedCents, createdAt, updatedAt, ledger, emails }] }
//
// `lines` says which kinds of ticket: [{ type, name, quantity, unitCents }]. `unitCents` on the order is what one
// comes to on average, which is all that releases from before there were kinds know of it.
//
// status: held        spots kept for a few minutes while someone pays by card or bank
//         processing  a bank payment is on its way
//         pending     they pay the store directly; a host confirms when it arrives
//         paid / refunded / cancelled / failed / expired
//
// The first four, less refunds, take spots. The server sets the price and what is due. What was paid is only ever
// taken from Stripe, or for direct payments from a host or the payment's own email (event-ticket-payments.mjs). A hold ends only after its payment was cancelled in Stripe,
// so nobody can pay for a spot that was given away. The webhook, the buyer's page and any later look at the event
// all settle an order the same way, so a missed webhook is caught up with.
import { randomUUID } from 'node:crypto';
import { generalTicket, pricedTickets, ticketsOnSale } from '../../../utils/guestPageData.mjs';
import { getPaymentAppConfig } from '../../../utils/paymentApps.mjs';
import { MOST_TICKETS, orderAmounts, orderCode, ticketWords } from '../../../utils/ticketFees.mjs';
import { planEventData } from './plan-event.mjs';
import { sharedRecords } from './shared-record.mjs';
import { createStoreStripe } from './store-stripe.mjs';
import { recordTicketPayment } from './ticket-ledger.mjs';

const MINUTE = 60000;
const HOLD = 15 * MINUTE;
const RECHECK = 10 * MINUTE;
const TAKES_SPOTS = new Set(['held', 'processing', 'pending', 'paid']);
const ON_LEDGER = new Set(['processing', 'paid', 'refunded', 'failed']);
const ONLINE = { us_bank_account: 'Bank transfer', cashapp: 'Cash App', link: 'Link' };
const onlineName = type => ONLINE[type] || 'Card';
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

const fail = (status, message, extra) => { throw Object.assign(new Error(message), { status, ...extra }); };
const isPast = time => Date.parse(time) <= Date.now();
const linesOf = order => order.lines || [{ type: 'general', name: null, quantity: order.quantity, unitCents: order.unitCents }];
/** Spots taken, of one kind of ticket or altogether. */
const takenBy = (orders, exceptId, type = null) => orders.filter(order => order.id !== exceptId && TAKES_SPOTS.has(order.status))
    .flatMap(linesOf).filter(line => !type || line.type === type).reduce((sum, line) => sum + line.quantity, 0);
const ticketCents = order => Math.round(order.unitCents * order.quantity);
const least = (...numbers) => { const known = numbers.filter(number => number != null); return known.length ? Math.max(0, Math.min(...known)) : null; };
/** Direct payments that were confirmed and then undone wait again, and come off the plan's payments. */
const onLedger = order => ON_LEDGER.has(order.status) || (order.status === 'pending' && Boolean(order.ledger));

export function planPage(plan) {
    try { return JSON.parse(plan.fields?.['Items with Variations'] || '{}')?.guestPage || null; } catch { return null; }
}

/** The store's own ways to be paid, without empty ones. */
export function directOptions(store) {
    let options = {};
    try { options = JSON.parse(store?.fields?.App_Pay_JSON || '{}') || {}; } catch { /* none that can be read */ }
    return Object.entries(options)
        .filter(([, handle]) => (typeof handle === 'object' ? handle?.instructions || handle?.url : handle))
        .map(([key, handle]) => ({ key: key.toLowerCase(), name: getPaymentAppConfig(key).name, handle }));
}

function termsFor(ticket, store) {
    const own = String(ticket.terms || '').trim();
    const stores = String(store?.fields?.TermsAndConditions || '').replace(/\\n/g, '\n').trim();
    return ticket.termsMode === 'replace' && own ? own : [stores, own].filter(Boolean).join('\n\n');
}

/** Sales end on the day chosen, or else on the day of the event. */
export function salesClosed(plan, ticket, now = new Date()) {
    const last = ticket.lastDay || planEventData(plan, 'https://whatthefun.wtf').date;
    return Boolean(last) && now.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }) > last;
}

const forBuyer = ({ id, key, quantity, lines, status, unitCents, feeCents, totalCents, method, methodName, test, createdAt }) =>
    ({ id, key, code: orderCode(id), quantity, lines, status, unitCents, feeCents, totalCents, method, methodName, test, createdAt });
const forHost = order => ({
    ...forBuyer(order), key: undefined, name: order.name, email: order.email, refundedCents: order.refundedCents || 0, fromEmail: Boolean(order.emailPaymentId),
    stripeUrl: order.paymentIntentId ? `https://dashboard.stripe.com/${order.test ? 'test/' : ''}payments/${order.paymentIntentId}` : null,
});

async function emailThem(kind, details) {
    const { sendTicketEmail } = await import('./ticket-email.mjs');
    return sendTicketEmail(kind, details);
}

const hostsOf = async plan => (await import('./plan-hosts.mjs')).hostEmails(plan);
/** What an order's first email can be. It goes to everyone; later ones are for the guest alone. */
const ORDERED = ['confirmed', 'processing', 'reserved'];

export function createTicketOffice({ records = sharedRecords('event-tickets'), loadPlan, loadStore, accounts = createStoreStripe(), record = recordTicketPayment, sendEmail = emailThem, loadHosts = hostsOf, waiting = sharedRecords('ticket-payments') } = {}) {
    const ordersOf = async planId => (await records.read(planId))?.orders || [];
    const find = (orders, id, key) => orders.find(order => order.id === id && (key === undefined || order.key === key));

    /** Change one order. `edit(order, orders)` returns its new version, or undefined to leave it. Resolves to the order. */
    async function changeOrder(planId, orderId, edit) {
        const saved = await records.change(planId, current => {
            const orders = current?.orders || [];
            const order = find(orders, orderId);
            const next = order && edit(order, orders);
            return next ? { ...current, orders: orders.map(item => (item === order ? { ...next, updatedAt: new Date().toISOString() } : item)) } : undefined;
        });
        return find(saved?.orders || [], orderId);
    }

    /** Send an email once: whoever marks it first sends it, and it can be tried again when that fails. */
    async function emailOnce(planId, order, kind) {
        let mine = false;
        let marks = {};
        await changeOrder(planId, order.id, latest => {
            mine = !latest.emails?.[kind];
            const now = new Date().toISOString();
            // `store`: the store and hosts have been told. Earlier releases sent the store its own email, under the same mark.
            marks = { [kind]: now, ...(ORDERED.includes(kind) && !latest.emails?.store && { store: now }) };
            return mine ? { ...latest, emails: { ...latest.emails, ...marks } } : undefined;
        });
        if (!mine) return;
        try {
            const plan = await loadPlan(planId);
            const hosts = marks.store ? await loadHosts(plan).catch(error => {
                console.error('[event-tickets] The hosts could not be looked up for an email.', { name: error?.name, status: error?.status });
                return [];
            }) : null;
            await sendEmail(kind, { plan, order, hosts, store: await loadStore(plan?.fields?.Stores?.[0]) });
        } catch (error) {
            console.error('[event-tickets] An email could not be sent.', { kind, name: error?.name, code: error?.code });
            await changeOrder(planId, order.id, latest => ({ ...latest, emails: { ...latest.emails, ...Object.fromEntries(Object.keys(marks).map(key => [key, null])) } }));
        }
    }

    /** Everything that follows from an order's status. Repeats nothing that was already done. */
    async function follow(planId, order) {
        const state = `${order.status}:${order.refundedCents || 0}`;
        if (onLedger(order) && !order.test && order.ledger !== state) {
            await record(planId, order);
            await changeOrder(planId, order.id, latest => (latest.status === order.status ? { ...latest, ledger: state } : undefined));
        }
        const kind = { paid: 'confirmed', processing: 'processing', pending: 'reserved', cancelled: order.wasPending && 'cancelled', failed: order.wasProcessing && 'failed' }[order.status];
        if (kind) await emailOnce(planId, order, kind);
    }

    /** Bring an order in line with its Stripe payment. */
    async function settle(planId, orderId, intent) {
        const charge = intent.latest_charge && typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
        const type = charge?.payment_method_details?.type;
        const verifying = intent.status === 'requires_action' && intent.next_action?.type === 'verify_with_microdeposits';
        const order = await changeOrder(planId, orderId, latest => {
            if (latest.paymentIntentId && latest.paymentIntentId !== intent.id) return undefined;
            const refundedCents = Math.max(latest.refundedCents || 0, charge?.amount_refunded || 0);
            let { status } = latest;
            if (intent.status === 'succeeded') status = refundedCents >= ticketCents(latest) ? 'refunded' : 'paid';
            else if (status === 'refunded' || status === 'paid') return undefined;
            else if (intent.status === 'processing' || verifying) status = 'processing';
            else if (intent.status === 'canceled') status = status === 'processing' ? 'failed' : 'expired';
            else if (status === 'processing') status = 'failed'; // the bank turned it down
            return {
                ...latest, status, refundedCents, paymentIntentId: intent.id, checkedAt: new Date().toISOString(),
                ...(type && { method: type, methodName: onlineName(type) }),
                ...(['paid', 'processing'].includes(status) && !latest.paidAt && { paidAt: new Date(intent.created * 1000).toISOString() }),
                ...(status === 'processing' && { wasProcessing: true }),
            };
        });
        if (order) await follow(planId, order);
        return order;
    }

    const look = (stripe, id) => stripe.paymentIntents.retrieve(id, { expand: ['latest_charge'] });

    /** Look an order's payment up. One that nobody finished in time (or `giveUp`) is cancelled in Stripe, which frees its spots. */
    async function check(planId, order, giveUp = isPast(order.heldUntil)) {
        const expire = () => changeOrder(planId, order.id, latest => (latest.status === 'held' ? { ...latest, status: 'expired' } : undefined));
        if (!order.paymentIntentId) return order.status === 'held' && giveUp ? expire() : order;
        const account = await accounts.forOrder(order);
        // The store moved to another Stripe account; a payment nobody finished in a day won't be.
        if (!account) return order.status === 'held' && isPast(new Date(Date.parse(order.createdAt) + 1440 * MINUTE)) ? expire() : order;
        const { stripe } = account;
        let intent = await look(stripe, order.paymentIntentId);
        const waiting = !['succeeded', 'processing', 'canceled'].includes(intent.status) && intent.next_action?.type !== 'verify_with_microdeposits';
        if (order.status === 'held' && giveUp && waiting) {
            // Paid just now after all? Then it can't be cancelled, and is settled as paid.
            intent = await stripe.paymentIntents.cancel(order.paymentIntentId).catch(() => look(stripe, order.paymentIntentId));
        }
        return settle(planId, order.id, intent);
    }

    /** Settle whatever is behind, then return the orders. */
    async function upToDate(planId) {
        const orders = await ordersOf(planId);
        const behind = orders.filter(order => (order.status === 'held' && isPast(order.heldUntil))
            || (order.status === 'processing' && isPast(new Date(Date.parse(order.checkedAt || order.createdAt) + RECHECK)))
            || (onLedger(order) && !order.test && order.ledger !== `${order.status}:${order.refundedCents || 0}` && isPast(new Date(Date.parse(order.updatedAt) + MINUTE)))).slice(0, 20);
        if (!behind.length) return orders;
        await Promise.all(behind.map(order => (order.paymentIntentId || order.status === 'held' ? check(planId, order) : follow(planId, order))
            .catch(error => console.error('[event-tickets] An order could not be checked.', { name: error?.name, code: error?.code }))));
        return ordersOf(planId);
    }

    async function offer(planId) {
        const plan = await loadPlan(planId);
        if (!plan) fail(404, 'This event is no longer available.');
        const page = planPage(plan);
        const ticket = generalTicket(page);
        const storeId = plan.fields?.Stores?.[0] || null;
        const [store, account] = storeId ? await Promise.all([loadStore(storeId), accounts.forStore(storeId)]) : [null, null];
        return { plan, ticket, types: pricedTickets(page), storeId, store, account, direct: directOptions(store), onSale: ticketsOnSale(page) && !plan.fields?.Archived, closed: salesClosed(plan, ticket) };
    }

    /** Check a purchase and work out what it comes to. */
    function price({ onSale, closed, types }, input, type) {
        if (!onSale) fail(409, 'Tickets aren’t on sale right now.');
        if (closed) fail(409, 'Ticket sales have ended.');
        // A page from before there were kinds of ticket only says how many.
        const asked = Object.entries(input.tickets && typeof input.tickets === 'object' ? input.tickets : { general: input.quantity }).filter(([, count]) => count !== 0);
        if (asked.some(([, count]) => !Number.isInteger(Number(count)) || Number(count) < 1)) fail(400, `Choose from 1 to ${MOST_TICKETS} tickets.`);
        if (asked.some(([id]) => !types.some(kind => kind.id === id))) fail(409, 'The tickets just changed. Choose again.', { changed: true });
        const lines = types.map(kind => ({ type: kind.id, name: kind.name || null, price: kind.price, quantity: Number(asked.find(([id]) => id === kind.id)?.[1] || 0) })).filter(line => line.quantity);
        const quantity = lines.reduce((sum, line) => sum + line.quantity, 0);
        if (quantity < 1 || quantity > MOST_TICKETS) fail(400, `Choose from 1 to ${MOST_TICKETS} tickets.`);
        const name = String(input.name || '').replace(/\s+/g, ' ').trim().slice(0, 100);
        const email = String(input.email || '').trim().toLowerCase().slice(0, 200);
        if (!name) fail(400, 'Enter your name.');
        if (!EMAIL.test(email)) fail(400, 'Enter a valid email address.');
        const amounts = orderAmounts(lines, type);
        if (type && amounts.totalCents < 50) fail(409, 'This price is too low to pay online.');
        // The page shows a total before it asks; never charge a different one.
        if (input.totalCents !== amounts.totalCents) fail(409, 'The price just changed. Check the new total, then try again.', { changed: true });
        return {
            quantity, name, email, lines: lines.map(line => ({ type: line.type, name: line.name, quantity: line.quantity, unitCents: Math.round(line.price * 100) })),
            unitCents: amounts.ticketCents / quantity, feeCents: amounts.feeCents, totalCents: amounts.totalCents,
        };
    }

    /** Take the spots for an order, new or being changed, or say how many are left. */
    async function reserve(planId, order, { ticket, types }) {
        const saved = await records.change(planId, current => {
            const orders = current?.orders || [];
            const before = find(orders, order.id);
            if (before && before.status !== 'held') fail(409, 'This order can’t be changed any more. Close this window and start again.');
            const short = (left, name) => fail(409, left > 0 ? `Only ${left} ${name ? `${name} ` : ''}${left === 1 ? 'ticket is' : 'tickets are'} left.` : name ? `${name} is sold out.` : 'Sold out.', { changed: true });
            const left = ticket.max ? ticket.max - takenBy(orders, order.id) : Infinity;
            if (order.quantity > left) short(left);
            for (const line of order.lines) {
                const { limit } = types.find(({ id }) => id === line.type);
                const ofKind = limit ? limit - takenBy(orders, order.id, line.type) : Infinity;
                if (line.quantity > ofKind) short(ofKind, line.name);
            }
            const open = orders.filter(item => item.id !== order.id && item.email === order.email && ['held', 'pending'].includes(item.status));
            if (open.length >= 3) fail(429, 'There are already unpaid orders for this email address. Pay for those first, or contact the host.');
            const next = { ...before, ...order, updatedAt: new Date().toISOString() };
            return { ...current, orders: before ? orders.map(item => (item === before ? next : item)) : [...orders, next] };
        });
        return find(saved.orders, order.id);
    }

    return {
        /** What the event's page shows. `keys` are the orders this browser made: [{ id, key }]. */
        async info(planId, { userId = null, keys = [], manages = false } = {}) {
            const [event, orders] = await Promise.all([offer(planId), upToDate(planId)]);
            const { ticket, account, direct, store, onSale, closed } = event;
            const overall = ticket.max ? Math.max(0, ticket.max - takenBy(orders)) : null;
            const types = event.types.map(({ id, name, note, price: each, limit }) => ({ id, name, note, price: each, left: least(overall, limit && limit - takenBy(orders, null, id)) }));
            const left = types.length && types.every(type => type.left != null) ? least(overall, types.reduce((sum, type) => sum + type.left, 0)) : overall;
            const mine = orders.filter(order => (userId && order.userId === userId) || keys.some(({ id, key }) => order.id === id && order.key === key));
            const sold = orders.filter(order => ['paid', 'processing'].includes(order.status));
            return {
                onSale, closed, left: onSale ? left : null, types: onSale ? types : [], price: onSale ? types[0].price : null, // `price`: for a page from before there were kinds
                card: account && { source: account.source, publishableKey: account.publishableKey, test: account.test },
                direct, terms: termsFor(ticket, store), storeId: event.storeId,
                mine: mine.filter(order => ['paid', 'processing', 'pending', 'failed'].includes(order.status)).map(forBuyer),
                ...(manages && { host: {
                    orders: orders.filter(order => !['held', 'expired'].includes(order.status)).map(forHost).reverse(),
                    sold: sold.reduce((sum, order) => sum + order.quantity, 0),
                    byType: Object.fromEntries(event.types.map(({ id }) => [id, takenBy(sold, null, id)])),
                    waiting: orders.filter(order => ['pending', 'held'].includes(order.status)).reduce((sum, order) => sum + order.quantity, 0),
                    collectedCents: orders.filter(order => ['paid', 'processing'].includes(order.status) && !order.test)
                        .reduce((sum, order) => sum + Math.max(0, ticketCents(order) - (order.refundedCents || 0)), 0),
                } }),
            };
        },

        /** Hold the spots and start a card or bank payment. Trying again with the same order changes it. */
        async start(planId, input, actor = null) {
            const type = /^[a-z_]{2,40}$/.test(input.type || '') ? input.type : 'card';
            const event = await offer(planId);
            const due = price(event, input, type);
            const { account, storeId, plan } = event;
            if (!account) fail(409, 'This store can’t take cards here. Choose another way to pay.');
            const existing = find(await upToDate(planId), input.orderId, String(input.key));
            const again = existing?.status === 'held' && existing.account.publishableKey === account.publishableKey ? existing : null;
            if (['paid', 'processing'].includes(existing?.status)) return { order: forBuyer(existing) };
            let order = await reserve(planId, {
                id: again?.id || randomUUID(), key: again?.key || randomUUID(), ...due, userId: actor?.id || null, storeId,
                method: type, methodName: onlineName(type), status: 'held', test: account.test, account: { source: account.source, publishableKey: account.publishableKey },
                createdAt: again?.createdAt || new Date().toISOString(), heldUntil: new Date(Date.now() + HOLD).toISOString(),
            }, event);
            const payment = {
                amount: due.totalCents,
                description: `${ticketWords(due)}: ${plan.fields?.Name || 'Event'}`.slice(0, 200),
                // Never `sessionId`: that would make this a payment on the plan's own checkout, with its receipt.
                metadata: {
                    ticketPlanId: planId, ticketOrderId: order.id, ticketQuantity: String(due.quantity), planAmountInCents: String(ticketCents(due)),
                    processingFeeInCents: String(due.feeCents), customerName: due.name, customerEmail: due.email,
                },
            };
            let intent;
            try {
                intent = order.paymentIntentId ? await account.stripe.paymentIntents.update(order.paymentIntentId, payment)
                    : await account.stripe.paymentIntents.create({ ...payment, currency: 'usd', automatic_payment_methods: { enabled: true } }, { idempotencyKey: `ticket-${order.id}` });
            } catch (error) {
                console.error('[event-tickets] Stripe did not start a payment.', { type: error?.type, code: error?.code });
                const settled = await check(planId, order, true).catch(() => null);
                if (['paid', 'processing'].includes(settled?.status)) return { order: forBuyer(settled) };
                fail(502, 'The payment could not be started. Nothing was charged. Try again shortly.');
            }
            if (!order.paymentIntentId) order = await changeOrder(planId, order.id, latest => ({ ...latest, paymentIntentId: intent.id }));
            return { order: forBuyer(order), clientSecret: intent.client_secret };
        },

        /** Hold the spots for someone who pays the store directly, until a host confirms it. */
        async payDirect(planId, input, actor = null) {
            const event = await offer(planId);
            const option = event.direct.find(({ key }) => key === input.method);
            if (!option) fail(400, 'Choose a way to pay.');
            const due = price(event, input, null);
            await upToDate(planId);
            // The page sends the same id again after a lost connection, so one purchase is one order.
            const id = /^[0-9a-f-]{36}$/.test(input.orderId || '') ? input.orderId : randomUUID();
            const known = find(await ordersOf(planId), id);
            if (known) return known.key === input.key ? { order: forBuyer(known) } : fail(409, 'Close this window and start again.');
            const order = await reserve(planId, {
                id, key: /^[0-9a-f-]{36}$/.test(input.key || '') ? input.key : randomUUID(), ...due, userId: actor?.id || null, storeId: event.storeId,
                method: option.key, methodName: option.name, status: 'pending', wasPending: true, createdAt: new Date().toISOString(),
            }, event);
            // Where to look when a payment email arrives. Without it a host can still confirm by hand.
            await waiting.change(event.storeId, list => ({ ...list, [order.id]: { planId, at: order.createdAt } }))
                .catch(error => console.error('[event-tickets] An order could not be listed for payment emails.', { name: error?.name }));
            await follow(planId, order);
            return { order: forBuyer(order) };
        },

        /** After paying: see what Stripe says. `giveUp` is someone closing the window without paying. */
        async finish(planId, { orderId, key }, giveUp = false) {
            const order = find(await ordersOf(planId), orderId, String(key));
            if (!order) fail(404, 'That order could not be found.');
            const settled = ['held', 'processing'].includes(order.status) ? await check(planId, order, giveUp) : order;
            return { order: forBuyer(settled) };
        },

        /** What a host does by hand. */
        async byHand(planId, { orderId, action }, actor) {
            const order = find(await ordersOf(planId), orderId);
            if (!order) fail(404, 'That order could not be found.');
            const stale = () => fail(409, 'This order just changed. Look at it again.');
            if (action === 'refunded' && order.paymentIntentId) {
                const settled = await check(planId, order);
                if (settled.status !== 'refunded') {
                    fail(409, settled.refundedCents ? `Stripe shows $${(settled.refundedCents / 100).toFixed(2)} refunded. That is less than the ticket price, so the tickets still count.`
                        : 'Stripe doesn’t show this refund yet. Refund it in Stripe first, then choose this again.');
                }
                return;
            }
            const next = { paid: ['pending', 'paid'], cancelled: ['pending', 'cancelled'], refunded: ['paid', 'refunded'] }[action];
            if (!next || order.paymentIntentId) fail(400, 'That can’t be done with this order.');
            const saved = await changeOrder(planId, orderId, latest => {
                if (latest.status !== next[0]) stale();
                return { ...latest, status: next[1], confirmedBy: actor.id, ...(action === 'paid' && { paidAt: new Date().toISOString() }), ...(action === 'refunded' && { refundedCents: latest.totalCents }) };
            });
            await follow(planId, saved);
        },

        /** The store's direct orders of the last months, for matching them to payment emails: [{ planId, event, order }]. */
        async directOrders(storeId) {
            const list = await waiting.read(storeId) || {};
            const old = Object.entries(list).filter(([, { at }]) => isPast(new Date(Date.parse(at) + 120 * 1440 * MINUTE))).map(([id]) => id);
            if (old.length) await waiting.change(storeId, now => Object.fromEntries(Object.entries(now || {}).filter(([id]) => !old.includes(id))));
            const plans = [...new Set(Object.entries(list).filter(([id]) => !old.includes(id)).map(([, { planId }]) => planId))];
            const found = await Promise.all(plans.map(async planId => {
                const orders = (await ordersOf(planId)).filter(order => list[order.id] && order.storeId === storeId && !order.paymentIntentId);
                if (!orders.length) return [];
                const plan = await loadPlan(planId);
                return plan ? orders.map(order => ({ planId, event: plan.fields?.Name || 'Event', order })) : [];
            }));
            return found.flat();
        },

        /**
         * A payment email settles a direct order. Resolves to 'paid', to 'already' when a host confirmed it by hand first,
         * or to null when the order can't take it. Safe to repeat for the same payment.
         */
        async paidByEmail(planId, orderId, payment) {
            let outcome = null;
            const saved = await changeOrder(planId, orderId, latest => {
                outcome = null;
                if (latest.paymentIntentId || latest.totalCents !== payment.amount_cents) return undefined;
                if (latest.emailPaymentId === payment.id && latest.status === 'paid') { outcome = latest.confirmedBy === 'email' ? 'paid' : 'already'; return undefined; }
                if (latest.emailPaymentId || !['pending', 'paid'].includes(latest.status)) return undefined;
                outcome = latest.status === 'paid' ? 'already' : 'paid';
                return { ...latest, status: 'paid', emailPaymentId: payment.id, ...(outcome === 'paid' && { confirmedBy: 'email', paidAt: new Date(payment.received_at).toISOString() }) };
            });
            if (outcome) await follow(planId, saved);
            return outcome;
        },

        /** Undo that: the order waits for its payment again, or keeps what a host confirmed by hand. */
        async notPaidByEmail(planId, orderId, paymentId) {
            const saved = await changeOrder(planId, orderId, latest => {
                if (latest.emailPaymentId !== paymentId) return undefined;
                const { emailPaymentId, ...rest } = latest;
                return latest.status === 'paid' && latest.confirmedBy === 'email' ? { ...rest, status: 'pending', confirmedBy: null, paidAt: null } : rest;
            });
            if (saved) await follow(planId, saved);
        },

        /** A Stripe event about a ticket. `account` is the one it came from; an order paid elsewhere is left alone. */
        async fromStripe(account, intentId) {
            const intent = await look(account.stripe, intentId);
            const { ticketPlanId: planId, ticketOrderId: orderId } = intent.metadata || {};
            if (!planId || !orderId) return false;
            const order = find(await ordersOf(planId), orderId);
            if (!order || order.account?.source !== account.source || (account.source === 'store' && order.storeId !== account.storeId)) {
                console.warn('[event-tickets] A payment has no matching order.', { orderId });
                return false;
            }
            await settle(planId, orderId, intent);
            return true;
        },
    };
}

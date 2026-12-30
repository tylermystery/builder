// Which ticket order a payment found in email is for.
//
// A guest who pays the store directly is asked to put their order code in the payment's note. When that code
// and the exact amount arrive in an email Gmail vouches for, the order is confirmed without anyone's help.
// Anything less certain (the payer's name and the amount, or only the amount) is suggested to a publisher, who
// confirms it. Never both here and on the plan: a payment settles an order or is added to plans, and the order
// puts the money on the plan (event-ticket-orders.mjs).
import { hasOrderCode, orderCode, ticketWords } from '../../../utils/ticketFees.mjs';
import { words } from './payment-email-matching.mjs';
import { withTryLock } from './payment-email-sync.mjs';

export const paymentColumns = `id, mailbox_id, message_id, source, method, verified, payer, amount_cents, fee_cents, memo, reference, destination,
    subject, problem, received_on::text AS received_on, received_at, status, ignored_reason, allocations`;
const DAY = 86400000;

const isWaiting = order => order.status === 'pending';
const isOpen = order => isWaiting(order) || (order.status === 'paid' && !order.emailPaymentId);
const sameName = (payer, name) => {
    const [first, second] = [words(payer), words(name)];
    return first.length > 1 && second.length > 1 && (first.every(word => second.includes(word)) || second.every(word => first.includes(word)));
};

/** The order whose code is in the payment's note, when the payment can settle it without anyone checking. */
export function certainOrder(payment, orders) {
    if (!payment.verified || payment.problem || !payment.amount_cents) return null;
    const named = orders.filter(({ order }) => hasOrderCode(payment.memo, order.id));
    return named.length === 1 && isOpen(named[0].order) && named[0].order.totalCents === payment.amount_cents ? named[0] : null;
}

const WHY = { cancelled: 'was cancelled', refunded: 'was refunded', paid: 'is already paid, so this may be a second payment' };

/** What a publisher is offered for a waiting payment, or null: { options, best, note }. */
export function suggestOrders(payment, orders) {
    const coded = orders.find(({ order }) => hasOrderCode(payment.memo, order.id));
    const options = orders.filter(({ order }) => isWaiting(order) && order.totalCents === payment.amount_cents && Date.parse(order.createdAt) - DAY <= new Date(payment.received_at).getTime())
        .map(entry => ({ ...entry, by: entry === coded ? 'code' : sameName(payment.payer, entry.order.name) ? 'name' : null }))
        .sort((first, second) => ['code', 'name', null].indexOf(first.by) - ['code', 'name', null].indexOf(second.by));
    let note = null;
    if (coded && !options.some(({ by }) => by === 'code')) {
        const { order } = coded;
        note = `The note has the code of ${order.name}’s ticket order (${coded.event}), which ${isWaiting(order) ? `comes to $${(order.totalCents / 100).toFixed(2)}, not this amount` : WHY[order.status]}.`;
    }
    if (!options.length && !note) return null;
    const names = options.filter(({ by }) => by === 'name');
    const best = options.find(({ by }) => by === 'code') || (names.length === 1 ? names[0] : null);
    return {
        note, best: best && best.order.id,
        options: options.slice(0, 20).map(({ planId, event, order, by }) => ({ planId, orderId: order.id, event, name: order.name, tickets: ticketWords(order), code: orderCode(order.id), by })),
    };
}

export function createTicketPayments({ office, shared }) {
    /** Change a payment in every release, unless another one changed it first. */
    const update = async (pool, storeId, payment, sql, args) => {
        const { conflict } = await shared.change(pool, storeId, client => client.query(sql, [payment.id, ...args]), { id: payment.id, status: payment.status });
        return !conflict;
    };

    /** Settle an order with a payment. False when either changed meanwhile. Finishes what an interruption left. */
    async function settle(pool, storeId, payment, { planId, order }, actorId) {
        if (payment.status === 'pending') {
            const allocations = [{ planId, amountCents: payment.amount_cents, ticketOrderId: order.id, ticket: `${ticketWords(order)} for ${order.name}`, ...(!actorId && { automatic: true }) }];
            if (!await update(pool, storeId, payment, "UPDATE email_payments SET status = 'recording', allocations = $2::jsonb, amount_cents = $3, resolved_by = $4, resolved_at = now() WHERE id = $1",
                [JSON.stringify(allocations), payment.amount_cents, actorId])) return false;
            Object.assign(payment, { status: 'recording', allocations });
        }
        const [allocation] = payment.allocations;
        const outcome = await office.paidByEmail(allocation.planId, allocation.ticketOrderId, payment);
        if (!outcome) {
            await update(pool, storeId, payment, "UPDATE email_payments SET status = 'pending', allocations = '[]'::jsonb, resolved_by = $2, resolved_at = now() WHERE id = $1", [actorId]);
            return false;
        }
        // Confirmed by hand before the email came: its entry on the plan is the one to point at.
        if (outcome === 'already') {
            return update(pool, storeId, payment, "UPDATE email_payments SET status = 'matched', allocations = $2::jsonb WHERE id = $1", [JSON.stringify([{ ...allocation, entryId: `ticket-${allocation.ticketOrderId}` }])]);
        }
        return update(pool, storeId, payment, "UPDATE email_payments SET status = 'matched' WHERE id = $1", []);
    }

    return {
        settle,
        orders: storeId => office.directOrders(storeId),
        undo: (allocation, payment) => office.notPaidByEmail(allocation.planId, allocation.ticketOrderId, payment.id),

        /** Confirm every order whose payment is certain. One a person has already looked at and undone is left to them. Resolves to how many. */
        async matchStore(pool, storeId) {
            const { rows } = await pool.query(`SELECT ${paymentColumns} FROM email_payments WHERE store_id = $1 AND received_at > now() - interval '60 days'
                AND ((status = 'pending' AND resolved_by IS NULL) OR (status = 'recording' AND allocations->0 ? 'ticketOrderId')) ORDER BY received_at LIMIT 200`, [storeId]);
            if (!rows.length) return 0;
            const orders = await office.directOrders(storeId);
            let matched = 0;
            for (const { id, ...seen } of rows) {
                if (seen.status === 'pending' && !certainOrder(seen, orders)) continue;
                try {
                    const { value } = await withTryLock(pool, `email-payment:${id}`, async () => {
                        const { rows: [payment] } = await pool.query(`SELECT ${paymentColumns} FROM email_payments WHERE id = $1 AND store_id = $2`, [id, storeId]);
                        if (payment?.status === 'recording' && payment.allocations[0]?.ticketOrderId) return settle(pool, storeId, payment, {}, null);
                        const found = payment?.status === 'pending' && certainOrder(payment, orders);
                        return found ? settle(pool, storeId, payment, found, null) : false;
                    });
                    if (value) {
                        matched += 1;
                        const settled = orders.find(({ order }) => hasOrderCode(seen.memo, order.id));
                        if (settled) settled.order = { ...settled.order, status: 'paid', emailPaymentId: id };
                    }
                } catch (error) {
                    console.error('[email-payments] A ticket could not be confirmed.', { paymentId: id, name: error?.name });
                }
            }
            return matched;
        },
    };
}

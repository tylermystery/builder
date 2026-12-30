// Ticket money on the plan's payments, where it goes toward the event's balance.
import ledgerLock from './lock-ledger.js';
import { openPool } from './plan-guests.mjs';
import { paymentTotal, readLedger } from '../../../utils/paymentHistory.mjs';
import { ticketWords } from '../../../utils/ticketFees.mjs';

const lock = async (planId, work) => ledgerLock.lockLedger(await openPool(), planId, work);

async function airtable(planId, options = {}) {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/Sessions/${planId}`, {
        ...options, headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`The plan's payments could not be ${options.method ? 'saved' : 'read'} (${response.status})`);
    return response.json();
}

const MANUAL = { cash: 'direct-cash', check: 'direct-check', zelle: 'direct-zelle', cashapp: 'direct-cashapp', etransfer: 'direct-etransfer', ach: 'direct-ach' };
const LEDGER_STATUS = { paid: 'succeeded', processing: 'processing', failed: 'failed', expired: 'failed', refunded: 'refunded', pending: 'voided' }; // pending: confirmed, then undone
const day = value => new Date(value).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles' });

/** An order as a payment entry. Card orders are recognized by their Stripe payment, direct ones as manual payments. */
export function ticketEntry(order) {
    const direct = !order.paymentIntentId;
    const when = order.paidAt || order.updatedAt || order.createdAt;
    const refunded = (order.refundedCents || 0) / 100;
    return {
        amount: order.totalCents / 100,
        planAmount: Math.round(order.unitCents * order.quantity) / 100,
        ...(order.feeCents && { processingFee: order.feeCents / 100 }),
        date: when,
        method: order.methodName,
        status: direct && order.status === 'refunded' ? 'voided' : LEDGER_STATUS[order.status],
        note: `${ticketWords(order)} for ${order.name}, ${order.methodName} on ${day(when)}${order.status === 'processing' ? ' (processing)' : ''}${refunded ? ` | Refunded $${refunded.toFixed(2)}` : ''}`,
        ticketOrder: { id: order.id, quantity: order.quantity },
        emailPaymentId: order.emailPaymentId, // undefined when no email settled it
        ...(direct
            ? { paymentIntentId: null, manualPaymentId: `ticket-${order.id}`, manualMethod: MANUAL[order.method] || 'direct-other', recordedBy: order.confirmedBy === 'email' ? null : order.confirmedBy || null, recordedAt: when }
            : { paymentIntentId: order.paymentIntentId, ...(refunded && { refundedAmount: refunded }) }),
    };
}

/** Put an order's payment on the plan, or bring it up to date. Safe to repeat. */
export async function recordTicketPayment(planId, order, { withLock = lock, request = airtable } = {}) {
    if (!LEDGER_STATUS[order.status]) return;
    await withLock(planId, async () => {
        const history = readLedger(await request(planId));
        const at = history.findIndex(entry => entry.ticketOrder?.id === order.id);
        const entry = ticketEntry(order);
        if (at < 0 && ['failed', 'voided'].includes(entry.status)) return;
        const next = at < 0 ? [...history, entry] : history.with(at, { ...history[at], ...entry, date: history[at].date });
        await request(planId, { method: 'PATCH', body: JSON.stringify({ fields: { 'Amount Received': paymentTotal(next), PaymentHistory: JSON.stringify(next, null, 2) } }) });
    });
}

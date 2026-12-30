// The publisher API behind "Payments from email" on the store dashboard.
import { randomUUID } from 'node:crypto';
import { paymentTotal } from '../../../utils/paymentHistory.mjs';
import { divideReceived } from '../../../utils/linkedPlanBilling.mjs';
import manual from './manual-payments.js';
import dividedPayments from './divided-payments.js';
import { isRecordId, listRecords } from './plan-packages.mjs';
import { sources } from './payment-email-parser.mjs';
import { paymentColumns, suggestOrders } from './event-ticket-payments.mjs';
import { describePlan, historyId, isStillRecorded, suggestPlans } from './payment-email-matching.mjs';
import { withTryLock } from './payment-email-sync.mjs';
import { localOnly } from './shared-email-payments.mjs';

const { auditFields, changeManualPayment, fail, manualPayments, PaymentRequestError } = manual;
const { applyShares, createDividedPayments, shareNames, sharesOf } = dividedPayments;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_PLANS = 12;
const SYNC_TIME = 15000;
const planFields = ['Name', 'Stores', 'PaymentHistory', 'Amount Received', 'Items with Variations', 'Archived'];

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const isPublisher = (store, actorId) => Array.isArray(store?.fields?.PublishPermission) && store.fields.PublishPermission.includes(actorId);

/** Every plan of a store. Airtable shows linked stores to formulas by name, so the id is checked here. */
async function storePlans(store, load) {
    const name = String(store.fields.Name || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const records = await listRecords('Sessions', `FIND('${name}', ARRAYJOIN({Stores}))`, load, planFields);
    return records.filter(record => record.fields?.Stores?.includes(store.id));
}

function readHistory(plan) {
    try {
        const history = JSON.parse(plan.fields?.PaymentHistory?.trim() || '[]');
        if (Array.isArray(history) && history.every(entry => entry && typeof entry === 'object')) {
            if (history.length || !Number(plan.fields?.['Amount Received'])) return history;
            return fail(409, `“${plan.fields.Name || 'That plan'}” has a payment balance but no payment history, so nothing was added to it.`);
        }
    } catch (error) {
        if (error instanceof PaymentRequestError) throw error;
    }
    return fail(409, `“${plan.fields?.Name || 'That plan'}” has unreadable payment history, so nothing was added to it.`);
}

export function createEmailPaymentsHandler(deps) {
    const { authenticate, pool: getPool, load, save, lockLedger, readDue, sync, google, shared = localOnly, readBill = async () => null, readParents = async () => [], tickets = null } = deps;
    const divided = createDividedPayments({ lock: lockLedger, load, save });

    /** Change a payment in every release, unless another one changed it first. */
    async function update(pool, store, payment, sql, args) {
        const { conflict } = await shared.change(pool, store.id, client => client.query(sql, args), { id: payment.id, status: payment.status });
        if (conflict) fail(409, 'This payment was already handled. Refresh the list.');
    }

    /** Change one plan's payments while nothing else can, and log it like any manual payment. */
    async function changePlan(planId, store, actorId, action, change) {
        await lockLedger(planId, async client => {
            const plan = await load(`Sessions/${planId}`);
            if (!plan) return action === 'void' ? undefined : fail(404, 'One of those plans no longer exists.');
            if (!plan.fields?.Stores?.includes(store.id)) return fail(403, 'One of those plans is no longer linked to this store.');
            const changed = change(readHistory(plan));
            if (!changed) return undefined;
            const { updated, previous, payment } = changed;
            await client.query(`INSERT INTO manual_payment_audit
                (id, session_id, payment_id, store_id, actor_id, action, previous_payment, next_payment)
                VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`, [randomUUID(), planId, payment.manualPaymentId, store.id, actorId, action,
                previous ? JSON.stringify(auditFields(previous)) : null, JSON.stringify(auditFields(payment))]);
            return save(`Sessions/${planId}`, { 'Amount Received': paymentTotal(updated), PaymentHistory: JSON.stringify(updated, null, 2) });
        });
    }

    const isOurs = payment => entry => entry.emailPaymentId === payment.id && entry.status !== 'voided';

    /** Save each linked plan's part, including after an interruption. */
    const settle = (payment, planId, store, actorId) => divided.settle(planId, entry => entry.emailPaymentId === payment.id, { storeId: store.id, actorId });

    /**
     * What each chosen plan and its linked plans get. Plans chosen on their own keep the amount
     * typed for them. `chosen` rows with `divide: false` stay on the chosen plan.
     */
    async function divideAllocations(chosen, request) {
        const picked = new Set(chosen.map(row => row.planId));
        const given = new Map(); // so a plan inside two of the chosen plans isn't paid twice
        const divisions = [];
        for (const { divide, ...row } of chosen) {
            let bill = null;
            if (divide) {
                try { bill = await readBill(row.planId, request.url); } catch { fail(503, 'The linked plans’ balances could not be loaded. Nothing was recorded. Try again shortly.'); }
            }
            const rows = (bill?.rows || []).filter(({ id }) => id === row.planId || !picked.has(id))
                .map(item => ({ ...item, dueCents: item.dueCents === null ? null : item.dueCents - (given.get(item.id) || 0) }));
            const shares = rows.length > 1 ? divideReceived(rows, row.amountCents) : null;
            if (rows.length > 1 && !shares) fail(409, `A plan linked to “${rows[0].name}” has an item without a price, so this payment can’t be divided. Fix the price, move that plan to Ideas, or untick “Divide with its linked plans”.`);
            for (const share of shares || []) given.set(share.planId, (given.get(share.planId) || 0) + share.cents);
            const names = new Map(rows.map(({ id, name }) => [id, name]));
            divisions.push({ ...row, ...(shares?.length > 1 && { shares: shares.map(share => ({ ...share, name: names.get(share.planId) })) }) });
        }
        return divisions;
    }

    const addToPlan = (payment, { planId, amountCents, shares }, store, actorId) => changePlan(planId, store, actorId, 'record', history => {
        if (history.some(isOurs(payment))) return null; // already added before an interruption
        const { label } = sources[payment.source] || { label: 'Email' };
        const note = [`${label} payment${payment.payer ? ` from ${payment.payer}` : ''}`, payment.memo && `“${payment.memo}”`, payment.reference && `#${payment.reference}`,
            amountCents < payment.amount_cents && `part of $${(payment.amount_cents / 100).toFixed(2)}`].filter(Boolean).join(' · ');
        const changed = changeManualPayment(history, 'record', { amount: amountCents / 100, method: payment.method, paymentDate: payment.received_on, note }, actorId, store);
        changed.payment.emailPaymentId = payment.id;
        if (shares) applyShares(planId, changed.payment, shares, new Map(shares.map(share => [share.planId, share.name])));
        return changed;
    }).then(() => settle(payment, planId, store, actorId));

    const removeFromPlan = (payment, planId, store, actorId) => changePlan(planId, store, actorId, 'void', history => {
        const entry = history.find(isOurs(payment));
        const current = entry && manualPayments(history).find(({ id }) => id === entry.manualPaymentId);
        if (!current) return null;
        const changed = changeManualPayment(history, 'void', { paymentId: current.id, version: current.version }, actorId, store);
        if (entry.paidTogether) applyShares(planId, changed.payment, sharesOf(planId, entry), shareNames(entry), entry);
        return changed;
    }).then(() => settle(payment, planId, store, actorId));

    async function overview(store, pool) {
        const [mailboxes, payments] = await Promise.all([
            pool.query(`SELECT id, email, status, history_from, scanned_through, last_checked_at, last_error, page_token IS NOT NULL OR scanned_through IS NULL AS unfinished
                FROM payment_mailboxes WHERE store_id = $1 AND status <> 'disconnected' AND find_payments ORDER BY created_at`, [store.id]),
            pool.query(`SELECT ${paymentColumns} FROM email_payments WHERE store_id = $1 ORDER BY received_at DESC, id`, [store.id]),
        ]);
        const base = {
            configured: google.isConfigured(), callbackUrl: google.isConfigured() ? undefined : google.redirectUri, mailboxes: mailboxes.rows,
            sources: Object.fromEntries(Object.entries(sources).map(([key, { label }]) => [key, label])),
        };
        if (!payments.rows.length) return { ...base, payments: [], plans: [] };

        const [records, orders] = await Promise.all([storePlans(store, load), tickets && payments.rows.some(({ status }) => status === 'pending')
            ? tickets.orders(store.id).catch(error => { console.error('[email-payments] Ticket orders could not be read.', { name: error?.name }); return []; }) : []]);
        const plans = records.map(record => describePlan(record, store.fields.PublishPermission));
        const ticketFor = payment => (payment.status === 'pending' ? suggestOrders(payment, orders) : null);
        const byId = new Map(plans.map(plan => [plan.id, plan]));
        const [suggestions, parents] = await Promise.all([suggestPlans(payments.rows, plans, readDue), readParents(plans.map(plan => plan.id))]);
        return {
            ...base,
            parents, // plans with confirmed linked plans, which a payment can be divided between
            plans: plans.filter(plan => !plan.archived).map(({ id, name }) => ({ id, name })),
            payments: payments.rows.map(payment => ({
                ...payment,
                allocations: payment.allocations.map(row => ({
                    ...row, name: byId.get(row.planId)?.name || 'A plan that is no longer here',
                    ...(payment.status === 'matched' && !isStillRecorded(payment, row, byId.get(row.planId)) ? { voided: true } : {}),
                })),
                ...(suggestions.has(payment.id) ? { suggestion: withTicket(nameSuggestion(suggestions.get(payment.id), byId), ticketFor(payment)) } : {}),
            })),
        };
    }

    /** A payment that looks like a ticket's isn't also offered as a sure match for a plan. */
    const withTicket = (suggestion, ticket) => (ticket ? { ...suggestion, ticket, likely: suggestion.likely && !ticket.best && !ticket.note } : suggestion);

    const nameSuggestion = ({ recorded, options, likely }, byId) => ({
        likely,
        options: options.map(option => ({ ...option, name: byId.get(option.planId).name })),
        recorded: recorded && { ...recorded, name: byId.get(recorded.planId).name },
    });

    function readAllocations(input, payment) {
        const rows = Array.isArray(input) ? input : [];
        if (!rows.length || rows.length > MAX_PLANS) fail(400, `Choose between 1 and ${MAX_PLANS} plans.`);
        const allocations = rows.map(({ planId, amountCents, divide } = {}) => {
            if (!isRecordId(planId)) fail(400, 'Choose a plan for each part of the payment.');
            if (!Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > 2147483647) fail(400, 'Enter a positive amount for each plan.');
            return { planId, amountCents, divide: divide === true };
        });
        if (new Set(allocations.map(row => row.planId)).size !== allocations.length) fail(400, 'Choose each plan only once.');
        const total = allocations.reduce((sum, row) => sum + row.amountCents, 0);
        if (payment.amount_cents && total > payment.amount_cents) fail(400, 'Those amounts add up to more than the payment.');
        return { allocations, total };
    }

    /** What `confirm` would do with these amounts. Nothing is saved. */
    async function preview(payment, data, store, actorId, pool, request) {
        const { allocations } = readAllocations(data.allocations, payment);
        for (const row of allocations) {
            const stores = (await load(`Sessions/${row.planId}`))?.fields?.Stores;
            if (!stores?.includes(store.id)) fail(403, 'Choose plans that belong to this store.');
            row.divide &&= stores[0] === store.id;
        }
        return { allocations: await divideAllocations(allocations, request) };
    }

    async function confirm(payment, data, store, actorId, pool, request) {
        if (!['pending', 'recording'].includes(payment.status)) fail(409, 'This payment was already handled. Refresh the list.');
        let { allocations } = payment;
        if (data.ticket || allocations?.[0]?.ticketOrderId) return confirmTicket(payment, data.ticket, store, actorId, pool);
        // An interrupted payment finishes with the plans it started with.
        if (payment.status === 'pending') {
            const read = readAllocations(data.allocations, payment);
            allocations = read.allocations;
            payment.amount_cents ||= read.total;
            for (const row of allocations) {
                const plan = await load(`Sessions/${row.planId}`);
                if (!plan?.fields?.Stores?.includes(store.id)) fail(403, 'Choose plans that belong to this store.');
                readHistory(plan);
                row.divide &&= plan.fields.Stores[0] === store.id; // linked plans are paid to the plan's own store
            }
            allocations = await divideAllocations(allocations, request);
            await update(pool, store, payment, `UPDATE email_payments SET status = 'recording', allocations = $2::jsonb, amount_cents = $3, resolved_by = $4, resolved_at = now() WHERE id = $1`,
                [payment.id, JSON.stringify(allocations), payment.amount_cents, actorId]);
            payment.status = 'recording';
        }
        try {
            for (const allocation of allocations) await addToPlan(payment, allocation, store, actorId);
        } catch (error) {
            console.error('[email-payments] A payment was only partly recorded.', { paymentId: payment.id, status: error.status || null });
            fail(503, `This payment wasn’t completely saved. Choose “Finish recording” to try again; it won’t be added twice.${error instanceof PaymentRequestError ? ` (${error.message})` : ''}`);
        }
        await update(pool, store, payment, "UPDATE email_payments SET status = 'matched' WHERE id = $1", [payment.id]);
    }

    /** The payment is for a ticket order: that confirms the order, which puts the money on its event. */
    async function confirmTicket(payment, ticket, store, actorId, pool) {
        let found = {};
        if (payment.status === 'pending') {
            found = (await tickets?.orders(store.id) || []).find(({ planId, order }) => planId === ticket.planId && order.id === ticket.orderId);
            if (found?.order.status !== 'pending') fail(409, 'That ticket order is no longer waiting for a payment. Refresh the list.');
            if (found.order.totalCents !== payment.amount_cents) fail(409, 'That ticket order is for a different amount.');
        }
        let done;
        try { done = await tickets.settle(pool, store.id, payment, found, actorId); } catch (error) {
            console.error('[email-payments] A ticket was only partly confirmed.', { paymentId: payment.id, name: error?.name });
            fail(503, 'This payment wasn’t completely saved. Choose “Finish recording” to try again; it won’t be added twice.');
        }
        if (!done) fail(409, 'That ticket order or this payment just changed. Refresh the list.');
    }

    /** The payment was typed in by hand before: tie the email to it without adding anything. */
    async function link(payment, data, store, actorId, pool) {
        if (payment.status !== 'pending') fail(409, 'This payment was already handled. Refresh the list.');
        if (!isRecordId(data.planId) || typeof data.entryId !== 'string') fail(400, 'Choose the payment that was already recorded.');
        const plan = await load(`Sessions/${data.planId}`);
        if (!plan?.fields?.Stores?.includes(store.id)) fail(403, 'Choose a plan that belongs to this store.');
        const entry = readHistory(plan).find(item => historyId(item) === data.entryId && item.status !== 'voided');
        if (!entry) fail(409, 'That recorded payment changed. Refresh the list.');
        const { rows: taken } = await pool.query("SELECT 1 FROM email_payments WHERE store_id = $1 AND status = 'matched' AND allocations @> $2::jsonb",
            [store.id, JSON.stringify([{ planId: data.planId, entryId: data.entryId }])]);
        if (taken.length) fail(409, 'Another email is already matched to that recorded payment.');
        const amountCents = Math.round(Number(entry.amount) * 100);
        await update(pool, store, payment, "UPDATE email_payments SET status = 'matched', allocations = $2::jsonb, resolved_by = $3, resolved_at = now() WHERE id = $1",
            [payment.id, JSON.stringify([{ planId: data.planId, amountCents, entryId: data.entryId }]), actorId]);
    }

    /** Back to the review list. Anything this email added to a plan is voided there. */
    async function reopen(payment, data, store, actorId, pool) {
        if (payment.status === 'pending') return;
        for (const allocation of payment.allocations) {
            if (allocation.ticketOrderId) await tickets.undo(allocation, payment);
            else if (!allocation.entryId) await removeFromPlan(payment, allocation.planId, store, actorId);
        }
        await update(pool, store, payment, "UPDATE email_payments SET status = 'pending', allocations = '[]'::jsonb, ignored_reason = NULL, resolved_by = $2, resolved_at = now() WHERE id = $1", [payment.id, actorId]);
    }

    async function ignore(payment, data, store, actorId, pool) {
        if (payment.status !== 'pending') fail(409, 'This payment was already handled. Refresh the list.');
        await update(pool, store, payment, "UPDATE email_payments SET status = 'ignored', resolved_by = $2, resolved_at = now() WHERE id = $1", [payment.id, actorId]);
    }

    const paymentActions = { preview, confirm, link, reopen, ignore };

    async function readMailbox(data, store, pool) {
        if (!uuid.test(data.mailboxId || '')) fail(400, 'Choose a mailbox.');
        const { rows: [mailbox] } = await pool.query("SELECT * FROM payment_mailboxes WHERE id = $1 AND store_id = $2 AND status <> 'disconnected' AND find_payments", [data.mailboxId, store.id]);
        return mailbox || fail(404, 'That mailbox is no longer connected.');
    }

    return async request => {
        try {
            if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
            const actor = authenticate(request);
            if (!actor) fail(401, 'Sign in as a store publisher to see payments from email.');
            const data = request.method === 'GET' ? Object.fromEntries(new URL(request.url).searchParams) : await request.json().catch(() => null);
            if (!isRecordId(data?.storeId)) fail(400, 'Choose a store.');
            const store = await load(`Stores/${data.storeId}`);
            if (!isPublisher(store, actor.id)) fail(403, 'Only this store’s publishers can see payments from email.');
            const pool = getPool();
            if (data.action !== 'connect') await shared.sync(pool, store.id); // found or handled in other releases
            if (request.method === 'GET') return json(200, await overview(store, pool));

            if (Object.hasOwn(paymentActions, data.action || '')) {
                if (!uuid.test(data.paymentId || '')) fail(400, 'Choose a payment.');
                const { locked, value } = await withTryLock(pool, `email-payment:${data.paymentId}`, async () => {
                    const { rows: [payment] } = await pool.query(`SELECT ${paymentColumns} FROM email_payments WHERE id = $1 AND store_id = $2`, [data.paymentId, store.id]);
                    if (!payment) fail(404, 'That payment is no longer here.');
                    return paymentActions[data.action](payment, data, store, actor.id, pool, request);
                });
                if (!locked) fail(409, 'Someone else is updating this payment. Refresh the list.');
                return json(200, { ok: true, ...value });
            }
            if (data.action === 'connect') {
                if (!google.isConfigured()) fail(503, 'Gmail isn’t set up for this site yet.');
                return google.start({ storeId: store.id, actorId: actor.id, from: readStart(data.from), timeZone: readTimeZone(data.timeZone) });
            }
            const mailbox = ['sync', 'rescan', 'disconnect'].includes(data.action) ? await readMailbox(data, store, pool) : fail(400, 'Choose an action.');
            if (data.action === 'sync') {
                const result = await sync(mailbox.id, Date.now() + SYNC_TIME);
                const confirmed = result.done && tickets ? await tickets.matchStore(pool, store.id).catch(error => { console.error('[email-payments] Tickets could not be matched.', { name: error?.name }); return 0; }) : 0;
                return json(200, { ...result, ...(confirmed && { tickets: confirmed }) });
            }
            if (data.action === 'rescan') {
                const from = readStart(data.from);
                await shared.change(pool, store.id, client => client.query('UPDATE payment_mailboxes SET history_from = $2, scan_from = $2, page_token = NULL, scan_started_at = NULL, updated_at = now() WHERE id = $1', [mailbox.id, from]));
                return json(200, { ok: true });
            }
            await google.revoke(mailbox, pool);
            await shared.change(pool, store.id, client => client.query(`UPDATE payment_mailboxes SET status = 'disconnected', encrypted_refresh_token = NULL, token_iv = NULL, token_tag = NULL,
                page_token = NULL, scan_started_at = NULL, updated_at = now() WHERE id = $1`, [mailbox.id]));
            return json(200, { ok: true });
        } catch (error) {
            if (error instanceof PaymentRequestError) return json(error.status, { error: error.message });
            console.error('[email-payments] Request failed.', { name: error?.name, code: typeof error?.code === 'string' ? error.code : null });
            return json(503, { error: 'Payments from email are temporarily unavailable. Try again shortly.' });
        }
    };
}

function readStart(value) {
    const date = new Date(`${value}T00:00:00Z`);
    if (!/^20\d\d-\d\d-\d\d$/.test(value || '') || !Number.isFinite(date.getTime()) || date > new Date()) fail(400, 'Choose a start date in the past.');
    if (Date.now() - date.getTime() > 5 * 366 * 86400000) fail(400, 'Choose a start date within the last five years.');
    return date.toISOString();
}

function readTimeZone(value) {
    try { return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone; } catch { return 'America/Los_Angeles'; }
}

// Checkout for a plan that is paid together with the plans linked to it.
//
// GET  ?planId=…  what is due on the plan and each linked plan, or { linked: false } for a plan paid on its own
// POST            creates or updates the Stripe payment. Everything is worked out again here, so what is charged
//                 and how it is divided never depend on what the page was showing. When that has changed since,
//                 nothing is charged and the new amounts are sent back to be reviewed.
import { getDatabase } from '@netlify/database';
import { isRecordId, readPlanBill, requestAirtable } from './utils/plan-packages.mjs';
import { readLiveShopItems, readShopItems } from './utils/package-catalog-items.mjs';
import { sharedPackageLinks } from './utils/shared-package-links.mjs';
import { catalogAccess } from './utils/published-catalog.mjs';
import { sharesToMetadata, splitPayment } from '../../utils/linkedPlanBilling.mjs';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const cents = value => Math.max(0, Math.round(Number(value) || 0));
const MINIMUM = 50; // Stripe's smallest charge

async function stripeIntent(body, split) {
    const { default: intents } = await import('./create-payment-intent.js');
    const response = await intents.createIntent({ httpMethod: 'POST', body: JSON.stringify(body) }, { split });
    return json(response.statusCode, JSON.parse(response.body));
}

/** The part of the payment that is for the plans, or an error message. */
function amountToPay({ pay, amount, tip, chipInTotal }, { totalDueCents, depositCents }) {
    if (pay === 'full') return { due: totalDueCents };
    if (pay === 'deposit') return { due: depositCents || totalDueCents };
    const due = cents(amount) - cents(tip) - cents(chipInTotal);
    if (due < MINIMUM || due > totalDueCents) return { error: 'Enter an amount from $0.50 up to the balance due.' };
    return { due };
}

export function createLinkedCheckoutHandler({ getPool = () => getDatabase().pool, load = requestAirtable, readShop = readShopItems, packageLinks = null, createIntent = stripeIntent } = {}) {
    return async request => {
        if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        const body = request.method === 'POST' ? await request.json().catch(() => null) : null;
        const planId = body ? body.sessionId : new URL(request.url).searchParams.get('planId');
        if (!isRecordId(planId)) return json(400, { error: 'Select a saved plan.' });
        try {
            const pool = getPool();
            await packageLinks?.sync(pool); // links made in other releases
            const bill = await readPlanBill(planId, pool, load, readShop);
            const quote = bill ? { linked: true, ...bill.quote } : { linked: false };
            if (request.method === 'GET') return json(200, quote);

            if (!bill || quote.unknown.length || quote.totalDueCents !== body.expectedDueCents) {
                return json(409, { error: 'A balance changed while you were checking out. Please review the new total before paying.', quote });
            }
            if (quote.totalDueCents <= 0) return json(409, { error: 'Nothing is due on these plans.', quote });
            const { due, error } = amountToPay(body, quote);
            if (error) return json(400, { error });
            const amount = Math.max(MINIMUM, due + cents(body.tip) + cents(body.chipInTotal));
            // Never charge anything but the amount that was on the screen.
            if (cents(body.amount) !== amount) return json(400, { error: 'The amount to pay didn’t match these plans. Please close checkout and try again.' });
            const split = (planCents, discountCents) => {
                // A promotion is for the plan's own items. As on any plan, the discount isn't recorded as paid.
                const rows = bill.rows.map((row, index) => (index ? row : { ...row, dueCents: row.dueCents - Math.min(discountCents, Math.max(0, row.dueCents)) }));
                const shares = splitPayment(rows, planCents, { deposit: body.pay === 'deposit' });
                return { ownInCents: shares[0].cents, metadata: sharesToMetadata(shares.length > 1 ? shares : []) };
            };
            return await createIntent({ ...body, amount }, split);
        } catch (error) {
            console.error('[linked-checkout] Could not prepare the payment:', error?.message || error);
            return json(503, { error: 'Checkout is temporarily unavailable. Nothing was charged. Please try again.' });
        }
    };
}

const live = createLinkedCheckoutHandler({ packageLinks: sharedPackageLinks });
const preview = createLinkedCheckoutHandler({ packageLinks: sharedPackageLinks, readShop: readLiveShopItems });
export default request => (catalogAccess(new URL(request.url), process.env.NETLIFY_DEV) === 'read-only' ? preview : live)(request);
export const config = { path: '/api/linked-checkout' };

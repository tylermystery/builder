// Which linked plans are paid with a plan, and how one payment is divided between them.
// All amounts are whole cents. A balance below zero is credit.

/** Statuses a linked plan can have. Done and Archived leave whether it counts as it was. */
export const LINKED_PLAN_STATUSES = ['idea', 'confirmed', 'done', 'archived'];
export const countsAfter = (status, counts) => (status === 'confirmed' ? true : status === 'idea' ? false : counts);

export const depositOf = totalCents => Math.round(totalCents * 0.35);

const storeOf = plan => plan?.storeId || null;

/**
 * Why a linked plan is not paid with the plan it is in, or null when it is.
 * 'idea': not confirmed. 'package': published for others to use, so paying it here would mark
 * it paid for everyone. 'store': another store is paid for it.
 */
export function whyNotPaidTogether(link, plans, storeId) {
    if (link.counts === false) return 'idea';
    const plan = plans.get(link.child_plan_id);
    if (!plan) return null; // it can't be loaded, so its balance is unknown rather than left out
    if (plan.published) return 'package';
    return storeOf(plan) === storeId ? null : 'store';
}

/**
 * The plans paid together with this one: itself first, then linked plans from the oldest link
 * to the newest, then plans inside those. A plan linked in several places appears once.
 * `via` is the link on the first plan that brings each one in.
 */
export function plansPaidTogether(rootId, children, plans) {
    const storeId = storeOf(plans.get(rootId));
    const found = new Map([[rootId, null]]);
    for (const [id, via] of found) {
        for (const link of children.get(id) || []) {
            if (found.has(link.child_plan_id) || whyNotPaidTogether(link, plans, storeId)) continue;
            found.set(link.child_plan_id, via || link.id);
        }
    }
    return [...found].map(([id, via]) => ({ id, via }));
}

const sum = (rows, amount) => rows.reduce((total, row) => total + amount(row), 0);

/** What is due on these plans together, and the 35% deposits still due on them. Null when a price is unknown. */
export function amountsDue(rows) {
    if (rows.some(row => !Number.isSafeInteger(row.dueCents) || !Number.isSafeInteger(row.totalCents))) return { totalDueCents: null, depositCents: null };
    const totalDueCents = sum(rows, row => row.dueCents);
    const credit = -sum(rows, row => Math.min(0, row.dueCents));
    return { totalDueCents, depositCents: Math.max(0, sum(rows, depositDue) - credit) };
}

function depositDue({ totalCents, dueCents }) {
    const received = totalCents - dueCents;
    return Math.max(0, Math.min(dueCents, depositOf(totalCents) - received));
}

/**
 * Divide a payment. Credit on any of the plans is used too: that plan's share is negative, and
 * the plans that owe money get that much more, so shares always add up to the payment.
 * The first plan is paid first, then the rest in order. A deposit goes to every plan's deposit
 * before any of it goes further.
 */
export function splitPayment(rows, amountCents, { deposit = false } = {}) {
    const shares = new Map(rows.map(row => [row.id, 0]));
    let left = amountCents;
    for (const { id, dueCents } of rows) {
        if (dueCents >= 0) continue;
        shares.set(id, dueCents);
        left -= dueCents;
    }
    const pay = limit => {
        for (const row of rows) {
            const part = Math.max(0, Math.min(left, limit(row) - Math.max(0, shares.get(row.id))));
            shares.set(row.id, shares.get(row.id) + (row.dueCents > 0 ? part : 0));
            if (row.dueCents > 0) left -= part;
        }
    };
    if (deposit) pay(depositDue);
    pay(row => row.dueCents);
    if (left > 0) shares.set(rows[0].id, shares.get(rows[0].id) + left); // more than was owed stays on the plan that was paid
    return rows.map(({ id }) => ({ planId: id, cents: shares.get(id) })).filter((share, index) => index === 0 || share.cents !== 0);
}

/**
 * Divide money received outside of checkout: cash, Zelle, or found in email. `rows` are the plans
 * paid together. `before` is how this payment was divided until now, when its amount is corrected:
 * that is taken back first, and those plans keep their place in the order.
 * Null when a price is unknown. With nothing owed, all of it stays on the plan it was added to.
 */
export function divideReceived(rows, amountCents, before = []) {
    const had = new Map(before.map(share => [share.planId, share.cents]));
    const now = new Map(rows.map(row => [row.id, row.dueCents]));
    const ids = new Set([rows[0].id, ...had.keys(), ...now.keys()]);
    if (rows.some(row => !Number.isSafeInteger(row.dueCents))) return null;
    // A plan that is no longer linked keeps at most what it was given.
    const owed = [...ids].map(id => ({ id, dueCents: (now.get(id) || 0) + (had.get(id) || 0) }));
    if (sum(owed, row => row.dueCents) <= 0) return [{ planId: rows[0].id, cents: amountCents }];
    return splitPayment(owed, amountCents);
}

/** What each share is still worth after part of the payment was refunded. They add up to what is left. */
export function sharesAfterRefund(shares, refundedCents, chargedCents) {
    const paid = sum(shares, share => share.cents);
    const left = refundedCents >= chargedCents ? 0 : Math.max(0, paid - refundedCents);
    let running = 0;
    let before = 0;
    return shares.map(({ planId, cents }) => {
        running += cents;
        const upTo = paid > 0 ? Math.round(running * left / paid) : 0;
        const after = upTo - before;
        before = upTo;
        return { planId, cents: after };
    });
}

// The split is kept on the Stripe payment itself, so whichever release hears about the payment,
// or about a refund months later, divides it the same way.
const KEY = 'planShares';
const KEYS = 12; // 12 × 17 plans, more than one plan can have inside it (see MAX_TREE)
const PER_KEY = 17; // Stripe allows 500 characters in each

/** The split as Stripe metadata. Keys that aren't needed are blank, which removes an earlier split. */
export function sharesToMetadata(shares = []) {
    const parts = shares.map(({ planId, cents }) => `${planId}:${cents}`);
    return Object.fromEntries(Array.from({ length: KEYS }, (_, index) => [`${KEY}${index}`, parts.slice(index * PER_KEY, (index + 1) * PER_KEY).join(',')]));
}

/** The split saved on a payment, or null when it is for one plan only or doesn't add up to `amountCents`. */
export function sharesFromMetadata(metadata = {}, amountCents) {
    const text = Array.from({ length: KEYS }, (_, index) => metadata[`${KEY}${index}`]).filter(Boolean).join(',');
    if (!text) return null;
    const shares = text.split(',').map(part => {
        const [planId, cents] = part.split(':');
        return { planId, cents: Number(cents) };
    });
    const valid = shares.every(({ planId, cents }) => /^rec[A-Za-z0-9]{10,20}$/.test(planId) && Number.isSafeInteger(cents));
    return valid && sum(shares, share => share.cents) === amountCents ? shares : null;
}

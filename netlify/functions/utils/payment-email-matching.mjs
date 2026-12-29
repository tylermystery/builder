// Suggests which plan each emailed payment is for. Nothing here records a payment:
// a publisher confirms every one.
import { isManualPayment } from '../../../utils/paymentHistory.mjs';

const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const monthPattern = /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\b/i;
const companyWords = new Set(['llc', 'inc', 'ltd', 'corp', 'co', 'company', 'corporation', 'llp', 'lp']);
// Words that say what a plan is, not whose it is.
const plainWords = new Set(['rent', 'monthly', 'month', 'plan', 'payment', 'payments', 'lease', 'studio', 'storage', 'current', 'new', 'old', 'draft', 'copy',
    'invoice', 'the', 'and', 'for', 'of', 'to', 'a', 'details', 'potential', 'remainder', 'start', 'thru', 'party', 'event', 'project', 'space', 'deposit', 'untitled']);
const autoNamed = /^new plan\b/i;
const DAY = 86400000;

export const words = value => String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/['’]s\b/g, '').replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
export const payerKey = payer => words(payer).join(' ');

/** The month a name or memo mentions, such as "Gordon October" or "Rent Oct 2026". */
export function monthIn(value) {
    const name = String(value || '').match(monthPattern)?.[1]?.toLowerCase().slice(0, 3);
    if (!name) return null;
    return { month: months.findIndex(month => month.startsWith(name)) + 1, year: Number(String(value).match(/\b(20\d\d)\b/)?.[1]) || null };
}

const sameMonth = (first, second) => Boolean(first && second) && first.month === second.month && (!first.year || !second.year || first.year === second.year);

/** Put a year on a month mentioned in a payment: the one nearest to when it arrived. */
function nearestYear(mentioned, receivedOn) {
    if (!mentioned || mentioned.year) return mentioned;
    const [year, month] = receivedOn.split('-').map(Number);
    const distance = mentioned.month - month;
    return { month: mentioned.month, year: distance > 6 ? year - 1 : distance < -6 ? year + 1 : year };
}

/** What is left of a plan's name without months, dates and general words: usually whose plan it is. */
const planBase = name => (autoNamed.test(name) ? '' : words(name).filter(word => !plainWords.has(word) && !monthPattern.test(word) && !/^\d+$/.test(word)).join(' '));

export function describePlan(record, publishers = []) {
    const fields = record.fields || {};
    let data = {};
    let history = [];
    try { data = JSON.parse(fields['Items with Variations'] || '{}') || {}; } catch {}
    try { history = JSON.parse(fields.PaymentHistory || '[]'); } catch {}
    const details = data.eventDetails || {};
    const name = [details.eventName, fields.Name].find(value => typeof value === 'string' && value.trim())?.trim() || 'Untitled plan';
    const dated = [].concat(details.date || [])[0];
    const date = /^20\d\d-\d\d/.test(dated || '') ? { month: Number(dated.slice(5, 7)), year: Number(dated.slice(0, 4)) } : null;
    const named = autoNamed.test(name) ? null : monthIn(name);
    return {
        id: record.id,
        name,
        month: named ? { ...named, year: named.year || (date?.month === named.month ? date.year : null) } : date,
        base: planBase(name),
        nameWords: new Set(autoNamed.test(name) ? [] : words(name)),
        people: Object.entries(data.userProfiles || {}).filter(([id]) => !publishers.includes(id)).map(([, person]) => words(person?.name || person)),
        history: Array.isArray(history) ? history.filter(entry => entry && typeof entry === 'object') : [],
        archived: Boolean(fields.Archived),
    };
}

// How sure we are that a plan is this payer's: 3 confirmed before, 2 full name, 1 first name only.
function personScore(plan, payer, knownIds, knownBases) {
    if (knownIds.has(plan.id) || (plan.base && knownBases.has(plan.base))) return 3;
    const company = payer.some(word => companyWords.has(word));
    const name = payer.filter(word => !companyWords.has(word) && word.length > 1);
    if (!name.length) return 0;
    const matches = list => name.every(word => list.includes(word));
    if (name.length > 1 && (matches([...plan.nameWords]) || plan.people.some(matches))) return 2;
    if (company || name[0].length < 3 || plainWords.has(name[0])) return 0;
    return plan.nameWords.has(name[0]) || plan.people.some(person => person[0] === name[0] && person.length === 1) ? 1 : 0;
}

const historyId = entry => entry.manualPaymentId || `${entry.recordedAt || entry.date}|${entry.amount}`;

/** The hand-recorded payment that looks like this email, so it isn't added twice. */
function alreadyRecorded(payment, plans, scores, claimed) {
    if (!payment.amount_cents) return null;
    let best = null;
    for (const plan of plans) {
        const known = (scores.get(plan.id) || 0) > 0;
        for (const entry of plan.history) {
            if (!isManualPayment(entry) || entry.status === 'voided' || entry.emailPaymentId || entry.paidTogether?.planId || claimed.has(`${plan.id}|${historyId(entry)}`)) continue;
            if (Math.round(Number(entry.amount) * 100) !== payment.amount_cents) continue;
            const days = (Date.parse(`${(entry.paymentDate || entry.date || '').slice(0, 10)}T00:00:00Z`) - Date.parse(`${payment.received_on}T00:00:00Z`)) / DAY;
            // Without a payment date, the entry only has the day someone typed it in, which can be much later.
            const near = Math.abs(days) <= (known ? 10 : 3) || (known && !entry.paymentDate && days > 0);
            if (!near) continue;
            const distance = Math.abs(days) + (known ? 0 : 1000);
            if (!best || distance < best.distance) best = { planId: plan.id, entryId: historyId(entry), distance };
        }
    }
    return best;
}

/** Payers confirmed before, and the plans they went to. Undoing a match forgets it. */
function knownPayers(resolved, plans) {
    const known = new Map();
    for (const payment of resolved) {
        const key = payerKey(payment.payer);
        if (!key || payment.status !== 'matched') continue;
        if (!known.has(key)) known.set(key, { ids: new Set(), bases: new Set() });
        for (const { planId } of payment.allocations || []) {
            known.get(key).ids.add(planId);
            if (plans.get(planId)?.base) known.get(key).bases.add(plans.get(planId).base);
        }
    }
    return known;
}

/**
 * Suggestions for each waiting payment. `loadDue(ids)` returns a Map of plan id to cents still due,
 * and is only asked about plans that could belong to a payer.
 */
export async function suggestPlans(payments, planList, loadDue) {
    const plans = new Map(planList.map(plan => [plan.id, plan]));
    const waiting = payments.filter(payment => payment.status === 'pending').sort((first, second) => first.received_at - second.received_at);
    const known = knownPayers(payments, plans);
    const claimed = new Set(payments.flatMap(payment => (payment.allocations || []).filter(row => row.entryId).map(row => `${row.planId}|${row.entryId}`)));

    const scoresByPayer = new Map();
    for (const payment of waiting) {
        const key = payerKey(payment.payer);
        if (!key || scoresByPayer.has(key)) continue;
        const { ids = new Set(), bases = new Set() } = known.get(key) || {};
        const scores = new Map();
        for (const plan of planList) {
            const score = plan.archived ? 0 : personScore(plan, words(payment.payer), ids, bases);
            if (score) scores.set(plan.id, score);
        }
        // A full name or an earlier match beats sharing a first name.
        const strongest = Math.max(0, ...scores.values());
        if (strongest > 1) for (const [id, score] of scores) if (score === 1) scores.delete(id);
        scoresByPayer.set(key, scores);
    }

    const candidates = [...new Set([...scoresByPayer.values()].flatMap(scores => [...scores.keys()]))].slice(0, 200);
    const due = candidates.length ? new Map(await loadDue(candidates)) : new Map();
    const suggestions = new Map();
    for (const payment of waiting) {
        const scores = scoresByPayer.get(payerKey(payment.payer)) || new Map();
        const recorded = alreadyRecorded(payment, planList, scores, claimed);
        if (recorded) claimed.add(`${recorded.planId}|${recorded.entryId}`);

        const memoMonth = nearestYear(monthIn(payment.memo), payment.received_on);
        const amount = payment.amount_cents;
        const options = [...scores].map(([id, person]) => {
            const plan = plans.get(id);
            const left = due.get(id) ?? null;
            const month = sameMonth(memoMonth, plan.month);
            const exact = Boolean(amount) && left === amount;
            const fits = left === null ? person > 1 : left > 0 && amount <= left;
            let score = person * 2 + (month ? 3 : memoMonth && plan.month ? -2 : 0);
            if (left !== null && amount) score += exact ? 2 : left <= 0 ? -3 : amount < left ? 0.5 : 0;
            return { plan, planId: id, score, due: left, strong: Boolean(amount) && fits && (person > 1 ? month || exact : month) };
        }).sort((first, second) => second.score - first.score || monthOrder(first.plan) - monthOrder(second.plan) || first.plan.name.localeCompare(second.plan.name));

        const [best, next] = options;
        const likely = Boolean(!recorded && payment.verified && !payment.problem && best?.strong && (!next || best.score > next.score));
        // Payments are read oldest first, so one plan isn't offered to two of them for the same money.
        if (likely && best.due !== null) due.set(best.planId, best.due - amount);
        suggestions.set(payment.id, {
            likely,
            recorded: recorded && { planId: recorded.planId, entryId: recorded.entryId },
            options: options.slice(0, 5).map(({ planId, due: left }) => ({ planId, dueCents: left })),
        });
    }
    return suggestions;
}

const monthOrder = plan => (plan.month ? (plan.month.year || 2000) * 12 + plan.month.month : Infinity);

/** Whether each plan a payment was added to still counts it, as someone can void it on the plan. */
export const isStillRecorded = (payment, allocation, plan) => !plan || Boolean(allocation.entryId) ||
    plan.history.some(entry => entry.emailPaymentId === payment.id && entry.status !== 'voided');
export { historyId };

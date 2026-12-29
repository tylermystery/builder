// Checkout for a plan with linked plans: what the server says is due, and its lines in the summary.
// The checkout window itself is in modal.js.
import { state } from '../state.js';
import { saveSessionToAirtable } from '../api.js';
import { planText } from '../utils/planWording.js';
import { cannotEditPlan } from '../utils/planAccess.js';
import { escapeHtml } from '../utils.js';
import { canLinkPackages, getPlanPackages, linkedPlansLoaded, refreshLinkedPlans, setLinkedPlanStatus } from './presentation/planPackages.js';

const dollars = cents => `$${(Math.abs(cents) / 100).toFixed(2)}`;
const price = cents => (cents == null ? 'Price unknown' : cents < 0 ? `${dollars(cents)} credit` : dollars(cents));

/** A balance changed since it was shown. `quote` has the new amounts. */
export class BalanceChanged extends Error {
    constructor(message, quote) { super(message); this.quote = quote; }
}

/**
 * What is due on the open plan and its confirmed linked plans, or null when it has none.
 * The server reads the saved plan, so changes still being saved go first.
 */
export async function loadLinkedQuote() {
    const packages = await linkedPlansLoaded();
    if (!packages.length) return null;
    if (state.ui.saveState !== 'SAVED' && !cannotEditPlan()) await saveSessionToAirtable();
    const response = await fetch(`/api/linked-checkout?${new URLSearchParams({ planId: state.session.id })}`);
    const quote = await response.json().catch(() => null);
    if (!response.ok || !quote) throw new Error(quote?.error || planText('The balances of the linked {plans} could not be loaded. Please try again.'));
    return quote.linked ? quote : null;
}

/** Create or update the payment. Plans with nothing linked use the ordinary request. */
export async function requestCheckoutIntent(body, quote, pay) {
    const response = await fetch(quote ? '/api/linked-checkout' : '/api/create-payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(quote ? { ...body, pay, expectedDueCents: quote.totalDueCents } : body)
    });
    const data = await response.json().catch(() => null);
    if (response.status === 409 && data?.quote) {
        await refreshLinkedPlans(); // so the rest of the page shows the new balances too
        throw new BalanceChanged(data.error, data.quote.linked ? data.quote : null);
    }
    if (!response.ok || !data) throw new Error(data?.error || 'Could not update payment intent.');
    return data;
}

/** Confirmed linked plans as lines of the order, and the rest below. `onChange` runs after one is moved. */
export function renderLinkedLines(list, quote, onChange) {
    const move = (button, id, status) => button.addEventListener('click', async event => {
        event.stopPropagation();
        button.disabled = true;
        if (await setLinkedPlanStatus(id, status)) await onChange();
        else button.disabled = false;
    });
    for (const line of quote?.lines || []) {
        const row = document.createElement('li');
        row.className = 'checkout-linked-plan';
        row.innerHTML = `<div class="summary-item-details"><span class="summary-item-name">${escapeHtml(line.name)}</span>
            <small class="checkout-summary-note">${planText('Linked {plan}')}${line.inside.length ? ` · includes ${escapeHtml(line.inside.join(', '))}` : ''}</small></div>
            <span class="summary-item-price">${price(line.dueCents)}</span>`;
        if (canLinkPackages()) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = 'Move to Ideas';
            button.setAttribute('aria-label', `Move ${line.name} to Ideas`);
            move(button, line.id, 'idea');
            row.firstElementChild.append(button);
        }
        list.append(row);
    }
}

/** Linked plans that aren't being paid now: ideas, and ones paid on their own. Null when there are none. */
export function linkedPlansNotPaid(onChange) {
    const rows = getPlanPackages(state.session.id).filter(pack => pack.counts === false || pack.separate);
    if (!rows.length) return null;
    const section = document.createElement('div');
    section.className = 'checkout-ideas-section';
    section.innerHTML = `<p class="checkout-ideas-hint">${planText('Linked {plans} not in this total')}</p><ul class="checkout-summary-list"></ul>`;
    for (const pack of rows) {
        const row = document.createElement('li');
        row.className = 'checkout-idea-item';
        const canConfirm = !pack.separate && canLinkPackages();
        const note = pack.separate === 'store' ? 'For another store, so it’s paid separately' : pack.separate ? 'A published package, so it’s paid separately' : 'Idea';
        row.innerHTML = `${canConfirm ? `<div class="checkout-idea-checkbox-wrapper"><input type="checkbox" class="checkout-idea-checkbox" aria-label="${escapeHtml(`Add ${pack.name} to this total`)}"></div>` : ''}
            <div class="summary-item-details"><span class="summary-item-name">${escapeHtml(pack.name || 'Unavailable plan')}</span><small class="checkout-summary-note">${note}</small></div>
            <span class="summary-item-price checkout-idea-price"><span class="idea-price-amount">${price(pack.dueCents)}</span></span>`;
        const checkbox = row.querySelector('input');
        checkbox?.addEventListener('change', async () => {
            checkbox.disabled = true;
            if (await setLinkedPlanStatus(pack.id, 'confirmed')) return onChange();
            checkbox.checked = checkbox.disabled = false;
        });
        section.lastElementChild.append(row);
    }
    return section;
}

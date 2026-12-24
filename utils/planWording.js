// What this shop calls a plan. Shops set it as "Plan button text" in their settings
// (e.g. "Trip" or "Cart"); the plan panel uses that word everywhere it would say "Plan".
import { state } from '../state.js';

const DEFAULT_WORD = 'Plan';

function planWord() {
    const shop = state.stores.all.find(store => store.id === state.ui.activeShopId);
    try {
        const word = JSON.parse(shop?.fields?.CartLabels || '{}')?.planTitle;
        return (typeof word === 'string' && word.trim()) || DEFAULT_WORD;
    } catch {
        return DEFAULT_WORD;
    }
}

function plural(word) {
    if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
    return /(s|x|z|ch|sh)$/i.test(word) ? `${word}es` : `${word}s`;
}

// Mid-sentence form. Initials such as "RFQ" keep their capitals.
const lower = word => word.split(' ').map(part => (/^[A-Z0-9]{2,}$/.test(part) ? part : part.toLowerCase())).join(' ');

/** Fills {Plan}, {Plans}, {plan} and {plans} in with the shop's word. */
export function planText(template) {
    const word = planWord();
    const forms = { Plan: word, Plans: plural(word), plan: lower(word), plans: plural(lower(word)) };
    return template.replace(/\{(Plans?|plans?)\}/g, (_, key) => forms[key]);
}

/** planText for markup: the shop's word is escaped, the template is not. */
export function planHtml(template) {
    const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return template.replace(/\{(?:Plans?|plans?)\}/g, token => planText(token).replace(/[&<>"']/g, char => escapes[char]));
}

/** Updates every element whose wording is declared with a data-plan-* template. */
export function applyPlanWording(root = document) {
    root.querySelectorAll('[data-plan-text]').forEach(el => { el.textContent = planText(el.dataset.planText); });
    for (const attribute of ['title', 'placeholder', 'aria-label']) {
        root.querySelectorAll(`[data-plan-${attribute}]`).forEach(el => {
            el.setAttribute(attribute, planText(el.getAttribute(`data-plan-${attribute}`)));
        });
    }
}

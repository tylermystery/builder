// The open plan's group garden on this device (components/garden/). The rules are in gardenRules.mjs and the
// garden itself is at /api/plan-garden. Loaded with the first garden, not with the page.
import { state } from '../state.js';
import { gardenOn } from './celebrationSettings.js';

const gardens = new Map(); // what the server last said, by plan: { garden, mayTend, user }
const loading = new Map();
const TIMEOUT_MS = 15000;
const AGAIN_MS = [1500, 6000];

const openPlan = () => state.session?.id;
const isPlan = id => /^rec/.test(id || '');
const jwt = () => { try { return localStorage.getItem('jwt') || ''; } catch { return ''; } };
const newId = () => crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
const changed = planId => window.dispatchEvent(new CustomEvent('plan-garden-changed', { detail: { planId } }));

/** The garden of a plan as last read, or null. */
export const gardenOf = (planId = openPlan()) => gardens.get(planId) || null;
export const hasGarden = (planId = openPlan()) => isPlan(planId) && gardenOn();

async function ask(query, body) {
    const token = jwt();
    const response = await fetch(`/api/plan-garden${query}`, {
        ...(body && { method: 'POST', body: JSON.stringify(body) }), signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) }
    });
    const data = await response.json().catch(() => null);
    if (!data?.garden) throw Object.assign(new Error(data?.error || 'The garden can’t be reached. Please try again shortly.'), { refused: response.status < 500 });
    return data;
}

function learn(planId, { garden, mayTend }) {
    const before = gardens.get(planId)?.garden;
    gardens.set(planId, { garden, mayTend });
    changed(planId);
    // Reached since this device last looked, by anyone.
    const reached = before ? Object.keys(garden.goals).filter(id => !before.goals[id]) : [];
    if (reached.length) window.dispatchEvent(new CustomEvent('plan-garden-goal', { detail: { planId, goals: reached } }));
}

/** Read it again. Two at once share one request. */
export function loadGarden(planId = openPlan()) {
    if (!isPlan(planId)) return Promise.resolve(null);
    if (!loading.has(planId)) {
        loading.set(planId, ask(`?${new URLSearchParams({ sessionId: planId })}`).then(data => { learn(planId, data); return gardens.get(planId); })
            .finally(() => loading.delete(planId)));
    }
    return loading.get(planId);
}

/** Sent under one id, so sending it again can't count twice. */
async function send(planId, what, tries) {
    const body = { sessionId: planId, id: newId(), ...what };
    for (let attempt = 0; ; attempt += 1) {
        try {
            const data = await ask('', body);
            learn(planId, data);
            if (!data.error) window.dispatchEvent(new CustomEvent('plan-garden-saved', { detail: { planId } }));
            return data.error || '';
        } catch (error) {
            if (error.refused || attempt >= tries.length) throw error;
            await wait(tries[attempt]);
        }
    }
}

/** Use a turn: { act: 'plant'|'water'|'feed'|'weed', plot, seed }. Returns why it couldn't be done, or ''. */
export const tendGarden = (what, planId = openPlan()) => send(planId, what, AGAIN_MS.slice(0, 1));
/** A game was won: another turn for everyone. */
export const winBonus = planId => send(planId, { act: 'bonus' }, AGAIN_MS);

/** Everything on the plan is done. */
export const finishGarden = planId => send(planId, { act: 'complete' }, AGAIN_MS);

const again = planId => { if (gardens.has(planId)) loadGarden(planId).catch(error => console.warn('[Garden] Not read:', error?.message)); };
window.addEventListener('remote-plan-garden', () => again(openPlan()));
window.addEventListener('plan-garden-saved', ({ detail }) => { if (detail.tasks) again(detail.planId); });
// Names, and whether you can tend it, depend on who is signed in.
for (const name of ['userLoggedIn', 'userLoggedOut']) document.addEventListener(name, () => again(openPlan()));

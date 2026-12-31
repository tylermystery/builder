// Games, challenges and questions finished on the open plan (components/taskGame.js): each counts as
// something done in its status, for everyone. The shared count is kept by /api/plan-games, because
// guests play too and can't save the plan. What is finished here counts at once and is sent shortly
// after, a few at a time; if that fails it is sent again, under the same id so it counts once.
import { state } from '../state.js';

const SEND_AFTER_MS = 3000;
const RETRIES_MS = [2000, 8000, 30000];
const LOAD_AGAIN_MS = 60000; // after it couldn't be read

const counts = new Map(); // what the server last said, by plan
const loads = new Map(); // when each plan's count was asked for
let unsent = []; // { planId, id, count, open, sending, tries }: `open` ones still grow
let timer = 0;

const isPlan = id => typeof id === 'string' && id.startsWith('rec');
const openPlan = () => state.session?.id;
const changed = () => window.dispatchEvent(new CustomEvent('plan-games-changed'));
const learn = (planId, { done } = {}) => { counts.set(planId, Math.max(counts.get(planId) || 0, Number(done) || 0)); }; // it never goes down

/** How many are done on a plan, including what is still on its way. */
export const planGameCount = (planId = openPlan()) => (counts.get(planId) || 0) + unsent.reduce((sum, batch) => sum + (batch.planId === planId ? batch.count : 0), 0);

/** Read the open plan's count, once unless `again`. */
export async function loadPlanGames({ again = false } = {}) {
    const planId = openPlan();
    if (!isPlan(planId) || (!again && Date.now() < (loads.get(planId) || 0))) return;
    loads.set(planId, Infinity);
    try {
        const response = await fetch(`/api/plan-games?${new URLSearchParams({ sessionId: planId })}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const before = planGameCount(planId);
        learn(planId, await response.json());
        if (planId === openPlan() && planGameCount(planId) !== before) changed();
    } catch (error) {
        loads.set(planId, Date.now() + LOAD_AGAIN_MS);
        console.warn('[Plan games] Not read:', error?.message);
    }
}

/** Something was finished in time. Returns whether it counts: only with a plan open. */
export function countGame(planId) {
    if (!isPlan(planId)) return false;
    let batch = unsent.find(other => other.open && other.planId === planId);
    if (!batch) unsent.push(batch = { planId, id: crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`, count: 0, open: true, sending: false, tries: 0 });
    batch.count++;
    clearTimeout(timer);
    timer = setTimeout(sendGames, SEND_AFTER_MS);
    changed();
    return true;
}

async function send(batch) {
    batch.open = false;
    batch.sending = true;
    try {
        const response = await fetch('/api/plan-games', {
            method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, // finishes even when the page is closed
            body: JSON.stringify({ sessionId: batch.planId, id: batch.id, count: batch.count })
        });
        if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { refused: [400, 404].includes(response.status) });
        const data = await response.json();
        unsent = unsent.filter(other => other !== batch);
        learn(batch.planId, data);
        changed();
        window.dispatchEvent(new CustomEvent('plan-games-saved', { detail: { planId: batch.planId } }));
    } catch (error) {
        console.warn('[Plan games] Not counted yet:', error?.message);
        batch.sending = false;
        if (error.refused) { unsent = unsent.filter(other => other !== batch); changed(); return; }
        const wait = RETRIES_MS[batch.tries++];
        if (wait) setTimeout(() => { if (unsent.includes(batch) && !batch.sending) void send(batch); }, wait);
    }
}

/** Send everything that is waiting now. */
export function sendGames() {
    clearTimeout(timer);
    for (const batch of [...unsent]) if (!batch.sending) void send(batch);
}

if (typeof window !== 'undefined' && window.addEventListener) {
    for (const name of ['pagehide', 'online']) window.addEventListener(name, sendGames);
    // Someone else finished one.
    window.addEventListener('remote-plan-games', () => void loadPlanGames({ again: true }));
}

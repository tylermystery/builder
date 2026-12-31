// Ticket sales for the open event: what the server says about them, and the orders this browser made.
import { state } from '../state.js';
import { isTicketedPlan, needsTicket } from './guestPage.js';
import { cannotEditPlan } from './planAccess.js';

const STORED = 'ticketOrders'; // { planId: [{ id, key }] }; the key is what lets a buyer without an account see their order
let info = null;
let infoFor = '';
let asked = '';
let turn = 0;

const readStored = () => { try { return JSON.parse(localStorage.getItem(STORED)) || {}; } catch { return {}; } };
export const myOrders = (planId = state.session.id) => readStored()[planId] || [];
export function rememberOrder({ id, key }, planId = state.session.id) {
    const orders = readStored();
    orders[planId] = [...(orders[planId] || []).filter(order => order.id !== id), { id, key }].slice(-20);
    try { localStorage.setItem(STORED, JSON.stringify(orders)); } catch { /* the emailed confirmation is still theirs */ }
}

const who = () => `${state.session.id}|${state.session.user?.isAuthenticated ? state.session.user.id : ''}`;
export const ticketInfo = () => (infoFor === who() ? info : null);

async function request(payload = null, planId = state.session.id) {
    const token = localStorage.getItem('jwt');
    let response;
    try {
        response = await fetch(payload ? '/api/event-tickets' : `/api/event-tickets?planId=${encodeURIComponent(planId)}`, {
            method: payload ? 'POST' : 'GET',
            headers: {
                ...(token && { Authorization: `Bearer ${token}` }), ...(payload && { 'Content-Type': 'application/json' }),
                'X-Ticket-Orders': myOrders(planId).map(({ id, key }) => `${id}:${key}`).join(','),
            },
            ...(payload && { body: JSON.stringify({ planId, ...payload }), keepalive: payload.action === 'release' }),
        });
    } catch {
        throw new Error('Could not connect. Check your connection and try again.');
    }
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw Object.assign(new Error(data?.error || 'Tickets are temporarily unavailable. Try again shortly.'), { changed: data?.changed === true });
    return data;
}

const isHost = () => state.session.user?.isAuthenticated && !cannotEditPlan();
const announce = () => window.dispatchEvent(new CustomEvent('event-tickets-changed'));
/** Who has a ticket changed on this device, and with it who is going (rsvpSection.js). */
export const announceHolders = () => window.dispatchEvent(new CustomEvent('ticket-holders-changed'));
/** This visitor's tickets, paid for or held for them. */
export const ticketsInHand = () => (ticketInfo()?.mine || []).filter(order => !order.test && ['paid', 'processing', 'pending'].includes(order.status));

/** Read the sales again. Resolves to them, or null when they couldn't be read. */
export async function loadTickets() {
    const [run, person] = [++turn, who()];
    asked = person;
    const latest = await request().catch(error => { console.warn('[tickets]', error.message); return null; });
    if (run !== turn || person !== who()) return latest;
    if (latest || infoFor !== person) [info, infoFor] = [latest, person];
    announce();
    return latest;
}

/** Read them once for whoever is looking, when this event has any. */
export function wantTickets() {
    if (!state.session.id || !(needsTicket() || (isHost() && isTicketedPlan())) || asked === who()) return;
    void loadTickets();
}
/** The price, limit or date was saved, so what the server knows changed. */
export const ticketsMayHaveChanged = () => { if (asked === who() && isTicketedPlan()) void loadTickets(); };

export const buyTickets = (planId, payload) => request(payload, planId);

/** Mark an order as paid, cancelled or refunded. */
export async function changeTicketOrder(orderId, action) {
    const person = who();
    const latest = await request({ action, orderId });
    if (person === who()) { turn += 1; [info, infoFor] = [latest, person]; announce(); announceHolders(); }
}

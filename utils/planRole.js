// The visitor's role on the open plan, and which of its chats and tasks guests can see.
// Kept in state.planAccess: { planId, userId, role, canManage, guests: [userId], members: [userId], shared: Set }.
// Who may do what with it is in utils/planAccess.js; the server checks every change again.
import { state } from '../state.js';
import { getPlanMessages } from './openConversations.js';
import { isPlanGuest, knownPlanAccess, planHasSignedInMembers } from './planAccess.js';

const WAIT_MS = 4000;
const hintKey = (planId, userId) => `planRole:${planId}:${userId}`;
let loading = null;
let visitorView = null;    // { planId, guests, members }: who is who, for someone signed out
const lookedUp = new Set(); // people a role was asked again for, once each
const chatLookUps = new Map(); // guests' chats sharing was asked again for, and how often
let chatTimer = null;

const token = () => { try { return localStorage.getItem('jwt'); } catch { return null; } };
const currentUserId = () => (state.session.user?.isAuthenticated ? state.session.user.id : null);

function readHint(planId, userId) {
    try { return localStorage.getItem(hintKey(planId, userId)); } catch { return null; }
}

function remember(planId, userId, role) {
    try {
        // Only guests are noted, so storage doesn't fill up with plans people work on.
        if (role === 'guest') localStorage.setItem(hintKey(planId, userId), role);
        else localStorage.removeItem(hintKey(planId, userId));
    } catch { /* asked again next time */ }
}

/** Put a role into effect. */
function apply(planId, userId, data) {
    if (state.session.id !== planId || currentUserId() !== userId) return;
    const before = knownPlanAccess();
    state.planAccess = { planId, userId, role: data.role, canManage: !!data.canManage, guests: data.guests || [], members: data.members || null, shared: new Set(data.shared || []) };
    if (data.role === 'guest') {
        state.session.isOwned = false;
        state.permissions = { currentRole: 'viewer', isLoading: false, permissionRecord: null };
    } else if (data.role === 'owner' || data.role === 'editor') {
        state.session.isOwned = true; // also for someone who opened the plan before signing in
        if (before?.role === 'guest') state.permissions = { currentRole: data.role, isLoading: false, permissionRecord: null };
    }
    showPlanRole();
    window.dispatchEvent(new CustomEvent('plan-access-changed', { detail: { planId, role: data.role, before: before?.role || null } }));
}

export function showPlanRole() {
    document.body?.classList.toggle('plan-guest', isPlanGuest());
}

async function ask(planId, body = {}) {
    const response = await fetch('/api/plan-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token() ? { Authorization: `Bearer ${token()}` } : {}) },
        body: JSON.stringify({ sessionId: planId, ...body })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Plan access is temporarily unavailable.');
    return data;
}

/** What the signed-in person may do on another plan than the open one, and what its guests can see there. */
export const readPlanAccess = planId => ask(planId);

// Signed-out visitors are guests as soon as anyone with an account is on the plan, so only
// who the others are is asked for.
async function loadVisitorView(planId) {
    if (!planId || !planHasSignedInMembers()) return;
    try {
        const { guests = [], members = null } = await ask(planId);
        if (state.session.id !== planId || currentUserId()) return;
        visitorView = { planId, guests, members };
        window.dispatchEvent(new CustomEvent('plan-people-changed'));
    } catch { /* everyone is listed together */ }
}

/** Find out the signed-in person's role. */
export function loadPlanRole(planId = state.session.id, { fresh = false } = {}) {
    const userId = currentUserId();
    if (!planId || !userId || !token()) {
        showPlanRole();
        if (fresh || visitorView?.planId !== planId) void loadVisitorView(planId);
        return Promise.resolve(null);
    }
    if (loading?.planId === planId && loading.userId === userId && !fresh) return loading.promise;
    const entry = { planId, userId };
    entry.promise = ask(planId).then(data => {
        if (loading !== entry) return loading ? loading.promise : data.role; // asked again since
        remember(planId, userId, data.role);
        apply(planId, userId, data);
        return data.role;
    }).catch(error => {
        console.warn('[planRole] Could not read the role on this plan:', error.message);
        return knownPlanAccess()?.role || null;
    }).finally(() => { if (loading === entry) loading = null; });
    loading = entry;
    return entry.promise;
}

/**
 * As the plan opens: wait for the role when it could be a guest's (they just joined, or
 * were one last time), so nothing shows as editable first. Never holds the plan up for long.
 */
export async function openPlanRole(planId, { joined = false } = {}) {
    const userId = currentUserId();
    if (state.planAccess?.planId !== planId) state.planAccess = null;
    const wasGuest = !!userId && readHint(planId, userId) === 'guest';
    if (wasGuest) apply(planId, userId, { role: 'guest' });
    const request = loadPlanRole(planId);
    if (joined) await Promise.race([request, new Promise(resolve => setTimeout(resolve, WAIT_MS))]);
}

/** Whether guests can see a chat (by its first message) or task. Always true for guests. */
export function isSharedWithGuests(id) {
    const access = knownPlanAccess();
    return !access?.shared || access.role === 'guest' || access.shared.has(id);
}

/** Show chats and tasks to the plan's guests, or make them private to collaborators again. */
export async function setSharedWithGuests(ids, shared) {
    const planId = state.session.id;
    const userId = currentUserId();
    apply(planId, userId, await ask(planId, { action: 'share', ids: [...new Set(ids)], shared }));
    window.dispatchEvent(new CustomEvent('plan-roles-changed', { detail: { planId } }));
}

/** Make someone on the plan a guest, or a collaborator. */
export async function setPlanGuest(personId, guest) {
    const planId = state.session.id;
    const userId = currentUserId();
    apply(planId, userId, await ask(planId, { action: 'set-role', userId: personId, guest }));
    window.dispatchEvent(new CustomEvent('plan-roles-changed', { detail: { planId } }));
}

const peopleOnPlan = () => knownPlanAccess() || (!currentUserId() && visitorView?.planId === state.session.id ? visitorView : null);

/** Whether someone listed on the plan is a guest rather than a host (owner or editor). */
export function isGuestMember(id) {
    if (!planHasSignedInMembers()) return false; // nobody's plan yet: everyone works on it
    if (id === state.session.user?.id) return isPlanGuest();
    return !String(id).startsWith('rec') || !!peopleOnPlan()?.guests?.includes(id);
}

/** How many hosts and guests are listed on the plan. */
export function countPlanPeople() {
    const ids = [...(state.session.userProfiles?.keys() || [])];
    const guests = ids.filter(isGuestMember).length;
    const unlisted = isPlanGuest() && !ids.includes(state.session.user?.id) ? 1 : 0; // a visitor who hasn't written anything
    return { hosts: ids.length - guests, guests: guests + unlisted };
}

/** Someone joined since the roles were read: read them again, so a new guest isn't listed as a host. */
export function lookUpNewPeople(ids) {
    const planId = state.session.id;
    const members = peopleOnPlan()?.members;
    if (!members) return;
    const unknown = ids.filter(id => String(id).startsWith('rec') && !members.includes(id) && !lookedUp.has(`${planId}:${id}`));
    if (!unknown.length) return;
    unknown.forEach(id => lookedUp.add(`${planId}:${id}`));
    void loadPlanRole(planId, { fresh: true });
}

// What a guest writes is shared by the server as it is saved. Read what is shared again when
// such a chat turns up here, so it isn't listed as private. One a collaborator has since made
// private looks the same, so each chat is only asked about a couple of times.
function lookUpGuestChats() {
    const access = knownPlanAccess();
    if (!access || !['owner', 'editor'].includes(access.role)) return;
    const unmarked = getPlanMessages().filter(({ id, fields = {} }) => String(id).startsWith('rec') && fields.SenderID && fields.SenderID !== 'system' &&
        !fields.ParentMessageID && !fields.IsDeleted && !access.shared.has(id) && isGuestMember(fields.SenderID) && (chatLookUps.get(id) || 0) < 2);
    if (!unmarked.length) return;
    clearTimeout(chatTimer);
    chatTimer = setTimeout(() => {
        const current = knownPlanAccess();
        const waiting = unmarked.filter(({ id }) => !current?.shared.has(id));
        if (current?.planId !== access.planId || !waiting.length) return;
        waiting.forEach(({ id }) => chatLookUps.set(id, (chatLookUps.get(id) || 0) + 1));
        void loadPlanRole(access.planId, { fresh: true });
    }, 300);
}

/** Keep the role current as people sign in and out. Call once at startup. */
export function initPlanRole() {
    document.addEventListener('sessionReady', () => {
        showPlanRole();
        if (!knownPlanAccess()) void loadPlanRole();
    });
    document.addEventListener('userLoggedIn', () => { void loadPlanRole(); });
    document.addEventListener('userLoggedOut', () => {
        state.planAccess = null;
        showPlanRole();
        window.dispatchEvent(new CustomEvent('plan-access-changed', { detail: { planId: state.session.id, role: null, before: null } }));
    });
    window.addEventListener('plan-remote-applied', showPlanRole);
    for (const event of ['open-conversations-updated', 'plan-access-changed']) window.addEventListener(event, lookUpGuestChats);
    window.addEventListener('remote-plan-roles', () => { void loadPlanRole(state.session.id, { fresh: true }); });
}

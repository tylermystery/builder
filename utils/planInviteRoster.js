import { state } from '../state.js';

let cached = { sessionId: null, userId: null, token: null, entries: [] };
let latestRequest = 0;

function context() {
    const { id, user } = state.session;
    const token = user?.isAuthenticated && id ? localStorage.getItem('jwt') : null;
    return { sessionId: id, userId: user?.id, token };
}

function sameContext(left, right) {
    return left.sessionId === right.sessionId && left.userId === right.userId && left.token === right.token;
}

export function getPlanInviteRoster() {
    const current = context();
    return current.token && sameContext(current, cached) ? cached.entries : [];
}

function announceChange() {
    document.dispatchEvent(new Event('planInviteRosterChanged'));
}

export async function refreshPlanInviteRoster() {
    const current = context();
    const requestId = ++latestRequest;
    if (!sameContext(current, cached)) {
        cached = { ...current, entries: [] };
        announceChange();
    }
    if (!current.token) return;

    try {
        const response = await fetch('/api/plan-email-invites', {
            method: 'POST',
            headers: { Authorization: `Bearer ${current.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId: current.sessionId })
        });
        if (!response.ok && response.status !== 401 && response.status !== 403) return;
        const entries = response.ok ? (await response.json()).invitees : [];
        if (requestId !== latestRequest || !sameContext(current, context())) return;
        cached = { ...current, entries: Array.isArray(entries) ? entries : [] };
        announceChange();
    } catch {
        return;
    }
}

export function initializePlanInviteRoster() {
    for (const event of ['sessionReady', 'userLoggedIn', 'userLoggedOut']) {
        document.addEventListener(event, refreshPlanInviteRoster);
    }
}

export async function deletePlanInvite(inviteId, sessionId) {
    const { token } = context();
    const sid = sessionId || state.session.id;
    if (!token || !sid || !inviteId) return false;
    try {
        const response = await fetch('/api/plan-email-invites', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ sessionId: sid, inviteId, action: 'delete' })
        });
        if (response.ok) {
            await refreshPlanInviteRoster();
            return true;
        }
        return false;
    } catch {
        return false;
    }
}

export function sendPlanInvite(details) {
    const { token } = context();
    return fetch('/api/send-invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(details)
    }).then(response => {
        // Inviting someone means the plan is in use: remember that on the plan so it
        // shows in the plans list even before anything else is added.
        if (response.ok && state.session.id && !state.session.invitesSent) {
            state.session.invitesSent = true;
            if (typeof window.triggerSave === 'function') window.triggerSave();
        }
        return response;
    });
}

const EMAIL = /[^\s@<>,;:"'()]+@[^\s@<>,;:"'()]+\.[^\s@<>,;:"'()]+/g;
/**
 * Read the addresses someone typed or pasted: "ana@x.com, Bo <bo@x.com>" or one on each line.
 * `wrong` has what looks like an address but isn't one.
 */
export function readAddresses(text) {
    const emails = [...new Map((String(text).match(EMAIL) || []).map(email => email.replace(/\.+$/, '')).map(email => [email.toLowerCase(), email])).values()];
    const rest = String(text).replace(EMAIL, ' ');
    const lines = rest.split(/[\n,;]+/).map(part => part.replace(/[<>"']/g, ' ').trim());
    // Beside an address, other words are a name. Without any address, they are a mistake.
    const wrong = lines.flatMap(part => part.split(/\s+/)).filter(word => word.includes('@') || (!emails.length && word));
    return { emails, wrong };
}

export function createPendingInviteChip(invitee) {
    const chip = document.createElement('span');
    chip.className = 'plan-invite-chip';
    chip.dataset.planInviteId = invitee.id;
    const avatar = document.createElement('span');
    avatar.className = 'collaborator-avatar pending-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = (invitee.email || '✉').charAt(0).toUpperCase();
    const address = document.createElement('span');
    address.className = 'collaborator-name-text';
    address.textContent = invitee.email;
    address.title = invitee.email;
    const badge = document.createElement('span');
    badge.className = 'plan-invite-badge';
    badge.textContent = invitee.status === 'expired' ? 'Invite expired' : 'Invited';
    chip.append(avatar, address, badge);
    return chip;
}

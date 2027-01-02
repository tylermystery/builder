// FILE: components/planSync.js
//
// Keeps every open device on the latest version of the plan, and records Plan History.
//
//   • A tab coming back to the foreground, a collaborator's save (live signal over the
//     plan's realtime channel) and a slow background check (every 90s while visible)
//     each pull in the latest stored plan when it changed elsewhere.
//   • Saves themselves merge onto the latest version (see api.js / utils/planMerge.js).
//   • After a save by a signed-in person, its change list is written to Plan History.
//   • Guests can't change the plan's items, details or tasks (see utils/planAccess.js).
import { state } from '../state.js';
import * as api from '../api.js';
import { showToast } from '../ui.js';
import { syncPlanStateImmediate } from '../utils/planStateSync.js';
import { blockIfCannotEditPlan, isPlanGuest, isPlanReadOnly } from '../utils/planAccess.js';
import { planText } from '../utils/planWording.js';
import { loadPlanRole } from '../utils/planRole.js';
import { getSessionChatChannel } from '../chat.js';
import { getChannel as getPresentationChannel } from './presentation/presentationChat.js';

const CHECK_INTERVAL_MS = 90 * 1000;
const FOCUS_THROTTLE_MS = 5 * 1000;
let initialized = false;
let lastFocusCheck = 0;
let lastUpdateToast = 0;

function check(reason) {
    return api.refreshSessionFromRemote({ reason }).catch(() => false);
}

function broadcast(event, data) {
    for (const channel of [getPresentationChannel?.(), getSessionChatChannel?.()]) {
        try {
            if (channel?.subscribed) channel.trigger(event, data);
        } catch { /* realtime is best-effort */ }
    }
}

export function updateReadOnlyUI() {
    const readOnly = isPlanReadOnly();
    document.body.classList.toggle('plan-view-readonly', readOnly);
    const banner = document.getElementById('plan-readonly-banner');
    if (banner) banner.hidden = !readOnly;
}

export function initializePlanSync() {
    if (initialized) return;
    initialized = true;

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        lastFocusCheck = Date.now();
        check('focus');
    });
    window.addEventListener('focus', () => {
        if (Date.now() - lastFocusCheck < FOCUS_THROTTLE_MS) return;
        lastFocusCheck = Date.now();
        check('focus');
    });
    setInterval(() => {
        if (document.visibilityState === 'visible' && state.session?.id) check('interval');
    }, CHECK_INTERVAL_MS);

    window.addEventListener('remote-plan-updated', (event) => {
        const data = event.detail || {};
        if (data.sessionId && data.sessionId !== state.session?.id) return;
        // Small delay so the stored record is readable everywhere before we fetch it.
        setTimeout(() => check('collaborator'), 400);
        if (data.hasChanges) window.dispatchEvent(new CustomEvent('plan-history-changed', { detail: data }));
    });

    window.addEventListener('plan-saved', (event) => {
        const detail = event.detail || {};
        if (detail.sessionId === state.session.id) {
            broadcast('client-plan-updated', {
                sessionId: detail.sessionId,
                by: state.session.user?.id || null,
                byName: state.session.user?.name || null,
                hasChanges: (detail.changes || []).length > 0
            });
        }
    });

    window.addEventListener('plan-remote-applied', (event) => {
        const reason = event.detail?.reason;
        syncPlanStateImmediate('planSync', 'sessionLoaded');
        updateReadOnlyUI();
        if (!['readonly', 'item-moved', 'role', 'event-page'].includes(reason) && Date.now() - lastUpdateToast > 8000) {
            lastUpdateToast = Date.now();
            showToast(reason === 'merge'
                ? 'Your changes were saved alongside recent changes from collaborators.'
                : 'Plan updated with the latest changes.', 3500, 'info');
        }
        window.dispatchEvent(new CustomEvent('plan-history-changed', { detail: event.detail }));
    });

    // A guest changed something on screen: put the plan back as stored.
    window.addEventListener('plan-readonly-revert', () => {
        api.refreshSessionFromRemote({ force: true, reason: 'readonly' }).catch(() => {});
    });
    window.addEventListener('plan-readonly-blocked', (event) => {
        const { guest, requireAuth, reaction } = event.detail || {};
        const signedIn = state.session.user?.isAuthenticated;
        showToast(planText(reaction ? 'Sign in to keep your reactions to items on this {plan}.' : guest && !requireAuth
            ? `You’re a guest on this {plan}, so you can’t change it. You can still comment, react and RSVP.${signedIn ? ' Start a new {plan} to add your own items.' : ''}`
            : 'Sign in to collaborate on this {plan}. You can still view everything.'), 5000, 'info', { atBottom: true });
    });

    window.addEventListener('plan-save-failed', async (event) => {
        const { message, refused, edited } = event.detail || {};
        if (!refused) {
            showToast(planText(`Could not save your {plan}: ${message}.`), 6000, 'error', { atBottom: true });
            return;
        }
        // The server knows this person's role better than this page does. A save the app made
        // by itself was only bookkeeping, so there is nothing to tell them.
        await loadPlanRole(state.session.id, { fresh: true });
        if (!edited) return;
        if (!blockIfCannotEditPlan('save changes')) {
            showToast(planText('That change wasn’t saved. You don’t have permission to change this {plan}.'), 5000, 'info', { atBottom: true });
        }
        window.dispatchEvent(new CustomEvent('plan-readonly-revert'));
    });

    // Someone's role or RSVP changed on this device: everyone else with the plan open reads it again.
    window.addEventListener('plan-roles-changed', () => broadcast('client-plan-roles', { sessionId: state.session.id }));
    window.addEventListener('plan-rsvp-changed', () => broadcast('client-plan-rsvp', { sessionId: state.session.id }));
    window.addEventListener('ticket-holders-changed', () => broadcast('client-plan-rsvp', { sessionId: state.session.id }));
    window.addEventListener('event-rsvp-changed', () => broadcast('client-plan-rsvp', { sessionId: state.session.id }));
    window.addEventListener('plan-games-saved', ({ detail }) => { if (detail.planId === state.session.id) broadcast('client-plan-games', { sessionId: state.session.id }); });
    window.addEventListener('plan-garden-saved', ({ detail }) => { if (detail.planId === state.session.id) broadcast('client-plan-garden', { sessionId: state.session.id }); });
    window.addEventListener('plan-access-changed', updateReadOnlyUI);
    // What a guest is given leaves things out: get the whole plan once they turn out to work on it.
    window.addEventListener('plan-access-changed', () => { if (state.session.guestCopy && !isPlanGuest()) check('role'); });

    document.getElementById('plan-readonly-signin')?.addEventListener('click', () => {
        import('../auth.js').then(m => m.showUserModal()).catch(() => {});
    });

    document.addEventListener('sessionReady', updateReadOnlyUI);
    document.addEventListener('userLoggedIn', updateReadOnlyUI);
    document.addEventListener('userLoggedOut', updateReadOnlyUI);
    document.addEventListener('planStateChanged', updateReadOnlyUI);
    updateReadOnlyUI();
}

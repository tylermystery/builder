// A plan's realtime connection. Everyone with the plan's link is on its presence channel, so
// collaborators send chats, comments and tasks over a second channel that guests can't join
// (netlify/functions/pusher-auth.js). Guests get a signal to read the plan again instead, and
// the server gives them only what is shared with them. What guests write is visible to everyone
// on the plan, so theirs goes over the presence channel.
//
// openPlanChannel returns one channel that works like Pusher's own and picks between the two.
import { state } from '../state.js';
import { isPlanGuest } from './planAccess.js';

export const GUEST_REFRESH_EVENT = 'client-guest-refresh';
const REFRESH_GAP_MS = 2000;
const MAX_WAITING = 20;

// Carry what someone wrote, or a task.
const PRIVATE_EVENTS = new Set(['client-new-message', 'client-new-reply', 'client-message-edited', 'client-message-deleted',
    'client-reaction-update', 'client-component-comment', 'client-component-comment-reaction', 'client-collab-changes']);

/** Pusher's auth option. The sign-in is read each time, so signing in later is picked up. */
export function planChannelAuth(user) {
    return {
        params: { user_id: user.id, user_name: user.name, user_role: isPlanGuest() ? 'viewer' : 'editor' },
        headers: { get Authorization() { const jwt = localStorage.getItem('jwt'); return jwt ? `Bearer ${jwt}` : ''; } }
    };
}

let alone = null, followed = false;

/** Your own channel. Someone wrote to you privately: a signal to look, without saying who or what
 *  (utils/directMessages.js). Something in your plans is new, or you read it elsewhere (utils/chatNews.js). */
function followPerson(pusher) {
    try {
        const { user } = state.session;
        if (!user?.isAuthenticated || !user.id) return;
        const own = pusher.subscribe(`private-user-${user.id}`);
        own?.bind('inbox', () => window.dispatchEvent(new CustomEvent('private-messages-signal')));
        own?.bind('updates', data => window.dispatchEvent(new CustomEvent('chat-news-signal', { detail: data || {} })));
        followed = true;
        if (alone && alone !== pusher) { alone.disconnect(); alone = null; }
    } catch { /* it is looked at now and then as well */ }
}

/** The same while no plan is open, so there is no other connection. */
export async function followWithoutPlan() {
    if (followed || alone || !state.session.user?.isAuthenticated) return;
    await window.waitForPusher?.();
    if (followed || alone || typeof window.Pusher === 'undefined') return;
    alone = new window.Pusher('236f480714e5001590b5', { cluster: 'us3', authEndpoint: '/api/pusher-auth', auth: planChannelAuth(state.session.user) });
    followPerson(alone);
}

export function openPlanChannel(pusher, planId) {
    followPerson(pusher);
    const presence = pusher.subscribe(`presence-session-${planId}`);
    const teamName = `private-plan-team-${planId}`;
    const bound = [];
    let team = null;
    let refused = false;
    let waiting = [];
    let refreshTimer = null;
    let lastRefresh = 0;

    function tellGuests() {
        if (refreshTimer) return;
        refreshTimer = setTimeout(() => {
            refreshTimer = null;
            lastRefresh = Date.now();
            try { if (presence.subscribed) presence.trigger(GUEST_REFRESH_EVENT, { sessionId: planId }); } catch { /* best effort */ }
        }, Math.max(0, lastRefresh + REFRESH_GAP_MS - Date.now()));
    }

    function followRole() {
        if (['disconnected', 'failed'].includes(pusher.connection?.state)) { close(); return; }
        if (isPlanGuest()) {
            if (team) pusher.unsubscribe(teamName);
            team = null;
            refused = false;
            waiting = [];
            return;
        }
        if (team && !refused) return;
        if (team) pusher.unsubscribe(teamName);
        refused = false;
        team = pusher.subscribe(teamName);
        for (const [event, handler] of bound) if (PRIVATE_EVENTS.has(event)) team.bind(event, handler);
        const current = team;
        team.bind('pusher:subscription_succeeded', () => {
            if (current !== team) return;
            for (const [event, data] of waiting.splice(0)) team.trigger(event, data);
        });
        team.bind('pusher:subscription_error', () => { if (current === team) { refused = true; waiting = []; } });
    }

    function close() {
        clearTimeout(refreshTimer);
        for (const name of ['plan-access-changed', 'plan-remote-applied']) window.removeEventListener(name, followRole);
    }

    const channel = {
        name: presence.name,
        get subscribed() { return presence.subscribed; },
        get members() { return presence.members; },
        bind(event, handler) {
            bound.push([event, handler]);
            presence.bind(event, handler);
            if (PRIVATE_EVENTS.has(event)) team?.bind(event, handler);
            return channel;
        },
        unbind_all() {
            bound.length = 0;
            presence.unbind_all();
            team?.unbind_all();
            if (team) pusher.unsubscribe(teamName);
            team = null;
            close();
            return channel;
        },
        trigger(event, data) {
            if (!PRIVATE_EVENTS.has(event) || isPlanGuest()) return presence.trigger(event, data);
            tellGuests();
            if (team?.subscribed) return team.trigger(event, data);
            // Still connecting: sent once it is. Never sent where guests would receive it.
            if (!refused && waiting.length < MAX_WAITING) waiting.push([event, data]);
            return true;
        }
    };
    // Someone may have been made a guest or a collaborator, or signed in to a plan nobody had.
    for (const name of ['plan-access-changed', 'plan-remote-applied']) window.addEventListener(name, followRole);
    followRole();
    return channel;
}

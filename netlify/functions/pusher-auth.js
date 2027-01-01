// In netlify/functions/pusher-auth.js
// Signs realtime channel subscriptions. Channels that carry a plan's private chats and
// tasks are for its collaborators only; guests use the plan's presence channel. A person's own
// channel (they have a new private message) is for that person only.
import Pusher from 'pusher';
import invites from './utils/plan-email-invites.mjs';
import { readPlan, readPlanRole } from './utils/plan-guests.mjs';

const USER_CHANNEL = /^private-user-(.*)$/;
const TEAM_CHANNEL = /^private-(?:plan-team|project)-(rec[A-Za-z0-9]{10,20})$/;

let pusher;
const authorizeChannel = (...args) => {
    pusher ||= new Pusher({
        appId: process.env.PUSHER_APP_ID,
        key: process.env.PUSHER_KEY,
        secret: process.env.PUSHER_SECRET,
        cluster: process.env.PUSHER_CLUSTER,
        useTLS: true,
    });
    return pusher.authorizeChannel(...args);
};

export function createPusherAuthHandler({ authorize = authorizeChannel, load = readPlan, readRole = readPlanRole } = {}) {
    return async request => {
        if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
        const params = new URLSearchParams(await request.text());
        const channel = params.get('channel_name') || '';
        try {
            const owner = channel.match(USER_CHANNEL)?.[1];
            if (owner !== undefined && invites.getActor(request)?.id !== owner) return Response.json({ msg: 'Not your channel' }, { status: 403 });
            const planId = channel.match(TEAM_CHANNEL)?.[1];
            if (planId) {
                const plan = await load(planId);
                if (!plan || await readRole(invites.getActor(request), plan) === 'guest') return Response.json({ msg: 'Collaborators only' }, { status: 403 });
            } else if (/^private-(?:plan-team|project)-/.test(channel)) return Response.json({ msg: 'Unknown plan' }, { status: 403 });
            // The user data is passed directly from the client's auth config
            return Response.json(authorize(params.get('socket_id'), channel, {
                user_id: params.get('user_id'),
                user_info: { name: params.get('user_name'), role: params.get('user_role') || 'viewer' },
            }));
        } catch (error) {
            console.error('pusher-auth failed:', error?.message || error);
            return Response.json({ msg: 'Pusher authentication failed' }, { status: 500 });
        }
    };
}

export default createPusherAuthHandler();

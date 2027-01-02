// Tells people's open apps, on their own realtime channel (pusher-auth.js lets only them on it), that something
// is new or was read. Best effort: the app also asks /api/updates now and then.
//   { news: { plan, planName, chat, message, from, urgent, forYou, at } }   something for them was posted
//   { read: { plan, chats: [{ id, at }] } } or { read: { all | plan, at } }   they read it, perhaps on another device
import Pusher from 'pusher';

let pusher;
export async function signalPeople(userIds, data) {
    const { PUSHER_APP_ID: appId, PUSHER_KEY: key, PUSHER_SECRET: secret, PUSHER_CLUSTER: cluster } = process.env;
    if (!userIds.length || !appId || !key || !secret || !cluster) return;
    try {
        pusher ||= new Pusher({ appId, key, secret, cluster, useTLS: true, timeout: 3000 });
        for (let i = 0; i < userIds.length; i += 100) await pusher.trigger(userIds.slice(i, i + 100).map(id => `private-user-${id}`), 'updates', data);
    } catch (error) { console.error('user-signal:', error?.message || error); }
}

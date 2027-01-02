// Posts an answer that came from outside the app (email-replies.mjs, text-replies.mjs) in the chat it
// belongs to. It is saved by plan-write.mjs as that person, so the app's own rules decide what they may do.
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import Pusher from 'pusher';
import { handlePlanWrite } from '../plan-write.mjs';
import { linkedPlans } from './plan-replay.mjs';
import { markChatsRead, markVia } from './notification-settings.mjs';
import { replyRecords } from './reply-address.mjs';
import { signalPeople } from './user-signal.mjs';

export const MOST_TEXT = 10000;
export const hash = (...parts) => createHash('sha256').update(parts.join('\n')).digest('hex');
const asUuid = hex => hex.slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

/** Reads a record, or null when it is gone. */
export async function airtable(path) {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}`, {
        headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` }, signal: AbortSignal.timeout(8000)
    });
    if ([403, 404].includes(response.status)) return null; // Airtable answers 403 for a record that is gone
    if (!response.ok) throw new Error(`Could not read ${path.split(/[/?]/)[0]} (${response.status})`);
    return response.json();
}

/** Everyone who has the plan open reads its chats again. Says nothing about what was written. */
async function signalPlan(planId) {
    const { PUSHER_APP_ID: appId, PUSHER_KEY: key, PUSHER_SECRET: secret, PUSHER_CLUSTER: cluster } = process.env;
    if (appId && key && secret && cluster) await new Pusher({ appId, key, secret, cluster, useTLS: true }).trigger(`presence-session-${planId}`, 'plan-refresh', {});
}

/** Whoever answers has read the chat up to what they answered. Later messages in it stay new. */
async function readChat(userId, planId, chat) {
    await markChatsRead(userId, planId, [chat]);
    await signalPeople([userId], { read: { plan: planId, chats: [chat] } });
}

/** Emails and texts the people in the chat. */
async function notifyThread(recordId, origin) {
    const done = await Promise.allSettled(['send-email-notification', 'send-notification'].map(async name => {
        const response = await fetch(`${origin}/api/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recordId, reply: true }) });
        if (!response.ok) throw new Error(`${name}: ${response.status}`);
    }));
    const failed = done.find(({ reason }) => reason);
    if (failed) throw failed.reason;
}

export function createChatReply({ records = replyRecords, load = airtable, savePlan = handlePlanWrite, signal = signalPlan, mark = markVia, read = readChat, notify = notifyThread, now = Date.now } = {}) {
    /**
     * `via` is 'email' or 'text'. `readAt` is when they were sent what they answered, if that is later than the message itself: a digest. `operation` is a hash that is the same whenever the same answer is delivered again, so it is posted once.
     * `later` takes work that needn't be waited for. Returns { planId, why }; `why` is set when it was not
     * posted. Throws when trying again may help.
     */
    return async function post({ messageId, text, via, operation, user, store, origin, later, readAt }) {
        const message = await load(`Messages/${messageId}`);
        const planId = linkedPlans('Messages', message)[0];
        if (!message || !planId || message.fields.IsDeleted) return { planId, why: 'gone' };
        if (!text) return { planId, why: 'empty' };
        if (text.length > MOST_TEXT) return { planId, why: 'long' };
        let root = message;
        for (let depth = 0; root.fields.ParentMessageID && depth < 10; depth++) {
            const parent = await load(`Messages/${root.fields.ParentMessageID}`);
            if (!parent || !linkedPlans('Messages', parent).includes(planId)) break;
            root = parent;
        }
        const headers = new Headers({ 'Content-Type': 'application/json' });
        const team = store && `store-team-${store.id}`;
        if (user) {
            const ownedStore = user.fields.OwnedStore?.[0];
            const isOwner = Boolean(ownedStore && (await load(`Stores/${ownedStore}`))?.fields?.OwnerDashboardID);
            headers.set('authorization', `Bearer ${jwt.sign({ userId: user.id, name: user.fields.Name, email: user.fields.Email, isOwner }, process.env.JWT_SECRET, { expiresIn: '2m' })}`);
        } else headers.set('x-plan-guest', team);
        const response = await savePlan(new Request(`${origin}/api/plan-write`, { method: 'POST', headers, body: JSON.stringify({
            table: 'Messages', operationId: asUuid(operation), data: { records: [{ fields: {
                SessionID: [planId], ParentMessageID: root.id, Content: text,
                SenderID: user?.id || team, SenderName: user ? user.fields.Name || 'Anonymous' : `${store.name || 'Store'} team`,
                ...(root.fields['Item Link']?.length && { 'Item Link': root.fields['Item Link'] })
            } }] }
        }) }), undefined, { storeId: store?.id });
        if (response.status === 409) return { planId, why: 'unsure' };
        if (response.status >= 500 || response.status === 429) throw new Error(`Saving the reply failed (${response.status})`);
        if (!response.ok) return { planId, why: 'refused' };
        const saved = (await response.json()).records?.[0];
        // The same answer may be delivered twice. The save above then only repeats its result; don't announce it again.
        let first = false;
        await records.change(`handled/${operation}`, before => { first = !before; return before ? undefined : { at: new Date(now()).toISOString() }; });
        if (first && saved?.id) {
            if (via) await mark(planId, saved.id, via).catch(error => console.error('chat-reply: posted, without how it came:', error?.message || error));
            if (user) await read(user.id, planId, { id: root.id, at: readAt || message.createdTime }).catch(error => console.error('chat-reply: posted, but the chat still counts as unread:', error?.message || error));
            const announced = Promise.allSettled([signal(planId), notify(saved.id, origin)]).then(results => {
                for (const { reason } of results) if (reason) console.error('chat-reply: posted, but not announced:', reason?.message || reason);
            });
            if (later) later(announced); else await announced;
        }
        return { planId };
    };
}

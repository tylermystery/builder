// /api/direct-messages: private messages between two people, signed in. Only they can read them.
//
//   GET                         { conversations, messages } every conversation of yours, latest first
//   GET ?plan=ID                the same, with what was written from that plan in `messages`
//   GET ?with=ID[&page=N]       { person, messages, older, blocked }; `older` is the page before, or null
//   POST { to, id, text, plan?, item? }   send; `id` is a new UUID, so sending again never makes two
//   PATCH { to, id, text }                change your own message
//   PATCH { to, read: true }              you have read it
//   PATCH { to, block: true|false }       stop, or allow again, messages between you
//   DELETE { to, id }                     take back your own message
//
// A plan's chat is read by everyone who works on the plan, so these are kept apart from it: one record per
// pair of people in Netlify Blobs, which every release and preview shares, and a list of conversations per
// person. They never go in the plan, in Airtable or over a plan's realtime channels, and nothing else may
// return them. The signal that something is new says nothing about what, or from whom.
import Pusher from 'pusher';
import sgMail from '@sendgrid/mail';
import emailConfig from './utils/email-config.js';
import roster from './utils/plan-email-invites.mjs';
import { updatesFooter } from './utils/email-updates.mjs';
import { readSettings } from './utils/notification-settings.mjs';
import { readPlan, readPlanRole } from './utils/plan-guests.mjs';
import { sharedRecords } from './utils/shared-record.mjs';
import { addMessage, changeMessage, cleanMessage, inboxKey, mayMeetOn, MOST_TEXT, pageKey, pairKey, summaryFor, unreadFor } from './utils/direct-message-rules.mjs';

const { getActor, isRecordId } = roster;
const MOST_LISTED = 60;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

async function readUser(id) {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/Users/${id}`, {
        headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` }, signal: AbortSignal.timeout(8000)
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error('Could not read the person');
    return response.json();
}

let pusher;
async function signal(ids) {
    pusher ||= new Pusher({ appId: process.env.PUSHER_APP_ID, key: process.env.PUSHER_KEY, secret: process.env.PUSHER_SECRET, cluster: process.env.PUSHER_CLUSTER, useTLS: true });
    await pusher.trigger(ids.map(id => `private-user-${id}`), 'inbox', {});
}

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Says that there is a message and from whom, never what it says. */
async function emailThem(user, sender, planId, storeId) {
    if (!user?.fields?.Email || !process.env.SENDGRID_API_KEY) return;
    // Right away for everyone but those who want emails only once a day, or none. Never as a text: people agreed to texts about chats in plans.
    const { when } = (await readSettings({ planId, storeId, userIds: [user.id] })).choice(user);
    if (when === 'app' || when === 'digest') return;
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
    const link = `${process.env.SITE_URL || process.env.URL}/?${new URLSearchParams({ ...(planId && { session: planId }), chat: 'private' })}`;
    const footer = updatesFooter(process.env.SITE_URL || process.env.URL, user.id, 'You get an email when something new is written to you.');
    await sgMail.send({
        headers: footer.headers,
        to: user.fields.Email, from: emailConfig.buildFrom(), subject: `${sender} sent you a private message`,
        text: `Hi ${user.fields.Name || 'there'},\n\n${sender} sent you a private message. Only the two of you can read it.\n\nRead and reply: ${link}${footer.text}`,
        html: `<p>Hi ${esc(user.fields.Name || 'there')},</p><p><strong>${esc(sender)}</strong> sent you a private message. Only the two of you can read it.</p><p><a href="${esc(link)}">Read it and reply</a></p>${footer.html}`
    });
}

export function createDirectMessagesHandler({
    records = sharedRecords('direct-messages'), authenticate = getActor, loadPlan = readPlan, readRole = readPlanRole, loadUser = readUser,
    announce = signal, sendEmail = emailThem, now = () => new Date().toISOString()
} = {}) {
    const remember = (me, other, at, planId) => records.change(inboxKey(me), inbox => {
        const before = inbox?.with?.[other];
        const plans = planId && !before?.plans?.includes(planId) ? [...(before?.plans || []), planId] : before?.plans || [];
        return { with: { ...inbox?.with, [other]: { at, plans } } };
    });

    async function list(me, planId) {
        const inbox = await records.read(inboxKey(me));
        const mine = Object.entries(inbox?.with || {}).sort(([, a], [, b]) => b.at.localeCompare(a.at));
        const found = (await Promise.all(mine.filter(([, { plans }], index) => index < MOST_LISTED || plans.includes(planId))
            .map(async ([other]) => ({ other, conversation: await records.read(pairKey(me, other)) })))).filter(({ conversation }) => conversation?.messages.length);
        const messages = !planId ? [] : found.flatMap(({ other, conversation }) => conversation.messages.filter(({ plan }) => plan === planId)
            .map(message => ({ ...message, with: other, withName: conversation.people[other], fromName: conversation.people[message.from] })));
        return { conversations: found.map(({ other, conversation }) => summaryFor(conversation, me, other)), messages: messages.sort((a, b) => a.at.localeCompare(b.at)) };
    }

    async function open(me, other, page) {
        const conversation = await records.read(pairKey(me, other));
        if (!conversation) return { person: null, messages: [], older: null, blocked: false };
        const number = Number(page);
        const old = page === undefined ? null : Number.isInteger(number) && number >= 1 && number <= conversation.pages ? number : fail(400, 'There is nothing older.');
        const messages = old ? (await records.read(pageKey(me, other, old)))?.messages || [] : conversation.messages;
        const before = old ? old - 1 : conversation.pages;
        return { person: { id: other, name: conversation.people[other] }, messages, older: before || null, blocked: conversation.blocked.includes(me) };
    }

    async function send(actor, { to, id, text, plan: planId, item }) {
        const message = cleanMessage({ id, text, item });
        if (!message) fail(400, typeof text === 'string' && text.trim().length > MOST_TEXT ? `A private message can be ${MOST_TEXT.toLocaleString('en-US')} characters at most.` : 'That message can’t be sent.');
        const key = pairKey(actor.id, to);
        const before = await records.read(key);
        let plan = null, storeId;
        if (planId) {
            if (!isRecordId(planId)) fail(400, 'Choose a plan.');
            const record = await loadPlan(planId);
            if (!record || !await mayMeetOn(record, [actor.id, to], who => readRole(who === actor.id ? actor : { id: who }, record))) fail(403, 'You can only write privately to people on this plan.');
            plan = { id: planId, name: String(record.fields?.Name || '').slice(0, 120) };
            storeId = record.fields?.Stores?.[0];
        } else if (!before?.messages.length) fail(403, 'Start from a plan you are both on.');
        const user = await loadUser(to);
        if (!user) fail(404, 'This person no longer has an account.');
        const names = { [actor.id]: actor.name || before?.people[actor.id], [to]: String(user.fields?.Name || '').slice(0, 100) };

        const at = now();
        let result, wasUnread = 0;
        await records.change(key, async conversation => {
            wasUnread = unreadFor(conversation, to);
            result = addMessage(conversation, { from: actor.id, to, names, message, plan, at });
            if (result.error || result.again) return undefined;
            // The older page is kept first: if saving the conversation fails, it is only written again.
            if (result.old) await records.change(pageKey(actor.id, to, result.old.page), () => ({ messages: result.old.messages }));
            return result.conversation;
        });
        if (result.error) fail(result.status, result.error);
        // Also when it was sent before: the first try may have stopped here.
        await Promise.all([remember(actor.id, to, result.message.at, plan?.id), remember(to, actor.id, result.message.at, plan?.id)]);
        if (!result.again) await Promise.allSettled([announce([actor.id, to]), wasUnread ? null : sendEmail(user, names[actor.id] || 'Someone', plan?.id, storeId)])
            .then(done => done.forEach(({ reason }) => reason && console.error('direct-messages: could not announce:', reason?.message || reason)));
        return { message: result.message };
    }

    async function update(actor, { to, id, text, read, block }, removing) {
        let found = false;
        await records.change(pairKey(actor.id, to), conversation => {
            found = false;
            if (!conversation) return undefined;
            let next = null;
            if (removing) next = changeMessage(conversation, { from: actor.id, id, text: null });
            else if (read === true) next = { ...conversation, read: { ...conversation.read, [actor.id]: now() } };
            else if (typeof block === 'boolean') next = { ...conversation, blocked: [...conversation.blocked.filter(one => one !== actor.id), ...(block ? [actor.id] : [])] };
            else {
                const clean = typeof text === 'string' ? text.trim() : '';
                if (!clean || clean.length > MOST_TEXT) fail(400, 'That message can’t be saved.');
                next = changeMessage(conversation, { from: actor.id, id, text: clean });
            }
            found = !!next;
            return next || undefined;
        });
        if (!found) fail(404, 'That message is no longer here.');
        if (read !== true) await announce([actor.id, to]).catch(error => console.error('direct-messages: could not announce:', error?.message || error));
        return { success: true };
    }

    return async function directMessages(request) {
        if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        try {
            const actor = authenticate(request);
            if (!actor) fail(401, 'Sign in to read and send private messages.');
            if (request.method === 'GET') {
                const { with: other, page, plan } = Object.fromEntries(new URL(request.url).searchParams);
                if (other === undefined) return json(200, await list(actor.id, isRecordId(plan) ? plan : null));
                if (!isRecordId(other)) fail(400, 'Choose a person.');
                return json(200, await open(actor.id, other, page));
            }
            const body = await request.json().catch(() => null) || {};
            if (!isRecordId(body.to) || body.to === actor.id) fail(400, 'Choose a person.');
            return json(200, request.method === 'POST' ? await send(actor, body) : await update(actor, body, request.method === 'DELETE'));
        } catch (error) {
            if (error.status) return json(error.status, { error: error.message });
            console.error('direct-messages failed:', error?.message || error);
            return json(503, { error: 'Private messages are unavailable right now. Please try again.' });
        }
    };
}

export default createDirectMessagesHandler();
export const config = { path: '/api/direct-messages' };

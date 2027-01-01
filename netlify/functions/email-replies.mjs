// /api/email-replies: SendGrid Inbound Parse posts every email sent to reply.whatthefun.wtf here, and
// an answer to a chat email becomes a reply in that chat. Setup: EMAIL_REPLIES_SETUP.md.
//
// A reply is posted only when its address is one of ours (utils/reply-address.mjs), it comes from the
// account's own email address, and that address is not forged (SPF or DKIM passed for its domain).
// It is then saved by plan-write.mjs as that person, so the app's own rules decide what they may do.
// Anything else is not posted, and the person whose email it was is told, with a link.
import { createHash, timingSafeEqual } from 'node:crypto';
import busboy from 'busboy';
import jwt from 'jsonwebtoken';
import Pusher from 'pusher';
import sgMail from '@sendgrid/mail';
import emailConfig from './utils/email-config.js';
import { handlePlanWrite } from './plan-write.mjs';
import { linkedPlans } from './utils/plan-replay.mjs';
import { readReplyAddress, replyRecords } from './utils/reply-address.mjs';
import { numberedAnswers, replyText } from './utils/reply-text.mjs';

const MOST_TEXT = 10000;
const done = (status, outcome) => Response.json({ outcome }, { status, headers: { 'Cache-Control': 'no-store' } });
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clean = email => String(email || '').trim().toLowerCase();
const hash = (...parts) => createHash('sha256').update(parts.join('\n')).digest('hex');
const asUuid = hex => hex.slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

function keyMatches(given) {
    const key = process.env.EMAIL_REPLY_KEY;
    return Boolean(key && given) && timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(key).digest());
}

/** The email's parts. Each is in the character set its sender used, which SendGrid lists in `charsets`. */
function readForm(headers, body) {
    return new Promise((resolve, reject) => {
        const raw = {};
        const form = busboy({ headers: { 'content-type': headers.get('content-type') || '' }, defCharset: 'latin1', limits: { fieldSize: 5 * 1024 * 1024 } });
        form.on('field', (name, value) => { raw[name] = Buffer.from(value, 'latin1'); });
        form.on('file', (name, stream) => { stream.on('error', () => {}); stream.resume(); });
        form.on('error', reject);
        form.on('close', () => {
            let charsets = {};
            try { charsets = JSON.parse(raw.charsets?.toString() || '{}'); } catch { /* then it is UTF-8 */ }
            resolve(Object.fromEntries(Object.entries(raw).map(([name, bytes]) => {
                try { return [name, new TextDecoder(charsets[name] || 'utf-8').decode(bytes)]; } catch { return [name, bytes.toString('utf8')]; }
            })));
        });
        form.end(body);
    });
}

const parse = (text, otherwise) => { try { return JSON.parse(text) ?? otherwise; } catch { return otherwise; } };
const header = (fields, name) => String(fields.headers || '').replace(/\r?\n[ \t]+/g, ' ').match(new RegExp(`^${name}:\\s*(.*)$`, 'im'))?.[1].trim() || '';

/** The one address an email is from, or '' when that isn't clear. */
function senderOf(fields) {
    const from = String(fields.from || '').trim();
    const inBrackets = from.match(/<[^<>]*>/g) || [];
    if (inBrackets.length > 1) return '';
    const email = inBrackets.length ? inBrackets[0].slice(1, -1) : from;
    return /^[^\s@<>,;"]+@[^\s@<>,;"]+$/.test(email.trim()) ? clean(email) : '';
}

/** Out-of-office and other automatic mail: never posted, and never answered, or two machines keep writing. */
function isAutomatic(fields, envelope) {
    const auto = header(fields, 'auto-submitted');
    return (auto && !/^no\b/i.test(auto)) || /^(?:bulk|junk|list|auto_reply)/i.test(header(fields, 'precedence')) ||
        ['x-autoreply', 'x-autorespond', 'list-id'].some(name => header(fields, name)) ||
        !clean(envelope.from) || /^(?:mailer-daemon|postmaster|no-?reply)@/i.test(senderOf(fields));
}

/** Whether the sender's own domain vouches for this email. */
function isGenuine(fields, envelope, sender) {
    const domain = sender.split('@')[1];
    const same = other => Boolean(other) && (other === domain || domain.endsWith(`.${other}`) || other.endsWith(`.${domain}`));
    const signed = [...String(fields.dkim || '').toLowerCase().matchAll(/@([\w.-]+)\s*:\s*pass\b/g)].map(([, name]) => name);
    return signed.some(same) || (/^\s*pass\b/i.test(fields.SPF || '') && same(clean(envelope.from).split('@')[1]));
}

async function airtable(path) {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}`, {
        headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` }, signal: AbortSignal.timeout(8000)
    });
    if ([403, 404].includes(response.status)) return null; // Airtable answers 403 for a record that is gone
    if (!response.ok) throw new Error(`Could not read ${path.split('/')[0]} (${response.status})`);
    return response.json();
}

async function findUserByEmail(email) {
    const data = await airtable(`Users?${new URLSearchParams({ maxRecords: '1', filterByFormula: `LOWER({Email})='${email.replace(/[\\']/g, '\\$&')}'` })}`);
    return data?.records?.[0] || null;
}

/** Everyone who has the plan open reads its chats again. Says nothing about what was written. */
async function signalPlan(planId) {
    const { PUSHER_APP_ID: appId, PUSHER_KEY: key, PUSHER_SECRET: secret, PUSHER_CLUSTER: cluster } = process.env;
    if (appId && key && secret && cluster) await new Pusher({ appId, key, secret, cluster, useTLS: true }).trigger(`presence-session-${planId}`, 'plan-refresh', {});
}

async function notifyThread(recordId, origin) {
    const response = await fetch(`${origin}/api/send-email-notification`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recordId, reply: true }) });
    if (!response.ok) throw new Error(`Thread emails: ${response.status}`);
}

async function sendMail(message) {
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
    await sgMail.send(message);
}

const WHY = {
    sender: from => `The reply came from ${from || 'an address we couldn’t read'}, which isn’t the address we wrote to. For your security, only replies from your own address are posted. If this wasn’t you, someone you forwarded the email to may have answered it.`,
    unproven: () => 'We couldn’t confirm that the reply really came from your address.',
    expired: () => 'That email is too old to be answered by email.',
    empty: () => 'We couldn’t find your answer in the email. Write it at the top, above the original message.',
    attachment: () => 'Photos and files can’t be added by email yet. Please add them in the chat.',
    numbers: () => 'That email had several messages, and we couldn’t tell which one you were answering. Start each answer with its number, like “1: Yes, 6pm works”, or use the Reply link under a message.',
    long: () => `It was longer than ${MOST_TEXT.toLocaleString('en-US')} characters.`,
    gone: () => 'The message you answered is no longer there.',
    refused: () => 'You can no longer reply in that chat.',
    unsure: () => 'We couldn’t confirm that it was saved. Please look in the chat before sending it again.'
};

export function createEmailRepliesHandler({ records = replyRecords, load = airtable, findUser = findUserByEmail, storeSettings = emailConfig.fetchStoreEmailSettings,
    savePlan = handlePlanWrite, signal = signalPlan, notify = notifyThread, send = sendMail, now = Date.now } = {}) {

    /** Saves one answer. Returns { planId, why }; `why` is set when it was not posted. Throws when trying again may help. */
    async function post({ messageId, text, operation, user, store, origin }) {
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
        // SendGrid may deliver an email twice. The save above then only repeats its answer; don't announce it again.
        let first = false;
        await records.change(`handled/${operation}`, before => { first = !before; return before ? undefined : { at: new Date(now()).toISOString() }; });
        if (first && saved?.id) {
            for (const { reason } of await Promise.allSettled([signal(planId), notify(saved.id, origin)])) if (reason) console.error('email-replies: posted, but not announced:', reason?.message || reason);
        }
        return { planId };
    }

    /** Tells the person whose email it was, at the address we have for them, never at the one that wrote. */
    async function tell(email, parts, { posted = 0, origin }) {
        const base = process.env.SITE_URL || origin;
        const lines = parts.map(({ why, detail, text, planId }) => ({ text, reason: WHY[why](detail), link: planId ? `${base}/?session=${planId}` : base }));
        await send({
            to: email, from: emailConfig.buildFrom(), headers: { 'Auto-Submitted': 'auto-replied' },
            subject: posted ? 'Part of your email reply wasn’t posted' : 'Your email reply wasn’t posted',
            text: `${posted ? 'The rest of your reply was posted, but this part wasn’t.' : 'Your reply wasn’t posted in the chat.'}\n\n` +
                lines.map(({ text, reason, link }) => `${text ? `“${text}”\n\n` : ''}${reason}\n\nOpen the chat: ${link}`).join('\n\n'),
            html: `<p>${posted ? 'The rest of your reply was posted, but this part wasn’t.' : 'Your reply wasn’t posted in the chat.'}</p>` +
                lines.map(({ text, reason, link }) => `${text ? `<p style="padding:12px;border-left:4px solid #ccc;background:#f4f4f4">${esc(text).replaceAll('\n', '<br>')}</p>` : ''}<p>${esc(reason)}</p><p><a href="${esc(link)}">Open the chat</a></p>`).join('')
        });
    }

    async function handle(fields, origin) {
        const envelope = parse(fields.envelope, {});
        if (isAutomatic(fields, envelope)) return 'automatic';
        const address = [].concat(envelope.to || []).map(to => readReplyAddress(to, now())).find(Boolean);
        if (!address) return 'unknown-address';

        let user = null, store = null, email;
        if (address.kind === 's') {
            const message = await load(`Messages/${address.id}`);
            const plan = linkedPlans('Messages', message)[0] && await load(`Sessions/${linkedPlans('Messages', message)[0]}`);
            const storeId = plan?.fields?.Stores?.[0];
            const settings = storeId ? await storeSettings(storeId) : {};
            email = clean(settings.defaultChatEmail);
            store = { id: storeId, name: settings.name };
            user = email ? await findUser(email) : null;
        } else {
            user = await load(`Users/${address.userId}`);
            email = clean(user?.fields?.Email);
        }
        if (!email) return 'no-account';

        const text = replyText(fields);
        const sender = senderOf(fields);
        const refuse = async (why, { detail, written = '' } = {}) => { await tell(email, [{ why, detail, text: written }], { origin }); return why; };
        // What a stranger wrote is not repeated: it would reach someone in our name.
        if (sender !== email) return refuse('sender', { detail: sender });
        if (!isGenuine(fields, envelope, sender)) return refuse('unproven');
        if (address.expired) return refuse('expired', { written: text });
        const files = Object.values(parse(fields['attachment-info'], {})).filter(file => !file?.['content-id']).length;
        if (!text) return refuse(Number(fields.attachments) ? 'attachment' : 'empty');

        let answers = [{ messageId: address.id, text }], left = '';
        if (address.kind === 'd') {
            const digest = await records.read(`digest/${address.id}`);
            if (digest?.userId !== address.userId) return refuse('expired', { written: text });
            const numbered = numberedAnswers(text, digest.messages.length);
            if (numbered.answers.length) {
                left = numbered.left;
                answers = numbered.answers.map(answer => ({ messageId: digest.messages[answer.number - 1], text: answer.text }));
            } else if (digest.messages.length === 1) answers = [{ messageId: digest.messages[0], text }];
            else return refuse('numbers', { written: text });
        }

        // The same email always gives the same operation, so delivering it twice posts it once.
        const mailId = header(fields, 'message-id') || hash(header(fields, 'date'), text);
        const failed = [];
        for (const answer of answers) {
            const { planId, why } = await post({ ...answer, operation: hash('email-reply', address.kind, address.userId || '', address.id, answer.messageId, mailId), user, store, origin });
            if (why) failed.push({ why, planId, text: answer.text });
        }
        const posted = answers.length - failed.length;
        if (left) failed.push({ why: 'numbers', text: left });
        if (files) failed.push({ why: 'attachment' });
        if (failed.length) await tell(email, failed, { posted, origin });
        return posted ? 'posted' : failed[0].why;
    }

    return async function emailReplies(request) {
        if (request.method !== 'POST') return done(405, 'method');
        const url = new URL(request.url);
        if (!keyMatches(url.searchParams.get('key'))) return done(401, 'key');
        let fields;
        try { fields = await readForm(request.headers, Buffer.from(await request.arrayBuffer())); } catch { return done(400, 'form'); }
        try {
            // Mail gets through, so emails may now ask for replies (repliesReady).
            await records.change('ready', before => before ? undefined : { at: new Date(now()).toISOString() });
            const outcome = await handle(fields, url.origin);
            console.log('email-replies:', outcome);
            return done(200, outcome);
        } catch (error) {
            console.error('email-replies failed:', error?.message || error);
            return done(503, 'retry'); // SendGrid sends it again later
        }
    };
}

export default createEmailRepliesHandler();
export const config = { path: '/api/email-replies' };

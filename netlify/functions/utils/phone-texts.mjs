// Chats by text message: who signed up with which number, and sending them.
//
// Kept in Blobs (`phone-texts`), which every release shares, and never in Airtable:
//   person/<user>     number, consent, on or off, and the chats texted lately with the number each has
//                     and that they gave a date of birth that makes them 21 (not the date itself)
//   number/<hash>     whose number it is
//   tries/<hash|user> when codes were sent, to limit them
//   ready, verify     what Twilio said about the campaign (approved, and whether texts may have links), and the service that sends codes
//
// A text about a chat replaces its email. Carriers block texts until Twilio's campaign is approved
// (TEXTING_SETUP.md), so until textsReady() everyone keeps getting email. Codes don't need approval:
// they go through Twilio Verify. Our own wording is plain ASCII: one curly quote makes a text cost double.
import { createHash } from 'node:crypto';
import { connectLambda, getStore } from 'netlify-blobs-conditional';
import { sharedRecords } from './shared-record.mjs';

let consistency = 'strong';
export const textRecords = sharedRecords('phone-texts', () => getStore({ name: 'phone-texts', consistency }));
/** Functions in the older `handler` format have to pass their event before they can reach Blobs. */
export function connectTexts(event) {
    if (!event?.blobs) return;
    connectLambda(event);
    consistency = 'eventual';
}
export const CONSENT = 'I agree to receive text messages from WTFun about chats in my plans: new messages and replies, sent as they happen. Message frequency varies. Message and data rates may apply. Reply STOP to stop or HELP for help.';
export const WELCOME = 'WTFun: You will now get texts about chats in your plans. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to stop.';
const RECENT_MS = 48 * 60 * 60 * 1000;
const MOST_A_DAY = 40;
const MOST_TEXT = 320;

/** On, and 21: carriers allow our texts only with a date of birth check, because shops here offer alcohol services. */
export const getsTexts = person => Boolean(person?.on && person.phone && person.adultAt);
export const personKey = userId => `person/${userId}`;
export const numberKey = phone => `number/${createHash('sha256').update(phone).digest('hex')}`;
/** Forget their number. */
export async function removePerson(userId, records = textRecords) {
    const person = await records.read(personKey(userId));
    if (person?.phone) await records.remove(numberKey(person.phone));
    if (person) await records.remove(personKey(userId));
}
export const site = () => (process.env.SITE_URL || process.env.URL || 'https://whatthefun.wtf').replace(/\/+$/, '');
export const planUrl = planId => `${site()}/?session=${planId}`;

/** A US or Canadian number as +1…, or null. */
export function cleanPhone(value) {
    const digits = String(value || '').replace(/[\s().-]/g, '').replace(/^\+?1(?=\d{10}$)/, '');
    return /^[2-9]\d{2}[2-9]\d{6}$/.test(digits) ? `+1${digits}` : null;
}
export const plain = value => String(value ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/\u00a0/g, ' ');
const short = (value, most) => { const text = plain(value).replace(/\s+/g, ' ').trim(); return text.length > most ? `${text.slice(0, most - 3).trimEnd()}...` : text; };

// Needs something in front of it, so "mail.com" in an email address is left alone.
const LINK = /(?<![@\w.-])(?:https?:\/\/\S+|www\.\S+|(?:[a-z0-9-]+\.)+(?:com|org|net|io|co|wtf|fun|ly|gl|gle|me|us|ca|app|page|events|info|biz|edu|gov|tv)\b(?:\/\S*)?)/gi;
/** What someone wrote, with their links left out while the campaign doesn't allow any. */
export const maskLinks = (text, links) => links ? text : String(text ?? '').replace(LINK, '(link in the plan)');
const senderNow = () => `${process.env.TWILIO_ACCOUNT_SID} ${process.env.TWILIO_PHONE_NUMBER}`;
/** Whether the approved campaign says our texts contain links. Carriers block texts that don't match it, so: no, unless Twilio said yes. */
export async function linksAllowed({ records = textRecords } = {}) {
    const known = await records.read('ready').catch(() => null);
    return Boolean(known?.links && known.sender === senderNow());
}

/** Calls Twilio. Returns { ok, status, data }. */
export async function twilio(url, form) {
    const { TWILIO_ACCOUNT_SID: id, TWILIO_AUTH_TOKEN: token } = process.env;
    const response = await fetch(url, {
        method: form ? 'POST' : 'GET', signal: AbortSignal.timeout(9000),
        headers: { Authorization: `Basic ${Buffer.from(`${id}:${token}`).toString('base64')}` }, ...(form && { body: new URLSearchParams(form) })
    });
    return { ok: response.ok, status: response.status, data: await response.json().catch(() => ({})) };
}

const VERIFY = 'https://verify.twilio.com/v2/Services';
const WHY = { 60200: 'That number doesn’t look right. Check it and try again.', 60205: 'That looks like a landline. Use a mobile number.', 60203: 'Too many codes were sent to that number. Try again in 10 minutes.',
    60202: 'Too many wrong codes. Ask for a new one in 10 minutes.', 60410: 'Codes can’t be sent to that number right now.' };

/** Six-digit codes through Twilio Verify, which makes, sends and checks them. */
export function createVerify({ records = textRecords, call = twilio } = {}) {
    /** The Twilio service that sends codes. Made the first time one is needed, in each Twilio account we use. */
    async function service() {
        const account = process.env.TWILIO_ACCOUNT_SID;
        const known = await records.read('verify');
        if (known?.sid && known.account === account) return known.sid;
        const list = await call(`${VERIFY}?PageSize=50`);
        if (!list.ok) throw new Error(`Verify services: ${list.status}`);
        let sid = list.data.services?.find(each => each.friendly_name === 'WTFun')?.sid;
        if (!sid) {
            const made = await call(VERIFY, { FriendlyName: 'WTFun', CodeLength: '6' });
            if (!made.ok) throw new Error(`Making the verify service: ${made.status}`);
            sid = made.data.sid;
        }
        await records.change('verify', () => ({ sid, account }));
        return sid;
    }
    return {
        service,
        /** Returns null once sent, or { status, message } to tell them. */
        async send(phone) {
            const sent = await call(`${VERIFY}/${await service()}/Verifications`, { To: phone, Channel: 'sms' });
            if (sent.ok) return null;
            console.error('phone-texts: code not sent, Twilio code', sent.data.code);
            return { status: sent.status === 429 ? 429 : 400, message: WHY[sent.data.code] || 'The code couldn’t be sent. Please try again.' };
        },
        /** Returns null when it is right, or what to tell them. */
        async check(phone, code) {
            const checked = await call(`${VERIFY}/${await service()}/VerificationCheck`, { To: phone, Code: code });
            if (checked.data.status === 'approved') return null;
            return WHY[checked.data.code] || (checked.status === 404 ? 'That code has expired. Ask for a new one.' : 'That isn’t the code we sent. Check it and try again.');
        }
    };
}

/** The messaging service to send with, or null while the carriers would block it. Asked at most every 10 minutes, or 6 hours once approved. */
export async function textsReady({ records = textRecords, call = twilio, now = Date.now() } = {}) {
    const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER } = process.env;
    if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_PHONE_NUMBER) return null;
    try {
        const sender = senderNow(); // a changed account or number is asked about at once
        const known = await records.read('ready');
        if (known && known.sender === sender && now - Date.parse(known.at) < (known.service ? 6 * 3600000 : 600000)) return known.service;
        let service = null, links = false;
        const list = await call('https://messaging.twilio.com/v1/Services?PageSize=50');
        if (!list.ok) throw new Error(`Twilio answered ${list.status}`);
        for (const { sid } of list.data.services || []) {
            const [campaign, numbers] = await Promise.all([call(`https://messaging.twilio.com/v1/Services/${sid}/Compliance/Usa2p`), call(`https://messaging.twilio.com/v1/Services/${sid}/PhoneNumbers?PageSize=100`)]);
            const approved = campaign.data.compliance?.find(each => each.campaign_status === 'VERIFIED');
            if (approved && numbers.data.phone_numbers?.some(each => each.phone_number === TWILIO_PHONE_NUMBER)) { service = sid; links = approved.has_embedded_links === true; break; }
        }
        await records.change('ready', () => ({ service, links, sender, at: new Date(now).toISOString() }));
        return service;
    } catch (error) {
        console.error('phone-texts: could not check whether texts are approved:', error?.message || error);
        return null;
    }
}

/** Which of these people get chats as texts rather than emails. Nobody, while texts can't be sent. */
export async function textedPeople(userIds, { records = textRecords, ready = textsReady } = {}) {
    const people = await Promise.all(userIds.map(async id => [id, await records.read(personKey(id))]));
    const on = people.filter(([, person]) => getsTexts(person)).map(([id]) => id);
    return new Set(on.length && await ready({ records }) ? on : []);
}

export const recentChats = (person, now = Date.now()) => (person?.chats || []).filter(chat => now - Date.parse(chat.at) < RECENT_MS);

/** Texts one person. An answer of STOP that we missed turns texts off here too. Returns whether Twilio took it. */
export async function sendText(userId, phone, body, { service, records = textRecords, call = twilio }) {
    const { ok, data } = await call(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`, { To: phone, MessagingServiceSid: service, Body: body });
    if (ok) return true;
    console.error('phone-texts: not sent, Twilio code', data.code);
    if (data.code === 21610) await records.change(personKey(userId), person => person ? { ...person, on: false, stopped: true } : undefined);
    return false;
}

/** What a person agrees to, separately, to also get reminders of their tasks by text. */
export const TASK_CONSENT = 'I agree to also receive text messages from WTFun reminding me before tasks given to me are due. Message frequency varies. Message and data rates may apply. Reply STOP to stop or HELP for help.';

/** A reminder (task-reminders.mjs), within the same number of texts a day as chats. */
export async function textReminder(userId, body, { service, records = textRecords, call = twilio, now = Date.now() }) {
    let phone = null;
    await records.change(personKey(userId), person => {
        phone = null;
        const day = new Date(now).toISOString().slice(0, 10), count = person?.sent?.day === day ? person.sent.count : 0;
        if (!getsTexts(person) || count >= MOST_A_DAY) return undefined;
        phone = person.phone;
        return { ...person, sent: { day, count: count + 1 } };
    });
    return phone ? sendText(userId, phone, body, { service, records, call }) : false;
}

/** Tells someone about a chat message. Each chat keeps its number while it is recent, so "2: yes" reaches the right one. */
export async function textAboutChat(userId, { chat, planId, planName, messageId, sender, text }, { service, records = textRecords, call = twilio, now = Date.now() }) {
    const links = await linksAllowed({ records });
    [planName, sender, text] = [planName, sender, text].map(words => maskLinks(words, links));
    let plan = null;
    await records.change(personKey(userId), person => {
        plan = null;
        if (!getsTexts(person) || person.told?.includes(messageId)) return undefined;
        const day = new Date(now).toISOString().slice(0, 10);
        const count = person.sent?.day === day ? person.sent.count : 0;
        if (count >= MOST_A_DAY) return undefined;
        const chats = recentChats(person, now);
        const before = chats.find(each => each.chat === chat);
        let number = before?.number || 1;
        while (!before && chats.some(each => each.number === number)) number++;
        const about = `${short(planName || 'Your plan', 30)} - ${short(sender || 'Someone', 20)}: ${short(text, 40)}`;
        plan = { phone: person.phone, number, isNew: !before, welcome: !person.welcomed, others: chats.some(each => each.chat !== chat), last: count + 1 === MOST_A_DAY };
        return { ...person, welcomed: true, sent: { day, count: count + 1 }, told: [...(person.told || []), messageId].slice(-50),
            chats: [...chats.filter(each => each.chat !== chat), { chat, number, planId, messageId, about, at: new Date(now).toISOString() }] };
    });
    if (!plan) return false;
    if (plan.welcome && !await sendText(userId, plan.phone, WELCOME, { service, records, call })) return false;
    const cut = plain(text).trim().length > MOST_TEXT;
    const how = plan.others ? `Reply "${plan.number}: your answer"` : plan.isNew ? 'Reply to answer.' : '';
    const body = [`WTFun [${plan.number}] ${short(planName || 'Your plan', 40)}`, `${short(sender || 'Someone', 30)}: ${cut ? `${plain(text).trim().slice(0, MOST_TEXT - 3)}...` : plain(text).trim()}`,
        [how, links && (plan.isNew || cut || plan.last) ? planUrl(planId) : ''].filter(Boolean).join(' '), plan.last ? 'That is the last text today. See the plan for more.' : ''].filter(Boolean).join('\n');
    return sendText(userId, plan.phone, body, { service, records, call });
}

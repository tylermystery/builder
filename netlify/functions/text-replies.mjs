// /api/text-replies: Twilio posts every text sent to our number here, and an answer becomes a reply in
// the chat it is about. Setup: TEXTING_SETUP.md.
//
// All texts share one number, so each chat texted lately has a number of its own (utils/phone-texts.mjs):
// "2: yes" goes to chat 2. Without one, it goes to the only recent chat, or we ask which one is meant.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { airtable, createChatReply, hash } from './utils/chat-reply.mjs';
import { linksAllowed, maskLinks, numberKey, personKey, planUrl, recentChats, site, textRecords } from './utils/phone-texts.mjs';
import { numberedAnswers } from './utils/reply-text.mjs';

const WAIT_MS = 60 * 60 * 1000;
// Twilio acts on these itself and answers them, so we only keep up. It also takes "yes" for START, but
// that is a fine answer in a chat, so it counts here only after someone had stopped.
const STOP = /^(?:stop|stopall|stop all|unsubscribe|cancel|end|quit|revoke|optout|opt out)[.!]*$/i;
const START = /^(?:start|unstop)[.!]*$/i;
const HELP = /^(?:help|info)[.!?]*$/i;
// Phones send a thumbs-up on one of our texts as a text that quotes it: Liked "WTFun [1] ...", or 👍 to "WTFun ...".
const REACTION = /^(?:liked|loved|disliked|laughed at|emphasi[sz]ed|questioned|reacted .{1,14} to|removed .{1,40} from|\S{0,6}\p{Extended_Pictographic}\S{0,10} to)\s*["“”„]\s*WTFun\b/iu;
const WHY = { gone: 'That message is no longer there.', refused: 'You can no longer reply in that chat.', long: 'That is too long for a chat.', empty: 'That text was empty.', unsure: 'We are not sure it was saved. Check the chat before sending it again.' };

const esc = value => String(value).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const answer = text => new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${text ? `<Message>${esc(text)}</Message>` : ''}</Response>`, { headers: { 'Content-Type': 'text/xml', 'Cache-Control': 'no-store' } });

/** Whether Twilio sent this: it signs the address it posts to with everything it posts. */
export function isFromTwilio(signature, url, params, token = process.env.TWILIO_AUTH_TOKEN) {
    if (!signature || !token) return false;
    const right = createHmac('sha1', token).update(url + Object.keys(params).sort().map(key => key + params[key]).join('')).digest();
    const given = Buffer.from(signature, 'base64');
    return given.length === right.length && timingSafeEqual(given, right);
}

export function createTextRepliesHandler({ records = textRecords, load = airtable, post = createChatReply(), now = Date.now } = {}) {
    async function handle({ From, Body = '', MessageSid = '', NumMedia = '0' }, { origin, later }) {
        const userId = (await records.read(numberKey(From || '')))?.userId;
        const person = userId && await records.read(personKey(userId));
        if (!person || person.phone !== From) return ''; // not someone we text
        const save = change => records.change(personKey(userId), before => before ? { ...before, ...change(before) } : undefined);
        const text = Body.trim();
        if (STOP.test(text)) { await save(() => ({ on: false, stopped: true, waiting: null })); return ''; }
        if (START.test(text) || (person.stopped && /^yes[.!]*$/i.test(text))) { await save(before => ({ on: Boolean(before.adultAt), stopped: false })); return ''; }
        if (HELP.test(text)) return '';
        if (REACTION.test(text.replace(/[\u200a-\u200f\ufeff]/g, ''))) return ''; // nobody wrote it, so it isn't an answer

        const chats = recentChats(person, now()).sort((a, b) => a.number - b.number);
        const links = await linksAllowed({ records });
        const at = (words, url) => links ? `${words}: ${url}` : `${words} on the WTFun website.`;
        const home = chats.length === 1 ? planUrl(chats[0].planId) : site();
        if (!text) return Number(NumMedia) ? `Photos can't be added by text yet. ${at('Add them', home)}` : '';
        if (!chats.length) return `That chat is too old to answer by text. ${at('Open it', home)}`;
        const user = await load(`Users/${userId}`);
        if (!user) return '';

        let answers, left = '';
        const waiting = person.waiting && now() - Date.parse(person.waiting.at) < WAIT_MS ? person.waiting : null;
        const picked = waiting && /^#?(\d{1,3})[.:)]?$/.exec(text)?.[1];
        if (picked) {
            const chat = chats.find(each => each.number === Number(picked));
            if (!chat) return ask(chats);
            answers = [{ chat, text: waiting.text, sid: waiting.sid }];
        } else {
            const numbered = numberedAnswers(text, Math.max(...chats.map(chat => chat.number)));
            const matched = numbered.answers.map(each => ({ text: each.text, sid: MessageSid, chat: chats.find(chat => chat.number === each.number) }));
            if (matched.length && matched.every(({ chat }) => chat)) { answers = matched; left = numbered.left; }
            else if (chats.length === 1) answers = [{ chat: chats[0], text, sid: MessageSid }];
            else {
                // A second text before they say which chat is part of the same answer.
                const all = waiting && waiting.sid !== MessageSid ? `${waiting.text}\n${text}` : text;
                await save(() => ({ waiting: { text: all, sid: MessageSid, at: new Date(now()).toISOString() } }));
                return ask(chats);
            }
        }
        const problems = [];
        for (const { chat, text: words, sid } of answers) {
            const { why } = await post({ messageId: chat.messageId, text: words, via: 'text', operation: hash('text-reply', userId, sid, chat.chat), user, origin, later });
            if (why) problems.push(`[${chat.number}] Not posted. ${WHY[why]}${links ? ` ${planUrl(chat.planId)}` : ''}`);
        }
        if (waiting) await save(() => ({ waiting: null }));
        if (left) problems.push(`Not posted, no chat number: "${maskLinks(left, links).slice(0, 80)}"`);
        if (Number(NumMedia)) problems.push(`Your words were posted, but photos can't be added by text yet.${links ? ` ${home}` : ''}`);
        return problems.join('\n');
    }

    const ask = chats => `WTFun: Which chat is that for? Reply with just the number:\n${chats.slice(-8).map(chat => `[${chat.number}] ${chat.about}`).join('\n')}`;

    return async function textReplies(request, context) {
        if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
        const params = Object.fromEntries(new URLSearchParams(await request.text()));
        const url = new URL(request.url);
        const addresses = [request.url, site() + url.pathname + url.search];
        if (!addresses.some(address => isFromTwilio(request.headers.get('x-twilio-signature'), address, params))) return new Response('Forbidden', { status: 403 });
        try {
            return answer(await handle(params, { origin: url.origin, later: context?.waitUntil && (work => context.waitUntil(work)) }));
        } catch (error) {
            console.error('text-replies failed:', error?.message || error);
            return answer("We couldn't save that just now. Please send it again in a minute.");
        }
    };
}

export default createTextRepliesHandler();
export const config = { path: '/api/text-replies' };

// Chats by text: signing up, who is texted, which chat an answer lands in, and STOP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHmac } from 'node:crypto';
import { createPhoneTextsHandler } from '../netlify/functions/phone-texts.mjs';
import { createTextRepliesHandler } from '../netlify/functions/text-replies.mjs';
import { createChatReply } from '../netlify/functions/utils/chat-reply.mjs';
import { textChatMessage } from '../netlify/functions/utils/chat-texts.mjs';
import { CONSENT, WELCOME, cleanPhone, numberKey, personKey, textAboutChat, textedPeople, textsReady } from '../netlify/functions/utils/phone-texts.mjs';
import { sendDailyDigests } from '../netlify/functions/utils/daily-digest.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { guestCanSeeMessage } from '../netlify/functions/utils/plan-guests.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'twilio-token', TWILIO_PHONE_NUMBER: '+12065550100', SITE_URL: 'https://whatthefun.wtf/', JWT_SECRET: 'test-secret' });
const ana = 'recAna11111111111', gus = 'recGus11111111111', zed = 'recZed11111111111';
const planA = 'recPlanA111111111', planB = 'recPlanB111111111', rootA = 'recRootA111111111', rootB = 'recRootB111111111', replyA = 'recReplyA11111111';
const phone = '+12065550123', url = 'https://site.test/api/text-replies';
const adult = { year: '1990', month: '4', day: '23' };
const store = () => sharedRecords('phone-texts', memoryBlobs());
const quiet = context => { for (const method of ['log', 'warn', 'error']) context.mock.method(console, method, () => {}); };

/** Twilio, as far as we use it. */
function twilioWorld({ status = 'VERIFIED', pool = ['+12065550100'], code = '123456', sendFails, links = true } = {}) {
    const texts = [], codes = [], made = [];
    const call = async (address, form) => {
        const { host, pathname } = new URL(address);
        const ok = data => ({ ok: true, status: 200, data });
        if (host === 'messaging.twilio.com') return ok(pathname.endsWith('Usa2p') ? { compliance: [{ campaign_status: status, has_embedded_links: links }] } : pathname.endsWith('PhoneNumbers') ? { phone_numbers: pool.map(phone_number => ({ phone_number })) } : { services: [{ sid: 'MG1' }] });
        if (host === 'verify.twilio.com') {
            if (pathname.endsWith('/Verifications')) { codes.push(form.To); return ok({ status: 'pending' }); }
            if (pathname.endsWith('/VerificationCheck')) return ok({ status: form.Code === code ? 'approved' : 'pending' });
            if (form) { made.push(form); return ok({ sid: 'VA1' }); }
            return ok({ services: [] });
        }
        if (sendFails) return { ok: false, status: 400, data: { code: sendFails } };
        texts.push(form);
        return ok({ sid: `SM${texts.length}` });
    };
    return { call, texts, codes, made };
}

function signup(records, twilio, clock = { now: Date.now() }) {
    const handle = createPhoneTextsHandler({ records, call: twilio.call, ready: () => textsReady({ records, call: twilio.call, now: clock.now }), now: () => clock.now, authenticate: request => { const id = request.headers.get('x-user'); return id && { id }; } });
    return async (user, body) => {
        const response = await handle(new Request('https://site.test/api/phone-texts', { method: body ? 'POST' : 'GET', headers: user ? { 'x-user': user } : {}, body: body && JSON.stringify(body) }));
        return { status: response.status, ...await response.json() };
    };
}
const join = async (ask, user, number = phone) => { await ask(user, { action: 'start', phone: number, birthDate: adult, consent: true }); return ask(user, { action: 'confirm', code: '123456' }); };

test('only US and Canadian numbers are taken, however they are written', () => {
    for (const ok of ['(206) 555-0123', '206.555.0123', '+1 206 555 0123', '1-206-555-0123']) assert.equal(cleanPhone(ok), phone);
    for (const bad of ['', '555-0123', '+44 20 7946 0958', '1065550123', '206555012x']) assert.equal(cleanPhone(bad), null);
});

test('a number is texted only after consent and its own code', async context => {
    quiet(context);
    const records = store(), twilio = twilioWorld(), ask = signup(records, twilio);
    assert.equal((await ask(null)).status, 401);
    assert.equal((await ask(ana, { action: 'start', phone, birthDate: adult })).status, 400);
    assert.equal((await ask(ana, { action: 'start', phone: '12', birthDate: adult, consent: true })).status, 400);
    assert.deepEqual(twilio.codes, []);
    assert.equal((await ask(ana, { action: 'start', phone: '(206) 555-0123', birthDate: adult, consent: true })).status, 200);
    assert.deepEqual([twilio.codes, twilio.made.length], [[phone], 1]);
    assert.equal((await ask(ana, { action: 'confirm', code: '000000' })).status, 400);
    assert.equal((await textedPeople([ana], { records, ready: async () => 'MG1' })).size, 0);
    const done = await ask(ana, { action: 'confirm', code: '123456' });
    assert.deepEqual([done.on, done.approved, done.phone], [true, true, '(•••)\u00a0•••-0123']);
    assert.deepEqual(twilio.texts.map(text => [text.To, text.Body]), [[phone, WELCOME]]);
    const saved = await records.read(personKey(ana));
    assert.equal(saved.consent.text, CONSENT);
    assert.ok(saved.consent.at);
    await ask(ana, { action: 'start', phone: '2065550199', birthDate: adult, consent: true });
    assert.equal(twilio.made.length, 1, 'one service sends every code');
});

test('texts are only for people who show they are 21, and the date is not kept', async context => {
    quiet(context);
    const clock = { now: Date.parse('2027-01-01T22:00:00Z') }, records = store(), twilio = twilioWorld(), ask = signup(records, twilio, clock);
    const start = birthDate => ask(ana, { action: 'start', phone, birthDate, consent: true });
    assert.equal((await start()).status, 400);
    assert.equal((await start({ year: 1990, month: 2, day: 30 })).status, 400);
    assert.equal((await start({ year: 2006, month: 1, day: 2 })).status, 403, '21 tomorrow');
    assert.deepEqual(twilio.codes, []);
    assert.equal((await start({ year: 2006, month: 1, day: 1 })).status, 200, '21 today');
    await ask(ana, { action: 'confirm', code: '123456' });
    const saved = await records.read(personKey(ana));
    assert.ok(saved.adultAt);
    assert.doesNotMatch(JSON.stringify(saved), /birth|2006/);
    await ask(ana, { action: 'off' });
    assert.equal((await ask(ana, { action: 'on', consent: true })).status, 400);
    // Someone who signed up before there was an age check gets no texts until they pass it.
    await records.change(personKey(ana), ({ adultAt, ...rest }) => ({ ...rest, on: true }));
    assert.equal((await textedPeople([ana], { records, ready: async () => 'MG1' })).size, 0);
    assert.equal((await ask(ana)).on, false);
});

test('codes are limited, and a number belongs to whoever proved it last', async context => {
    quiet(context);
    const records = store(), twilio = twilioWorld(), clock = { now: Date.now() }, ask = signup(records, twilio, clock);
    await join(ask, ana);
    await join(ask, gus);
    assert.deepEqual([(await ask(ana)).phone, (await ask(gus)).on], [null, true]);
    assert.equal((await records.read(numberKey(phone))).userId, gus);
    for (let i = 0; i < 3; i++) assert.equal((await ask(zed, { action: 'start', phone, birthDate: adult, consent: true })).status, 200);
    assert.equal((await ask(zed, { action: 'start', phone, birthDate: adult, consent: true })).status, 429);
    clock.now += 3600001;
    assert.equal((await ask(zed, { action: 'start', phone, birthDate: adult, consent: true })).status, 200);
    assert.equal((await ask(gus, { action: 'off' })).on, false);
    assert.equal((await ask(gus, { action: 'on', birthDate: adult })).status, 400, 'turning texts on again needs consent again');
    assert.equal((await ask(gus, { action: 'on', birthDate: adult, consent: true })).on, true);
    assert.equal((await ask(gus, { action: 'remove' })).phone, null);
    assert.equal(await records.read(numberKey(phone)), null);
});

test('nobody is moved from email to texts before the carriers approve them', async context => {
    quiet(context);
    for (const world of [{ status: 'FAILED' }, { pool: [] }]) {
        const records = store(), twilio = twilioWorld(world), ask = signup(records, twilio);
        const state = await join(ask, ana);
        assert.deepEqual([state.on, state.approved, twilio.texts.length], [true, false, 0]);
        assert.equal((await textedPeople([ana], { records, ready: options => textsReady({ ...options, call: twilio.call }) })).size, 0);
    }
    // Once approved it starts by itself, and the first text says what this is.
    const records = store(), now = Date.now();
    await join(signup(records, twilioWorld({ status: 'IN_PROGRESS' })), ana);
    const approved = twilioWorld();
    assert.equal(await textsReady({ records, call: approved.call, now }), null, 'not asked again at once');
    assert.equal(await textsReady({ records, call: approved.call, now: now + 700000 }), 'MG1');
    await textAboutChat(ana, { chat: rootA, planId: planA, planName: 'Picnic', messageId: rootA, sender: 'Gus', text: 'What time?' }, { service: 'MG1', records, call: approved.call });
    assert.deepEqual(approved.texts.map(text => text.Body.split('\n')[0]), [WELCOME, 'WTFun [1] Picnic']);
    const down = { records: store(), call: async () => { throw new Error('down'); } };
    assert.equal(await textsReady(down), null);
});

const message = (id, fields, age = 0) => ({ id, createdTime: new Date(Date.now() - age).toISOString(), fields: { SessionID: [planA], ...fields } });

test('after moving to another Twilio account, nothing remembered from the old one is used', async context => {
    quiet(context);
    const old = process.env.TWILIO_ACCOUNT_SID;
    context.after(() => { process.env.TWILIO_ACCOUNT_SID = old; });
    const records = store(), now = Date.now(), approved = twilioWorld();
    assert.equal(await textsReady({ records, call: approved.call, now }), 'MG1');
    await records.change('verify', () => ({ sid: 'VAold', account: old }));
    process.env.TWILIO_ACCOUNT_SID = 'AC2';
    assert.equal(await textsReady({ records, call: twilioWorld({ status: 'IN_PROGRESS' }).call, now: now + 1000 }), null, 'asked again at once');
    const twilio = twilioWorld(), ask = signup(records, twilio);
    assert.equal((await ask(ana, { action: 'start', phone: '(206) 555-0111', birthDate: { year: '1990', month: '1', day: '2' }, consent: true })).status, 200);
    const { sid, account } = await records.read('verify');
    assert.ok(sid && sid !== 'VAold');
    assert.equal(account, 'AC2');
});

test('texts go to the people who chose them and may read the message', async context => {
    const all = { [rootA]: message(rootA, { Content: '[PLAN_COMMENT:item:x] What time?', SenderID: gus, SenderName: 'Gus' }), [replyA]: message(replyA, { Content: '6?', SenderID: zed, SenderName: 'Zed', ParentMessageID: rootA }),
        recOld: message('recOld', { Content: 'Old', SenderID: gus }, 3600000) };
    const load = async path => {
        if (path.startsWith('Sessions/')) return { id: planA, fields: { Name: 'Picnic', Collaborators: [ana, gus, zed] } };
        if (path.startsWith('Messages?')) return { records: path.includes(rootA) ? [all[replyA]] : [] };
        return all[path.split('/')[1]] || null;
    };
    const run = async (recordId, { reply, on = [ana, gus, zed], guestIds = [], shared = [] } = {}) => {
        const told = [];
        await textChatMessage({ recordId, reply, guests: { guestCanSeeMessage, readGuestIds: async () => guestIds, readSharedIds: async () => new Set(shared) } },
            { load, texted: async ids => new Set(ids.filter(id => on.includes(id))), ready: async () => 'MG1', tell: async (id, details) => { told.push([id, details]); return true; } });
        return told;
    };
    const first = await run(rootA);
    assert.deepEqual(first.map(([id]) => id), [ana, zed], 'not the one who wrote it');
    assert.deepEqual([first[0][1].text, first[0][1].chat], ['What time?', rootA]);
    assert.deepEqual((await run(rootA, { on: [zed] })).map(([id]) => id), [zed]);
    assert.deepEqual((await run(rootA, { guestIds: [zed] })).map(([id]) => id), [ana], 'a guest hears only what is shared');
    assert.deepEqual((await run(rootA, { guestIds: [zed], shared: [rootA] })).map(([id]) => id), [ana, zed]);
    const answer = await run(replyA, { reply: true });
    assert.deepEqual(answer.map(([id]) => id), [gus], 'a reply is for the people in that chat');
    assert.equal(answer[0][1].chat, rootA);
    assert.deepEqual(await run('recOld'), []);
});

test('each chat keeps its number, and a day has a limit', async context => {
    quiet(context);
    const records = store(), twilio = twilioWorld(), now = Date.parse('2027-02-01T12:00:00Z');
    await join(signup(records, twilio), ana);
    twilio.texts.length = 0;
    const tell = (chat, messageId, text = 'Hi', at = now) => textAboutChat(ana, { chat, planId: planA, planName: 'Picnic', messageId, sender: 'Gus', text }, { service: 'MG1', records, call: twilio.call, now: at });
    await tell(rootA, 'm1', 'It’s “on”');
    await tell(rootA, 'm1', 'again');
    assert.equal(twilio.texts.length, 1, 'the same message is texted once');
    await tell(rootB, 'm2');
    await tell(rootA, 'm3');
    assert.match(twilio.texts[0].Body, /^WTFun \[1\] Picnic\nGus: It's "on"\nReply to answer\. https:\/\/whatthefun\.wtf\/\?session=recPlanA/);
    assert.match(twilio.texts[1].Body, /^WTFun \[2\] Picnic\nGus: Hi\nReply "2: your answer"/);
    assert.match(twilio.texts[2].Body, /^WTFun \[1\] Picnic\nGus: Hi\nReply "1: your answer"$/);
    await tell(rootA, 'm4', 'x'.repeat(2000));
    assert.ok(twilio.texts[3].Body.length < 500);
    for (let i = 5; i < 60; i++) await tell(rootA, `m${i}`);
    assert.equal(twilio.texts.length, 40);
    assert.match(twilio.texts[39].Body, /last text today/);
    assert.equal(await tell(rootA, 'next', 'Hi', now + 86400000), true);
    await textAboutChat(ana, { chat: rootA, planId: planA, messageId: 'z', text: 'Hi' }, { service: 'MG1', records, call: twilioWorld({ sendFails: 21610 }).call, now: now + 86400000 });
    assert.equal((await records.read(personKey(ana))).on, false, 'Twilio says this person had replied STOP');
});

async function inbox(context, chats = [[rootA, planA]], world = {}) {
    quiet(context);
    const records = store(), twilio = twilioWorld(world), posts = [];
    await join(signup(records, twilio), ana);
    for (const [chat, planId] of chats) await textAboutChat(ana, { chat, planId, planName: planId === planA ? 'Picnic' : 'Gala', messageId: chat, sender: 'Gus', text: 'What time?' }, { service: 'MG1', records, call: twilio.call });
    const control = { why: undefined, fail: false };
    const handle = createTextRepliesHandler({ records, load: async path => ({ id: path.split('/')[1], fields: { Name: 'Ana' } }), post: async details => { if (control.fail) throw new Error('down'); posts.push(details); return { planId: planA, why: control.why }; } });
    let count = 0;
    const text = async (Body, { From = phone, signature, ...more } = {}) => {
        const params = { From, Body, MessageSid: `SM${++count}`, NumMedia: '0', ...more };
        const signed = createHmac('sha1', 'twilio-token').update(url + Object.keys(params).sort().map(key => key + params[key]).join('')).digest('base64');
        const response = await handle(new Request(url, { method: 'POST', headers: { 'x-twilio-signature': signature ?? signed, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) }));
        const body = await response.text();
        return { status: response.status, said: body.match(/<Message>([\s\S]*)<\/Message>/)?.[1] || '' };
    };
    return { records, twilio, posts, text, control, said: () => posts.map(({ messageId, text: words }) => [messageId, words]) };
}

test('an answer is posted in the only recent chat, as the person whose number it is', async context => {
    const { posts, text, said } = await inbox(context);
    assert.deepEqual(await text('6pm works'), { status: 200, said: '' });
    await text('1: bring a cake');
    await text('2 of us are coming');
    assert.deepEqual(said(), [[rootA, '6pm works'], [rootA, 'bring a cake'], [rootA, '2 of us are coming']]);
    assert.equal(posts[0].user.id, ana);
    assert.notEqual(posts[0].operation, posts[1].operation);
    assert.equal((await text('hi', { signature: 'bm90IHR3aWxpbw==' })).status, 403);
    assert.equal((await text('hi', { signature: '' })).status, 403);
    assert.deepEqual(await text('hi', { From: '+12065559999' }), { status: 200, said: '' });
    assert.equal(posts.length, 3);
});

test('texts have links only when the approved campaign says so', async context => {
    for (const links of [false, undefined, null]) {
        const { records, twilio, text, control } = await inbox(context, [[rootA, planA]], { links: links ?? null });
        const said = [];
        await textAboutChat(ana, { chat: rootB, planId: planB, planName: 'Trip to lake.com', messageId: 'm9', sender: 'Gus', text: `See https://a.test/x?y=1, www.b.test or maps.app/q. Mail gus@mail.com at 6.30, ok.Then ${'x'.repeat(400)}` }, { service: 'MG1', records, call: twilio.call });
        control.why = 'gone';
        said.push((await text('1: hi\n2: yes', { NumMedia: '1' })).said, (await text('', { NumMedia: '1' })).said, (await text('see b.com')).said);
        const all = [...twilio.texts.map(each => each.Body), ...said].join('\n');
        assert.doesNotMatch(all, /https?:|www\.|session=|lake\.com|maps\.app|whatthefun\.wtf/i);
        assert.match(all, /See \(link in the plan\) \(link in the plan\) or \(link in the plan\) Mail gus@mail\.com at 6\.30, ok\.Then/);
        assert.match(all, /Add them on the WTFun website/);
    }
});

test('a thumbs-up on one of our texts is not posted as an answer', async context => {
    const { text, posts } = await inbox(context);
    for (const body of ['Liked “WTFun [1] Picnic\nGus: What time?”', 'Laughed at "WTFun [1] Picnic"', 'Reacted 👍🏽 to “WTFun [1] Picnic”', '\u200a👍\u200a to “\u200aWTFun [1] Picnic\u200a”', 'Removed a heart from “WTFun [1] Picnic”']) assert.deepEqual(await text(body), { status: 200, said: '' }, body);
    assert.equal(posts.length, 0);
    for (const body of ['Liked "Jaws" more', '👍', 'Going to “WTFun” night? Loved it']) await text(body);
    assert.equal(posts.length, 3, 'real answers still are');
});

test('with several chats the number decides, and without one we ask instead of guessing', async context => {
    const { text, said } = await inbox(context, [[rootA, planA], [rootB, planB]]);
    await text('2: yes\n1: 6pm');
    assert.deepEqual(said().sort(), [[rootA, '6pm'], [rootB, 'yes']].sort());
    const asked = await text('See you there');
    assert.match(asked.said, /Which chat is that for\?[\s\S]*\[1\] Picnic - Gus: What time\?\n\[2\] Gala/);
    assert.equal(said().length, 2);
    await text('and thanks');
    assert.match((await text('7')).said, /Which chat/);
    assert.equal((await text('2')).said, '');
    assert.deepEqual(said()[2], [rootB, 'See you there\nand thanks']);
    assert.match((await text('2')).said, /Which chat/, 'the kept answer is posted once');
});

test('STOP and START are noted, and everything that is not posted is explained', async context => {
    const { records, text, posts, control } = await inbox(context);
    const on = async () => (await records.read(personKey(ana))).on;
    assert.equal((await text('Stop')).said, '');
    assert.equal(await on(), false);
    await text('START');
    assert.equal(await on(), true);
    assert.equal((await text('HELP')).said, '');
    assert.equal(posts.length, 0);
    await text('yes');
    await text('stop by at 6');
    assert.equal(posts.length, 2, 'ordinary answers, not commands');
    assert.match((await text('', { NumMedia: '1' })).said, /Photos can't be added/);
    control.why = 'refused';
    assert.match((await text('hi')).said, /^\[1\] Not posted\. You can no longer reply/);
    control.fail = true;
    assert.match((await text('hi')).said, /send it again/);
});

test('an answer is announced by email and text, once', async context => {
    quiet(context);
    const records = store(), announced = [], waited = [];
    const post = createChatReply({ records, now: Date.now, load: async path => path.startsWith('Messages/') ? message(path.slice(9), { Content: 'x', SenderID: gus }) : null,
        savePlan: async () => Response.json({ records: [{ id: 'recNew' }] }), signal: async id => { announced.push(id); }, notify: async id => { announced.push(id); } });
    const details = { messageId: rootA, text: 'Yes', operation: 'a'.repeat(64), user: { id: ana, fields: { Name: 'Ana' } }, origin: 'https://site.test', later: work => waited.push(work) };
    await post(details); await post(details);
    await Promise.all(waited);
    assert.deepEqual([announced, waited.length], [[planA, 'recNew'], 1]);
});

test('people who get texts are left out of the daily digest', async context => {
    quiet(context);
    context.mock.method(globalThis, 'fetch', async address => Response.json({ records: new URL(address).pathname.endsWith('/Users') ? [ana, gus].map(id => ({ id, fields: { Email: `${id}@mail.test` } }))
        : new URL(address).pathname.endsWith('/Messages') ? [message(rootA, { Content: 'Hi', SenderID: zed }, 1000)] : [{ id: planA, fields: { Name: 'Picnic', Collaborators: [ana, gus] } }] }));
    const run = async texted => { const sent = []; await sendDailyDigests({ guests: { guestCanSeeMessage, readGuestIds: async () => [], readSharedIds: async () => new Set() }, messageText: value => value, send: async mail => { sent.push(mail.to); }, baseUrl: 'https://site.test', records: store(), texted }); return sent; };
    assert.deepEqual(await run(async () => new Set([ana])), [`${gus}@mail.test`]);
    assert.equal((await run(async () => { throw new Error('down'); })).length, 2, 'if that is unknown, everyone is emailed');
});

test('the public pages and the Twilio wording name the same organization', () => {
    for (const file of ['text-updates.html', 'terms-of-service.html', 'privacy-policy.html', 'TEXTING_SETUP.md']) assert.match(fs.readFileSync(file, 'utf8'), /run by UMW Community Collaborative, a 501\(c\)\(7\) non-profit also known as Union Machine Works/, file);
});

test('the sign-up page shows the consent wording we keep, unticked', () => {
    const page = fs.readFileSync('text-updates.html', 'utf8');
    assert.ok(page.includes(`<label for="consent">${CONSENT}</label>`));
    assert.match(page, /<input type="checkbox" id="consent">/);
    for (const file of ['TEXTING_SETUP.md']) assert.ok(fs.readFileSync(file, 'utf8').includes(CONSENT) && fs.readFileSync(file, 'utf8').includes(WELCOME));
});

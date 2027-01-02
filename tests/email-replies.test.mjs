// Answering chats by email: who may, what is posted, where it lands, and what happens when it's unclear.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createEmailRepliesHandler } from '../netlify/functions/email-replies.mjs';
import { handlePlanWrite } from '../netlify/functions/plan-write.mjs';
import { readReplyAddress, repliesReady, replyAddress, newDigestId, REPLY_MARKER } from '../netlify/functions/utils/reply-address.mjs';
import { numberedAnswers, replyText } from '../netlify/functions/utils/reply-text.mjs';
import { sendDailyDigests } from '../netlify/functions/utils/daily-digest.mjs';
import { readUpdatesToken } from '../netlify/functions/utils/email-updates.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { guestCanSeeMessage } from '../netlify/functions/utils/plan-guests.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

const { messageText } = createRequire(import.meta.url)('../netlify/functions/utils/message-text.js');
process.env.JWT_SECRET = 'test-secret';
process.env.EMAIL_REPLY_KEY = 'inbound-key';
const planId = 'recPlan1111111111', storeId = 'recStore111111111', ana = 'recAna11111111111', gus = 'recGus11111111111', zed = 'recZed11111111111';
const root = 'recRoot1111111111', nested = 'recNested11111111', secret = 'recSecret11111111', second = 'recSecond11111111', gone = 'recGone1111111111';
const inbound = 'https://site.test/api/email-replies?key=inbound-key';

function world(context, { storeEmail = '', users = {} } = {}) {
    for (const method of ['log', 'warn', 'error']) context.mock.method(console, method, () => {});
    const people = { [ana]: { Name: 'Ana', Email: 'Ana@Mail.test' }, [gus]: { Name: 'Gus', Email: 'gus@mail.test' }, ...users };
    const plan = { id: planId, fields: { Name: 'Picnic', Collaborators: [ana, gus], Stores: [storeId], 'Items with Variations': JSON.stringify({ planActivity: { createdBy: ana } }) } };
    const messages = {
        [root]: { Content: 'What time?', SenderID: gus }, [nested]: { Content: '6?', SenderID: gus, ParentMessageID: root },
        [secret]: { Content: 'Surprise', SenderID: ana }, [second]: { Content: 'Food?', SenderID: gus }, [gone]: { Content: 'x', SenderID: gus, IsDeleted: true }
    };
    for (const fields of Object.values(messages)) fields.SessionID = [planId];
    const posted = [], read = [], mails = [], announced = [], operations = new Map();
    const query = async (sql, params = []) => {
        if (sql.includes('SELECT * FROM plan_replay_operations')) return { rows: operations.has(params[0]) ? [operations.get(params[0])] : [] };
        if (sql.includes('INSERT INTO plan_replay_operations')) operations.set(params[0], { fingerprint: params[1], outcome: 'pending' });
        if (sql.includes("outcome = 'committed'")) Object.assign(operations.get(params[0]), { outcome: 'committed', response_status: params[2], response_body: JSON.parse(params[3]) });
        if (sql.includes('json_agg')) return { rows: [{ guests: [{ user_id: gus, added_at: '2026-12-01T00:00:00Z', locked_at: null }], shares: [] }] };
        if (sql.includes('SELECT 1 FROM plan_replay_events')) return { rows: [{}] };
        if (sql.includes('SELECT record_id FROM plan_guest_shares')) return { rows: [{ record_id: root }, { record_id: second }] };
        if (sql.includes('FROM plan_guests WHERE user_id')) return { rows: params[0] === gus ? [{ plan_id: planId, added_at: '2026-12-01T00:00:00Z', locked_at: null }] : [] };
        return { rows: [] };
    };
    const pool = { query, connect: async () => ({ query, release() {} }) };
    const load = async path => {
        const [table, id] = path.split('/');
        const fields = { Users: people, Messages: messages, Stores: { [storeId]: {} } }[table]?.[id];
        return table === 'Sessions' ? plan : fields ? { id, createdTime: new Date().toISOString(), fields } : null;
    };
    const control = { failSave: 0 };
    context.mock.method(globalThis, 'fetch', async (url, options = {}) => {
        const [table, id] = new URL(url).pathname.split('/').slice(3);
        if (table === 'Collaborator_Permissions') return Response.json({ records: [] });
        if (options.method === 'POST') {
            const { fields } = JSON.parse(options.body).records[0];
            posted.push(fields);
            return Response.json({ records: [{ id: `recNew${String(posted.length).padStart(11, '0')}`, fields }] });
        }
        const found = await load(`${table}/${id}`);
        return found ? Response.json(found) : Response.json({}, { status: 404 });
    });
    const records = sharedRecords('email-replies', memoryBlobs());
    const handler = createEmailRepliesHandler({ records, load, storeSettings: async () => ({ name: 'Fun Shop', defaultChatEmail: storeEmail }),
        findUser: async email => { const [id, fields] = Object.entries(people).find(([, one]) => one.Email.toLowerCase() === email) || []; return id ? { id, fields } : null; },
        savePlan: async (request, _, options) => control.failSave-- > 0 ? Response.json({}, { status: 503 }) : handlePlanWrite(request, pool, options),
        read: async (...about) => { read.push(about); }, signal: async id => { announced.push(id); }, notify: async id => { announced.push(id); }, send: async mail => { mails.push(mail); } });
    const mail = async (to, text, { from = 'Ana <ana@mail.test>', url = inbound, messageId = '<one@mail.test>', headers = '', ...fields } = {}) => {
        const form = new FormData();
        const sender = from.match(/[^<\s]+@[^>\s]+/)?.[0] || '';
        for (const [name, value] of Object.entries({ headers: `Message-ID: ${messageId}\n${headers}`, from, to, text, envelope: JSON.stringify({ to: [to], from: sender }), SPF: 'pass', dkim: 'none', charsets: '{}', ...fields })) form.append(name, value);
        const response = await handler(new Request(url, { method: 'POST', body: form }));
        return { status: response.status, outcome: (await response.json()).outcome };
    };
    return { mail, posted, read, mails, announced, records, messages, control, handler, people };
}
const toAna = id => replyAddress('m', { userId: ana, id });

test('an address survives capitals being changed, and can’t be altered or made up', () => {
    for (const id of ['recZzZzZzZzZzZzZz', 'rec00000000000001', root]) {
        const address = replyAddress('m', { userId: ana, id });
        assert.ok(address.split('@')[0].length <= 64, 'mail allows 64 characters before the @');
        assert.deepEqual(readReplyAddress(address.toUpperCase()), { kind: 'm', userId: ana, id, expired: false });
    }
    const address = toAna(root);
    assert.equal(readReplyAddress(address.replace('m-', 'd-')), null);
    assert.equal(readReplyAddress(address.replace(/^m-./, match => `m-${match.at(-1) === 'b' ? 'c' : 'b'}`)), null);
    assert.equal(readReplyAddress(address.replace('reply.', 'evil.')), null);
    assert.equal(readReplyAddress('info@reply.whatthefun.wtf'), null);
    assert.equal(readReplyAddress(replyAddress('m', { userId: ana, id: root }, Date.now() - 91 * 86400000)).expired, true);
    assert.equal(replyAddress('m', { userId: ana, id: 'recShort' }), null);
});

test('only the person’s own words are kept', () => {
    const quote = `\n\n> ${REPLY_MARKER}\n> Hi Ana,\n> Gus wrote things\n`;
    const cases = {
        gmail: `Yes, 6pm works\n\nOn Fri, Jan 1, 2027 at 3:00 PM Fun Shop on WhatTheFun <\ninfo@whatthefun.wtf> wrote:${quote}`,
        apple: `Yes, 6pm works\n\nSent from my iPhone\n\n> On Jan 1, 2027, at 3:00 PM, WhatTheFun <info@whatthefun.wtf> wrote:\n> \n> ${REPLY_MARKER}`,
        outlook: `Yes, 6pm works\n\n________________________________\nFrom: WhatTheFun <info@whatthefun.wtf>\nSent: Friday, January 1, 2027 3:00 PM\nTo: Ana\nSubject: New Message\n\n${REPLY_MARKER}\nHi Ana`,
        german: `Yes, 6pm works\n\nAm Fr., 1. Jan. 2027 um 15:00 Uhr schrieb WhatTheFun <info@whatthefun.wtf>:${quote}`,
        signature: `Yes, 6pm works\n\n-- \nAna Diaz\nExample Inc${quote}`,
        below: `On Fri, Jan 1, 2027 WhatTheFun <info@whatthefun.wtf> wrote:${quote}\nYes, 6pm works\n`
    };
    for (const [name, text] of Object.entries(cases)) assert.equal(replyText({ text }), 'Yes, 6pm works', name);
    assert.equal(replyText({ html: '<style>p{}</style><p>Yes &amp; no</p><p>Bye&#33;</p><div class="gmail_quote">On x wrote <blockquote>old</blockquote></div>' }), 'Yes & no\nBye!');
    assert.equal(replyText({ text: quote }), '');
    assert.equal(replyText({ text: 'Let us meet on the north side of the park, next to the big old fountain\nthat Gus likes. Then lunch.\n\n- bread\n- cheese' }),
        'Let us meet on the north side of the park, next to the big old fountain that Gus likes. Then lunch.\n\n- bread\n- cheese');
    assert.equal(replyText({ text: 'On Friday I can come.\nFrom: the station I walk' }), 'On Friday I can come.\nFrom: the station I walk');
    assert.doesNotMatch(replyText({ text: `ok ${toAna(root)}` }), /@/);
});

test('numbers choose a chat only when that is certain', () => {
    const numbers = (text, count = 5) => numberedAnswers(text, count).answers.map(({ number, text: answer }) => [number, answer]);
    assert.deepEqual(numbers('Hi!\n1: Yes, 6pm works\nand bring water\n\n2) Let’s skip it\n#3 ok\n4 Sure'), [[1, 'Yes, 6pm works\nand bring water'], [2, 'Let’s skip it'], [3, 'ok'], [4, 'Sure']]);
    assert.deepEqual(numbers('1: 6pm\n2. 12 people'), [[1, '6pm'], [2, '12 people']]);
    for (const text of ['3 of us can’t make it', '2 pizzas\n3 salads', '10:30 works', '1.5 hours', '2-3 people', '2 - 3 people', 'Yes!', '9: far']) assert.deepEqual(numbers(text), [], text);
    assert.deepEqual(numbers('1: my list\n1. eggs\n2. milk'), [], 'the same number twice');
    assert.deepEqual(numberedAnswers('See you there\n1: Yes\n8: what?', 2), { answers: [{ number: 1, text: 'Yes' }], left: 'See you there\n8: what?' });
});

test('a reply is posted in the chat it answers, as that person, once', async context => {
    const { mail, posted, mails, announced } = world(context);
    assert.deepEqual(await mail(toAna(nested), 'Yes, 6pm works'), { status: 200, outcome: 'posted' });
    assert.deepEqual(posted, [{ SessionID: [planId], ParentMessageID: root, Content: 'Yes, 6pm works', SenderID: ana, SenderName: 'Ana' }]);
    assert.deepEqual(announced, [planId, 'recNew00000000001']);
    // SendGrid delivering it again changes nothing; a second email with the same words is a second reply.
    assert.equal((await mail(toAna(nested), 'Yes, 6pm works')).outcome, 'posted');
    assert.deepEqual([posted.length, announced.length], [1, 2]);
    await mail(toAna(nested), 'Yes, 6pm works', { messageId: '<two@mail.test>' });
    assert.equal(posted.length, 2);
    assert.equal(mails.length, 0);
});

test('a reply from someone else, or that could be forged, is not posted and its words are not passed on', async context => {
    const { mail, posted, mails } = world(context);
    const attempts = [
        [{ from: 'Zed <zed@evil.test>' }, 'sender'], [{ from: '"ana@mail.test" <zed@evil.test>' }, 'sender'],
        [{ SPF: 'fail' }, 'unproven'], [{ envelope: JSON.stringify({ to: [toAna(root)], from: 'x@evil.test' }) }, 'unproven'], [{ SPF: 'none', dkim: '{@evil.test : pass}' }, 'unproven']
    ];
    for (const [fields, outcome] of attempts) assert.equal((await mail(toAna(root), 'Click my link', fields)).outcome, outcome);
    assert.equal(posted.length, 0);
    assert.equal(mails.length, attempts.length);
    for (const message of mails) { assert.equal(message.to, 'ana@mail.test'); assert.doesNotMatch(message.text + message.html, /Click my link/); }
    // Signed by the sender's own domain is enough, whatever route it took.
    assert.equal((await mail(toAna(root), 'Hi', { SPF: 'softfail', dkim: '{@mail.test : pass}' })).outcome, 'posted');
});

test('only SendGrid, with the key, can deliver; emails ask for replies only after it has', async context => {
    const { mail, posted, records } = world(context);
    for (const url of ['https://site.test/api/email-replies', 'https://site.test/api/email-replies?key=wrong']) assert.equal((await mail(toAna(root), 'Hi', { url })).status, 401);
    assert.equal(await repliesReady(records), false);
    assert.equal((await mail('test@reply.whatthefun.wtf', 'testing')).outcome, 'unknown-address');
    assert.equal(await repliesReady(records), true);
    assert.equal(posted.length, 0);
});

test('automatic mail is neither posted nor answered', async context => {
    const { mail, posted, mails } = world(context);
    for (const fields of [{ headers: 'Auto-Submitted: auto-replied' }, { headers: 'Precedence: bulk' }, { envelope: JSON.stringify({ to: [toAna(root)], from: '' }) }]) assert.equal((await mail(toAna(root), 'Out of office', fields)).outcome, 'automatic');
    assert.deepEqual([posted.length, mails.length], [0, 0]);
    assert.equal((await mail(toAna(root), 'Here', { headers: 'Auto-Submitted: no' })).outcome, 'posted');
});

test('guests answer only what is shared with them; what can’t be posted is given back with the reason', async context => {
    const { mail, posted, mails } = world(context);
    const from = 'gus@mail.test', toGus = id => replyAddress('m', { userId: gus, id });
    assert.equal((await mail(toGus(root), 'Great', { from })).outcome, 'posted');
    assert.equal((await mail(toGus(secret), 'What surprise?', { from })).outcome, 'refused');
    assert.match(mails[0].text, /What surprise\?/);
    assert.equal((await mail(toAna(gone), 'Hello')).outcome, 'gone');
    assert.equal((await mail(toAna(root), '', { attachments: '1', 'attachment-info': '{"attachment1":{"filename":"a.jpg"}}' })).outcome, 'attachment');
    assert.equal((await mail(toAna(root), 'x'.repeat(10001))).outcome, 'long');
    assert.equal(posted.length, 1);
    assert.equal((await mail(toAna(root), 'See photo', { messageId: '<p@mail.test>', attachments: '1', 'attachment-info': '{"attachment1":{"filename":"a.jpg"}}' })).outcome, 'posted');
    assert.match(mails.at(-1).subject, /^Part of/);
});

test('when saving fails for a moment, SendGrid is asked to try again and nobody is told it failed', async context => {
    const { mail, posted, mails, control } = world(context);
    control.failSave = 1;
    assert.deepEqual(await mail(toAna(root), 'Hi'), { status: 503, outcome: 'retry' });
    assert.equal((await mail(toAna(root), 'Hi')).outcome, 'posted');
    assert.deepEqual([posted.length, mails.length], [1, 0]);
});

test('a store’s default chat email answers as its team, or as its account when it has one', async context => {
    const to = replyAddress('s', { id: secret });
    const team = world(context, { storeEmail: 'team@shop.test' });
    assert.equal((await team.mail(to, 'We can', { from: 'team@shop.test' })).outcome, 'posted');
    assert.deepEqual([team.posted[0].SenderID, team.posted[0].SenderName], [`store-team-${storeId}`, 'Fun Shop team']);
    assert.equal((await team.mail(to, 'We can', { from: 'ana@mail.test' })).outcome, 'sender');
    const account = world(context, { storeEmail: 'zed@shop.test', users: { [zed]: { Name: 'Zed', Email: 'zed@shop.test' } } });
    assert.equal((await account.mail(to, 'We can', { from: 'zed@shop.test' })).outcome, 'posted');
    assert.deepEqual([account.posted[0].SenderID, account.posted[0].SenderName], [zed, 'Zed']);
});

test('text in an older character set is read as it was written', async context => {
    const { handler, posted } = world(context);
    const part = (name, value) => Buffer.concat([Buffer.from(`--b\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n`), Buffer.from(value, 'latin1'), Buffer.from('\r\n')]);
    const body = Buffer.concat([...Object.entries({ headers: 'Message-ID: <l@x>', from: 'ana@mail.test', text: 'Café à 6', envelope: JSON.stringify({ to: [toAna(root)], from: 'ana@mail.test' }), SPF: 'pass', charsets: '{"text":"iso-8859-1"}' }).map(([name, value]) => part(name, value)), Buffer.from('--b--\r\n')]);
    await handler(new Request(inbound, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=b' }, body }));
    assert.equal(posted[0].Content, 'Café à 6');
});

test('one answer to a digest reaches several chats, and nothing is guessed', async context => {
    const { mail, posted, read, mails, records } = world(context);
    const id = newDigestId(), to = replyAddress('d', { userId: ana, id });
    await records.change(`digest/${id}`, () => ({ userId: ana, at: '2027-01-02T09:00:00.000Z', messages: [nested, second] }));
    assert.equal((await mail(to, '1: 6pm\n2: Sandwiches')).outcome, 'posted');
    assert.deepEqual(posted.map(({ ParentMessageID, Content }) => [ParentMessageID, Content]), [[root, '6pm'], [second, 'Sandwiches']]);
    assert.deepEqual(read, [root, second].map(chat => [ana, planId, { id: chat, at: '2027-01-02T09:00:00.000Z' }]), 'answered from the digest: read up to when it was sent');
    assert.equal((await mail(to, 'Yes!', { messageId: '<b@x>' })).outcome, 'numbers');
    assert.match(mails[0].text, /Yes!/);
    await mail(to, 'By the way, I moved\n2: Pizza', { messageId: '<c@x>' });
    assert.equal(posted.length, 3);
    assert.match(mails[1].text, /By the way, I moved/);
    await records.change(`digest/${id}`, () => ({ userId: ana, messages: [second] }));
    assert.equal((await mail(to, 'Just soup', { messageId: '<d@x>' })).outcome, 'posted');
    assert.equal(posted.at(-1).Content, 'Just soup');
});

test('the digest lists everything new, keeps private chats from guests, and is sent once', async context => {
    const now = Date.parse('2027-01-02T09:00:00Z'), at = hours => new Date(now - hours * 3600000).toISOString();
    const long = 'Meet at the gate. '.repeat(20).trim();
    const chat = (id, hours, SenderID, Content, more) => ({ id, createdTime: at(hours), fields: { SenderID, SenderName: 'Gus <b>', Content, SessionID: [planId], ...more } });
    const all = [chat(second, 2, zed, `[PLAN_COMMENT:item:x] ${long}`), chat(secret, 3, zed, 'Surprise party'), chat(root, 5, ana, 'Mine'), chat(nested, 30, zed, 'Old'), chat(gone, 1, zed, 'Taken back', { IsDeleted: true })];
    const formulas = [];
    context.mock.method(globalThis, 'fetch', async url => {
        const { pathname, searchParams } = new URL(url);
        formulas.push(searchParams.get('filterByFormula'));
        assert.equal(searchParams.getAll('fields[]').includes('LastDigestSentAt'), false);
        return Response.json({ records: pathname.endsWith('/Users') ? [{ id: ana, fields: { Email: 'ana@mail.test' } }, { id: gus, fields: { Email: 'gus@mail.test', NotificationFrequency: 'Digest' } }]
            : pathname.endsWith('/Messages') ? all : [{ id: planId, fields: { Name: 'Picnic', Collaborators: [ana, gus] } }] });
    });
    const records = sharedRecords('email-replies', memoryBlobs());
    await records.change('ready', () => ({ at: at(1) }));
    const sent = [];
    const run = when => sendDailyDigests({ guests: { guestCanSeeMessage, readGuestIds: async () => [gus], readSharedIds: async () => new Set([second]) }, messageText, send: async mail => { sent.push(mail); }, baseUrl: 'https://site.test', records, now: when });
    assert.deepEqual(await run(now), { users: 2, sent: 2, failed: 0 });
    const [toHer, toHim] = sent;
    assert.ok(toHer.text.includes(long) && toHer.html.includes('Gus &lt;b&gt;'));
    assert.match(toHer.text, /\[1\] .*Surprise party\n\[2\] .*Meet at/);
    assert.doesNotMatch(toHer.text, /Mine|Old|Taken back|PLAN_COMMENT/);
    assert.doesNotMatch(toHim.text, /Surprise/);
    const address = readReplyAddress(toHer.replyTo.email, now);
    assert.deepEqual([address.kind, address.userId, (await records.read(`digest/${address.id}`)).messages], ['d', ana, [secret, second]]);
    assert.equal(readReplyAddress(toHer.html.match(/mailto:([^?]+)/)[1], now).id, secret);
    assert.match(toHer.text, /You get a daily summary/, 'people who never chose get it');
    assert.match(toHim.text, /You get a daily summary/);
    assert.equal(readUpdatesToken(new URL(toHer.headers['List-Unsubscribe'].slice(1, -1)).searchParams.get('t')), ana);
    assert.ok(formulas.some(formula => formula.includes('CREATED_TIME()')));
    await run(now + 60000);
    assert.equal(sent.length, 2, 'nothing new since');
});

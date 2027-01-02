// What counts as read, on every device: seen, marked, or answered; and what the digest leaves out because of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answeredUntil, markChatsRead, markRead, markSeen, readUntil, seenUntil } from '../netlify/functions/utils/notification-settings.mjs';
import { createNotificationsHandler } from '../netlify/functions/notifications.mjs';
import { createUpdatesHandler } from '../netlify/functions/updates.mjs';
import { sendDailyDigests } from '../netlify/functions/utils/daily-digest.mjs';
import { readSettings } from '../netlify/functions/utils/notification-settings.mjs';
import { guestCanSeeMessage } from '../netlify/functions/utils/plan-guests.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

process.env.JWT_SECRET = 'test-secret';
const id = name => `rec${name.padEnd(14, '1')}`;
const ana = id('Ana'), zed = id('Zed'), planA = id('PlanA'), planB = id('PlanB'), boats = id('Boats'), food = id('Food'), music = id('Music');
const fresh = () => sharedRecords('x', memoryBlobs());
const now = Date.parse('2027-01-10T09:00:00Z');
const at = hours => new Date(now - hours * 3600000).toISOString();
const note = (key, plan, SenderID, Content, hours, more) => ({ id: key, createdTime: at(hours), fields: { SenderID, SenderName: SenderID === ana ? 'Ana' : 'Zed', Content, SessionID: [plan], ...more } });

test('a chat is read up to a moment; never further than now, never back', async () => {
    const records = fresh(), read = () => records.read(`read/${ana}`);
    await markChatsRead(ana, planA, [{ id: boats, at: at(5) }, { id: food, at: at(-9) }], records, now);
    assert.deepEqual((await read()).chats, { [planA]: { [boats]: at(5), [food]: at(0) } });
    await markChatsRead(ana, planA, [{ id: boats, at: at(8) }], records, now);
    assert.equal(readUntil(await read(), planA, boats), now - 5 * 3600000);
    assert.equal(readUntil(await read(), planA), 0, 'the rest of the plan isn’t read');
    await markSeen(ana, planB, records, now);
    assert.deepEqual([readUntil(await read(), planB), seenUntil(await read(), planB)], [0, now]);
    // Everything up to what was listed: a chat read since then stays read, and what came since is new.
    await markRead(ana, null, at(4), records, now);
    assert.deepEqual(await read(), { all: at(4), plans: {}, seen: { [planB]: at(0) }, chats: { [planA]: { [food]: at(0) } } });
    await markRead(ana, planA, at(0), records, now);
    assert.deepEqual((await read()).chats, {});
    await markChatsRead(ana, planB, [{ id: music, at: at(1) }], records, now);
    await markChatsRead(ana, planB, [{ id: food, at: at(-800) }], records, now + 800 * 3600000);
    assert.deepEqual(Object.keys((await read()).chats[planB]), [food], 'old ones are not kept');
});

test('answering in the app is reading up to there; by email or text it isn’t by itself', () => {
    const messages = [note(boats, planA, zed, 'Boats?', 9), note(id('R1'), planA, ana, 'Yes', 6, { ParentMessageID: boats }), note(id('R2'), planA, ana, 'By email', 2, { ParentMessageID: boats })];
    const until = answeredUntil(messages, ana, { [id('R2')]: 'email' }, message => message.fields.ParentMessageID || message.id);
    assert.deepEqual([...until], [[boats, now - 6 * 3600000]]);
});

test('reading is saved for the person themselves and shown on their other devices', async () => {
    const records = fresh(), told = [];
    const handler = createNotificationsHandler({ records, authenticate: request => request.headers.has('x-user') ? { id: ana } : null, signal: async (...about) => { told.push(about); } });
    const post = async (body, headers = { 'x-user': '1' }) => (await handler(new Request('https://x.test/api/notifications', { method: 'POST', headers, body: JSON.stringify(body) }))).status;
    const seen = new Date(Date.now() - 1000).toISOString();
    assert.equal(await post({ read: { plan: planA, chats: [{ id: boats, at: seen }, { id: 'nonsense', at: seen }, { id: food, at: 'x' }] } }), 200);
    assert.deepEqual((await records.read(`read/${ana}`)).chats, { [planA]: { [boats]: seen } });
    assert.deepEqual(told, [[[ana], { read: { plan: planA, chats: [{ id: boats, at: seen }] } }]]);
    assert.deepEqual([await post({ read: { plan: 'x', chats: [{ id: boats, at: seen }] } }), await post({ read: { plan: planA, chats: 'x' } }), await post({ read: 'all' }, {})], [400, 400, 401]);
    assert.equal(await post({ seen: planA }), 200);
    assert.equal(await post({ read: 'all', at: seen }), 200);
    assert.equal((await records.read(`read/${ana}`)).all, seen);
    assert.equal(told.at(-1)[1].read.all, true);
});

test('Updates has chats not read anywhere, and with ?all=1 the others too', async () => {
    const records = fresh();
    const messages = [note(boats, planA, zed, 'Boats?', 9), note(food, planA, zed, 'Food?', 8), note(music, planA, zed, '@Ana music?', 7), note(id('M2'), planA, ana, 'Jazz', 6, { ParentMessageID: music }), note(id('F2'), planA, zed, 'Pizza then', 3, { ParentMessageID: food })];
    const handler = createUpdatesHandler({ authenticate: () => ({ id: ana, name: 'Ana' }), records, plans: async () => [{ id: planA, fields: { Name: 'Picnic', Collaborators: [ana, zed] } }],
        messages: async since => messages.filter(({ createdTime }) => Date.parse(createdTime) > since), messagesById: async () => [], role: async () => 'editor', shared: async () => new Set(),
        changes: async () => [{ plan_id: planA, actor_name: 'Zed', created_at: at(5), changes: [{ type: 'task', text: 'Created task “Cake”' }] }] }, () => now);
    const get = async query => (await handler(new Request(`https://x.test/api/updates${query || ''}`))).json();
    const chats = found => found.plans.flatMap(plan => plan.chats.map(chat => [chat.id, chat.count, !!chat.read]));
    assert.deepEqual(chats(await get()), [[food, 2, false], [boats, 1, false]], 'the one they answered is read');
    await markChatsRead(ana, planA, [{ id: food, at: at(8) }], records, now);
    const found = await get();
    assert.deepEqual(chats(found), [[food, 1, false], [boats, 1, false]]);
    assert.deepEqual([found.plans[0].chats[0].first, found.plans[0].chats[0].about, found.chats, found.forYou], [id('F2'), 'Food?', 2, 0]);
    assert.deepEqual((await get('?count=1')).plans, { [planA]: { [boats]: { at: at(9), since: new Date(now - 14 * 86400000).toISOString() }, [food]: { at: at(3), since: at(8) } } });
    const all = await get('?all=1');
    assert.deepEqual(chats(all), [[food, 1, false], [music, 0, true], [boats, 1, false]]);
    assert.deepEqual([all.chats, all.forYou, all.plans[0].chats[1].mentioned], [2, 0, true]);
    await markSeen(ana, planA, records, now);
    assert.deepEqual([(await get()).plans[0].changeCount, (await get()).chats], [0, 2], 'seeing the changes isn’t reading the chats');
});

test('the digest leaves out what was read or answered, and isn’t sent when that is everything', async context => {
    const settings = fresh(), records = fresh(), sent = [];
    const messages = [note(boats, planA, zed, 'Boats?', 9), note(food, planA, zed, 'Food?', 8), note(id('B2'), planA, zed, 'Two boats', 7, { ParentMessageID: boats }), note(music, planA, zed, 'Music?', 6), note(id('M2'), planA, ana, 'Jazz', 5, { ParentMessageID: music }),
        note(id('Old'), planA, zed, 'Who <drives> there?', 300), note(id('O2'), planA, zed, 'I can', 4, { ParentMessageID: id('Old') }), note(id('Ment'), planB, zed, '@Ana?', 3)];
    context.mock.method(globalThis, 'fetch', async url => {
        const { pathname } = new URL(url);
        if (pathname.endsWith(id('Old'))) return Response.json(messages[5]);
        return Response.json({ records: pathname.endsWith('/Messages') ? messages.filter(({ id: key }) => key !== id('Old')) : pathname.endsWith('/Sessions') ? [planA, planB].map(plan => ({ id: plan, fields: { Name: plan === planA ? 'Picnic' : 'Trip', Collaborators: [ana] } })) : [{ id: ana, fields: { Name: 'Ana', Email: 'ana@x.test' } }] });
    });
    const run = (notices = settings) => sendDailyDigests({ guests: { guestCanSeeMessage, readGuestIds: async () => [], readSharedIds: async () => new Set() }, messageText: text => text, send: async mail => { sent.push(mail); }, baseUrl: 'https://x.test', records, texted: async () => new Set(), settings: about => readSettings(about, settings), notices, now });
    await markChatsRead(ana, planA, [{ id: food, at: at(8) }], settings, now);
    await run();
    const [{ text, html, subject }] = sent;
    assert.match(subject, /3 new updates/);
    assert.match(text, /\nZed: Boats\?\nZed: Two boats\nIn “Who <drives> there\?”:\nZed: I can/, 'by chat');
    assert.doesNotMatch(text, /Food|Music|Jazz|@Ana/);
    assert.match(text, /2 messages you already read or answered were left out\. 1 message for you that we already sent is still unread in the app\./);
    assert.ok(html.includes('Who &lt;drives&gt; there?') && html.includes(`/?session=${planA}&amp;chat=all&amp;chatThread=${id('O2')}`));
    assert.equal(html.match(/chatThread=(\w+)/)[1], boats, 'opens where the new part starts');
    await records.change(`digest-sent/${ana}`, () => ({ at: at(20) }));
    await markRead(ana, planA, at(0), settings, now);
    await run();
    assert.equal(sent.length, 1, 'nothing left, so no email');
    context.mock.method(console, 'error', () => {});
    await run({ read: async () => { throw new Error('down'); } });
    assert.match(sent[1].subject, /4 new updates/, 'what was read isn’t known: better twice than never');
});

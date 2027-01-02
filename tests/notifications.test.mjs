// Who hears about what, when and how; whose choice counts; what others may see; and Updates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digestFor, mentionedIds, mentionsIn, resolveChoice, tellNow } from '../utils/notificationRules.mjs';
import { aimedAt, markVia, readSettings, saveAccountChoice, savePlanChoice } from '../netlify/functions/utils/notification-settings.mjs';
import { createNotificationsHandler } from '../netlify/functions/notifications.mjs';
import { createUpdatesHandler } from '../netlify/functions/updates.mjs';
import { sendDailyDigests } from '../netlify/functions/utils/daily-digest.mjs';
import { textChatMessage } from '../netlify/functions/utils/chat-texts.mjs';
import { guestCanSeeMessage } from '../netlify/functions/utils/plan-guests.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

process.env.JWT_SECRET = 'test-secret';
const id = name => `rec${name.padEnd(14, '1')}`;
const ana = id('Ana'), gus = id('Gus'), zed = id('Zed'), planA = id('PlanA'), planB = id('PlanB'), storeA = id('StoreA'), chat = id('Chat'), other = id('Other');
const fresh = () => sharedRecords('x', memoryBlobs());

test('the closest choice of their own counts; defaults only for who never chose', () => {
    const when = choices => resolveChoice(choices).when;
    assert.equal(when({}), 'daily');
    assert.equal(when({ platformDefault: 'weekly' }), 'weekly');
    assert.equal(when({ platformDefault: 'weekly', storeDefault: 'all' }), 'all');
    assert.equal(when({ storeDefault: 'all', planDefault: 'app' }), 'app');
    assert.equal(when({ planDefault: 'all', account: { when: 'weekly' } }), 'weekly');
    assert.equal(when({ account: { when: 'weekly' }, plan: { when: 'all' } }), 'all');
    assert.equal(when({ plan: { when: 'all' }, thread: { when: 'app' } }), 'app');
    // Settings from before stay what they were.
    for (const [frequency, kept] of [['Real-Time', 'all'], ['Digest', 'digest'], ['None', 'app']]) assert.equal(when({ frequency, planDefault: 'weekly' }), kept);
    assert.equal(when({ texts: true, frequency: 'Digest' }), 'all', 'who signed up for texts gets each message');
    assert.equal(when({ texts: true, account: { when: 'daily' } }), 'daily');
    assert.deepEqual([resolveChoice({ texts: true }).by, resolveChoice({ texts: true, account: { by: 'both' } }).by, resolveChoice({ account: { by: 'text' } }).by], ['text', 'both', 'email'], 'no texts without a number');
});

test('what comes right away, and what waits for which digest', () => {
    const at = (when, about, from) => [tellNow({ when, from }, about), digestFor({ when }, about)];
    assert.deepEqual(at('all', {}), [true, null]);
    assert.deepEqual(at('all', { isReply: true }), [false, null], 'replies are for who wrote there');
    assert.deepEqual(at('all', { isReply: true, isWriter: true }), [true, null]);
    assert.deepEqual(at('all', { isReply: true }, 'thread'), [true, null], 'or who asked for this chat');
    for (const when of ['daily', 'weekly']) assert.deepEqual([at(when, {}), at(when, { direct: true, isReply: true })], [[false, when], [true, null]]);
    assert.deepEqual([at('digest', { direct: true }), at('app', { direct: true })], [[false, 'daily'], [false, null]]);
});

test('mentions are found by full or first name, and not in email addresses', () => {
    const people = [{ id: 'a', name: 'Ana Ruiz' }, { id: 'b', name: 'Ana Lee' }, { id: 'z', name: 'Zoë' }, { id: 'n', name: '' }];
    const who = text => [...mentionedIds(text, people)].sort().join('');
    assert.deepEqual(['@ana ruiz, ok?', 'hi @Ana!', '(@zoë)', '@anabel', 'me@ana.com', '@', 'Zoë'].map(who), ['a', 'ab', 'z', '', '', '', '']);
    assert.deepEqual(mentionsIn('ok @Ana Lee.', people), [{ start: 3, end: 11, ids: ['b'] }]);
});

test('a choice saved here keeps the older setting in step, and a later change to that one wins', async () => {
    const records = fresh(), user = { id: ana, fields: {} };
    const save = choice => saveAccountChoice(ana, { frequency: user.fields.NotificationFrequency, ...choice }, async value => { user.fields.NotificationFrequency = value; }, records);
    const now = async () => (await readSettings({ userIds: [ana] }, records)).choice(user, { texts: true });
    await save({ when: 'weekly', by: 'both' });
    assert.equal(user.fields.NotificationFrequency, 'Digest');
    assert.deepEqual(await now(), { when: 'weekly', by: 'both', from: 'account' });
    await save({ when: 'all' });
    assert.deepEqual(await now(), { when: 'all', by: 'both', from: 'account' }, 'how stays when only when changes');
    user.fields.NotificationFrequency = 'None';
    assert.equal((await now()).when, 'all', 'texts they signed up for');
    assert.equal((await readSettings({ userIds: [ana] }, records)).choice(user).when, 'app');
    await save({ when: null, by: null });
    assert.equal(user.fields.NotificationFrequency, null);
    const down = { read: async () => { throw new Error('down'); } };
    assert.equal((await readSettings({ planId: planA, userIds: [gus] }, down)).choice({ id: gus, fields: { NotificationFrequency: 'Real-Time' } }).when, 'all', 'the older setting when this can’t be read');
});

function world({ texts = [], platform = [], live = true } = {}) {
    const records = fresh();
    const users = { [ana]: { Name: 'Ana', Email: 'a@x.test' }, [gus]: { Name: 'Gus', NotificationFrequency: 'Real-Time' }, [zed]: { Name: 'Zed' } };
    const roles = { [ana]: 'owner', [gus]: 'editor', [zed]: 'guest' };
    const message = { id: chat, createdTime: new Date().toISOString(), fields: { SenderID: gus, SessionID: [planA] } };
    const handler = createNotificationsHandler({
        records, authenticate: request => { const who = request.headers.get('x-user'); return who ? { id: who, name: users[who]?.Name } : null; },
        loadUser: async who => users[who] && { id: who, fields: users[who] }, loadUsers: async ids => ids.map(each => ({ id: each, fields: users[each] })),
        loadPlan: async plan => plan === planA ? { id: planA, fields: { Name: 'Picnic', Collaborators: [ana, gus, zed], Stores: [storeA], 'Items with Variations': JSON.stringify({ planActivity: { createdBy: ana } }) } } : null,
        readRole: async actor => roles[actor.id] || 'guest', readGuests: async () => [zed], loadStore: async () => ({ id: storeA, fields: { Name: 'Bodega', PublishPermission: [gus] } }),
        loadMessage: async () => message, runsPlatform: async actor => platform.includes(actor.id), texts: async who => ({ on: texts.includes(who), ready: texts.includes(who) }),
        saveFrequency: async (who, value) => { users[who].NotificationFrequency = value; }, asked: async () => {}, mayChangeShops: () => live
    });
    const ask = async (user, method = 'GET', body, query = `?plan=${planA}`) => {
        const response = await handler(new Request(`https://x.test/api/notifications${method === 'GET' ? query : ''}`, { method, headers: user ? { 'x-user': user } : {}, ...(body && { body: JSON.stringify(body) }) }));
        return { status: response.status, ...await response.json() };
    };
    return { ask, records, users, message };
}

test('people on the plan see when the others hear, never how; guests see only their own', async () => {
    const { ask, records } = world({ texts: [ana] });
    assert.equal((await ask(ana, 'PUT', { scope: 'account', when: 'all', by: 'both' })).status, 200);
    await ask(ana, 'PUT', { scope: 'thread', plan: planA, thread: chat, when: 'app' });
    await markVia(planA, other, 'text', records);
    const seen = await ask(gus);
    assert.deepEqual(seen.people.map(({ name, when, guest }) => [name, when, guest]).sort(), [['Ana', 'all', false], ['Gus', 'all', false], ['Zed', 'daily', true]]);
    assert.deepEqual(seen.people.find(({ name }) => name === 'Ana').chats, { [chat]: { when: 'app', chosenHere: true } });
    assert.doesNotMatch(JSON.stringify(seen.people), /"by"|both|@|Frequency/);
    assert.deepEqual(seen.via, { [other]: 'text' });
    const guest = await ask(zed);
    assert.deepEqual([guest.people, guest.via, guest.urgent, guest.plan.maySetDefault], [[], {}, [], false]);
    assert.equal(guest.plan.now.when, 'daily');
    assert.equal((await ask(zed, 'PUT', { scope: 'plan', plan: planA, when: 'app' })).status, 200, 'but may choose for themselves');
    assert.equal((await ask(zed)).plan.now.when, 'app');
    assert.equal((await ask(null)).status, 401);
});

test('defaults are set by the plan’s owner, the store’s publishers and the platform’s, on the live site', async () => {
    const { ask } = world({ platform: [ana] });
    const put = (who, scope, when, more) => ask(who, 'PUT', { scope, when, plan: planA, store: storeA, ...more }).then(({ status }) => status);
    assert.deepEqual([await put(gus, 'plan-default', 'all'), await put(zed, 'store-default', 'all'), await put(gus, 'platform-default', 'all')], [403, 403, 403]);
    assert.equal(await put(ana, 'platform-default', 'weekly'), 200);
    assert.deepEqual((await ask(zed)).plan.now, { when: 'weekly', from: 'platform-default', by: 'email' });
    assert.equal(await put(gus, 'store-default', 'app'), 200);
    assert.equal((await ask(zed)).plan.now.from, 'store-default');
    assert.equal(await put(ana, 'plan-default', 'all'), 200);
    assert.equal((await ask(zed)).plan.now.when, 'all');
    await put(zed, 'account', 'daily');
    assert.equal((await ask(zed)).plan.now.when, 'daily', 'their own choice wins');
    await put(ana, 'plan-default', null);
    assert.equal((await ask(ana)).plan.now.when, 'app');
    assert.equal(await put(ana, 'plan-default', 'digest'), 400);
    const copy = world({ platform: [ana], live: false });
    assert.equal((await copy.ask(ana, 'PUT', { scope: 'platform-default', when: 'all' })).status, 403);
    assert.equal((await copy.ask(gus)).store.maySetDefault, false);
});

test('texts need a confirmed number; only how can change', async () => {
    const { ask } = world({ texts: [gus] });
    assert.equal((await ask(ana, 'PUT', { scope: 'account', when: 'all', by: 'text' })).status, 400);
    await ask(gus, 'PUT', { scope: 'account', keep: true, by: 'both' });
    assert.deepEqual((await ask(gus)).account.now, { when: 'all', by: 'both', from: 'account' });
});

test('urgent: only on a message you just sent, and not by guests', async () => {
    const { ask, message, records } = world();
    assert.equal((await ask(ana, 'POST', { urgent: chat })).status, 403, 'not their message');
    assert.equal((await ask(gus, 'POST', { urgent: chat })).status, 200);
    assert.deepEqual((await ask(ana)).urgent, [chat]);
    const users = [ana, zed].map(each => ({ id: each, fields: { Name: each } }));
    assert.deepEqual([...aimedAt(message, users, (await readSettings({ planId: planA }, records)).urgent)], [ana, zed]);
    message.fields.SenderID = zed;
    assert.equal((await ask(zed, 'POST', { urgent: chat })).status, 403);
    Object.assign(message, { createdTime: new Date(Date.now() - 3600000).toISOString() });
    message.fields.SenderID = gus;
    assert.equal((await ask(gus, 'POST', { urgent: chat })).status, 403, 'too late: it was announced');
});

const note = (key, plan, SenderID, Content, hours, now, more) => ({ id: key, createdTime: new Date(now - hours * 3600000).toISOString(), fields: { SenderID, SenderName: 'Zed', Content, SessionID: [plan], ...more } });

test('the digest has what they weren’t told right away; the weekly one comes on Mondays', async context => {
    const monday = Date.parse('2027-01-04T09:00:00Z'), day = 86400000;
    const settings = fresh();
    await savePlanChoice(ana, { planId: planB, when: 'weekly' }, settings);
    await savePlanChoice(ana, { planId: planA, threadId: other, when: 'app' }, settings);
    const all = now => [note(chat, planA, zed, 'Plain news', 2, now), note(other, planA, zed, 'Muted chat', 2, now), note(id('Ment'), planA, zed, '@Ana look', 3, now), note(id('Week'), planB, zed, 'Slow plan', 70, now), note(id('Gusonly'), planA, zed, 'For @Gus', 4, now)];
    let now = monday - day;
    context.mock.method(globalThis, 'fetch', async url => {
        const { pathname } = new URL(url);
        return Response.json({ records: pathname.endsWith('/Messages') ? all(monday - day) : pathname.endsWith('/Sessions') ? [planA, planB].map(plan => ({ id: plan, fields: { Name: plan === planA ? 'Picnic' : 'Slowly', Collaborators: [ana, gus] } }))
            : [{ id: ana, fields: { Name: 'Ana', Email: 'ana@x.test' } }, { id: gus, fields: { Name: 'Gus', Email: 'gus@x.test', NotificationFrequency: 'Real-Time' } }] });
    });
    const sent = [], records = fresh();
    const run = () => sendDailyDigests({ guests: { guestCanSeeMessage, readGuestIds: async () => [], readSharedIds: async () => new Set() }, messageText: text => text, send: async mail => { sent.push(mail); }, baseUrl: 'https://x.test', records, texted: async () => new Set(), settings: about => readSettings(about, settings), notices: settings, now });
    await run();
    assert.deepEqual(sent.map(({ to }) => to), ['ana@x.test'], 'who hears everything right away gets none');
    assert.match(sent[0].text, /Plain news/);
    assert.match(sent[0].text, /For @Gus/);
    assert.doesNotMatch(sent[0].text, /Muted|@Ana|Slow plan/);
    now = monday;
    await run();
    assert.equal(sent.length, 2);
    assert.match(sent[1].subject, /^Weekly Digest: 1 new update/);
    assert.match(sent[1].text, /Slow plan/);
    await run();
    assert.equal(sent.length, 2, 'once');
});

test('a digest has a line about the garden, and goes without it when there is nothing to say', async context => {
    const now = Date.parse('2027-01-05T09:00:00Z');
    let fields = {};
    context.mock.method(globalThis, 'fetch', async url => {
        const { pathname } = new URL(url);
        return Response.json({ records: pathname.endsWith('/Messages') ? [note(chat, planA, zed, 'News', 2, now)] : pathname.endsWith('/Sessions') ? [{ id: planA, fields: { Name: 'Picnic', Collaborators: [ana], ...fields } }] : [{ id: ana, fields: { Name: 'Ana', Email: 'ana@x.test' } }] });
    });
    const digest = async garden => {
        const sent = [], settings = fresh();
        await sendDailyDigests({ guests: { guestCanSeeMessage, readGuestIds: async () => [], readSharedIds: async () => new Set() }, messageText: text => text, send: async mail => { sent.push(mail); }, baseUrl: 'https://x.test', records: fresh(), texted: async () => new Set(), settings: about => readSettings(about, settings), notices: settings, garden, now });
        assert.equal(sent.length, 1);
        assert.match(sent[0].text, /News/);
        return ['text', 'html'].map(kind => sent[0][kind].includes('2 turns are waiting in the group garden.'));
    };
    const garden = async id => (id === planA ? { turns: 2, plants: [] } : null);
    assert.deepEqual(await digest(garden), [true, true]);
    assert.deepEqual(await digest(async () => null), [false, false]);
    assert.deepEqual(await digest(async () => { throw new Error('down'); }), [false, false]);
    fields = { 'Items with Variations': JSON.stringify({ eventDetails: { _celebration: { garden: false } } }) };
    assert.deepEqual(await digest(garden), [false, false], 'turned off');
    fields = { Date: '2027-01-03' };
    assert.deepEqual(await digest(garden), [false, false], 'the event is over');
});

test('a text goes to who wants this message by text', async () => {
    const records = fresh();
    const root = note(chat, planA, zed, 'Hi @Gus', 0, Date.now());
    const run = async () => {
        const told = [];
        await textChatMessage({ recordId: chat, guests: { guestCanSeeMessage, readGuestIds: async () => [], readSharedIds: async () => new Set() } }, {
            load: async path => path.startsWith('Sessions/') ? { id: planA, fields: { Name: 'Picnic', Collaborators: [ana, gus, zed] } } : path.startsWith('Users?') ? { records: [{ id: ana, fields: { Name: 'Ana' } }, { id: gus, fields: { Name: 'Gus' } }] } : path.startsWith('Messages?') ? { records: [] } : root,
            texted: async () => new Set([ana, gus]), ready: async () => 'MG1', tell: async who => { told.push(who); return true; }, settings: about => readSettings(about, records) });
        return told;
    };
    assert.deepEqual(await run(), [ana, gus]);
    for (const who of [ana, gus]) await records.change(`person/${who}`, () => ({ account: { when: 'daily', legacy: null } }));
    assert.deepEqual(await run(), [gus], 'only the one who is mentioned');
    await records.change(`person/${gus}`, () => ({ account: { when: 'all', by: 'email', legacy: null } }));
    assert.deepEqual(await run(), []);
});

test('Updates lists what is new in every plan, what needs you first, and nothing a guest may not see', async () => {
    const now = Date.parse('2027-01-10T12:00:00Z'), records = fresh();
    const plan = (key, Name) => ({ id: key, fields: { Name, Collaborators: [ana, zed] } });
    const messages = [note(chat, planA, zed, 'Shared news', 5, now), note(other, planA, zed, 'Secret for the team', 4, now), note(id('B1'), planB, zed, 'Start', 400, now), note(id('B2'), planB, zed, '@Ana yes?', 50, now, { ParentMessageID: id('B1') }), note(id('B3'), planB, ana, 'Mine', 1, now)];
    const handler = createUpdatesHandler({
        authenticate: () => ({ id: ana, name: 'Ana' }), records, plans: async () => [plan(planA, 'Guesting'), plan(planB, 'Working'), { id: id('Gone'), fields: { Name: 'Left', Collaborators: [ana], 'Items with Variations': JSON.stringify({ leftCollaborators: [ana] }) } }],
        messages: async since => messages.filter(({ createdTime }) => Date.parse(createdTime) > since), messagesById: async ids => messages.filter(message => ids.includes(message.id)),
        role: async (_, { id: key }) => key === planA ? 'guest' : 'editor', shared: async () => new Set([chat]),
        changes: async plans => { assert.deepEqual(plans, [planB], 'history is not for guests'); return [{ plan_id: planB, actor_name: 'Zed', created_at: new Date(now - 3600000), changes: [{ type: 'chat', text: 'Posted a reply' }, { type: 'task', text: 'Created task “Cake”' }] }]; }
    }, () => now);
    const get = async query => (await handler(new Request(`https://x.test/api/updates${query || ''}`))).json();
    const found = await get();
    assert.deepEqual(found.plans.map(({ name, chatCount, changeCount, forYou }) => [name, chatCount, changeCount, forYou]), [['Working', 1, 1, 1], ['Guesting', 1, 0, 0]]);
    assert.deepEqual([found.plans[0].chats[0].about, found.plans[0].chats[0].mentioned, found.plans[0].changes[0].text], ['Start', true, 'Created task “Cake”']);
    assert.doesNotMatch(JSON.stringify(found), /Secret|Mine|Left/);
    const { plans: counted, ...totals } = await get("?count=1");
    assert.deepEqual([totals.chats, totals.forYou, Object.values(counted).map(chats => Object.keys(chats).length)], [2, 1, [1, 1]]);
    await records.change(`read/${ana}`, () => ({ plans: { [planB]: new Date(now - 60000).toISOString() } }));
    assert.deepEqual((await get()).plans.map(({ name }) => name), ['Guesting']);
    await records.change(`read/${ana}`, () => ({ all: new Date(now).toISOString() }));
    assert.deepEqual((await get()).plans, []);
});

test('reminders before tasks can be turned off, and come by text only after a separate yes', async () => {
    const { ask, records } = world({ texts: [ana] });
    const tasks = async who => (await ask(who)).account.tasks;
    assert.deepEqual(await tasks(gus), { on: true, text: false });
    const first = await tasks(ana);
    assert.deepEqual([first.on, first.text], [true, false], 'the yes to texts from chats isn’t one for these');
    assert.match(first.consent, /reminding me before tasks/);
    assert.equal((await ask(ana, 'PUT', { scope: 'tasks', text: true })).status, 200);
    assert.equal((await records.read(`person/${ana}`)).tasks.text.said, first.consent, 'what was agreed to is kept');
    assert.equal((await ask(ana, 'PUT', { scope: 'tasks', remind: false })).status, 200);
    assert.equal((await tasks(ana)).on, false);
    assert.equal((await ask(gus, 'PUT', { scope: 'tasks', text: true })).status, 400, 'a number comes first');
    assert.equal((await ask(ana, 'PUT', { scope: 'tasks' })).status, 400);
});

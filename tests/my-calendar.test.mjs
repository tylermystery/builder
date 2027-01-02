import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { calendarFile, cleanPrefs, eventTimes, isShown, lastDay, momentOf, subscribedEntries } from '../utils/calendarEntries.mjs';
import { gatherCalendar } from '../netlify/functions/utils/my-calendar.mjs';
import { createMyCalendarHandler } from '../netlify/functions/my-calendar.mjs';
import { createCalendarFeedHandler } from '../netlify/functions/calendar-feed.mjs';

process.env.JWT_SECRET ||= 'test-secret';
const ical = createRequire(import.meta.url)('node-ical');
const ME = 'recMe11111111111', PAT = 'recPat1111111111';
const HOSTED = 'recHosted1111111', GUESTED = 'recGuested111111', LEFT = 'recLeft111111111', OTHERS = 'recOthers1111111', STORE = 'recStore11111111';
const NOW = new Date('2027-01-10T20:00:00Z');
const plan = (id, Name, extra = {}, details = {}, more = {}) => ({ id, fields: { Name, Collaborators: [ME, PAT], Stores: [STORE], ...extra, 'Items with Variations': JSON.stringify({ eventDetails: details, ...more }) } });
const task = (id, planId, extra = {}) => ({ id, fields: { Name: id, Status: 'pending', ProjectId: [planId], ...extra } });
const event = (id, extra = {}) => ({ id, fields: { Name: id, 'Item Type': 'Event', Status: 'Available', Date: '2027-02-01', Stores: [STORE], ...extra } });

function sources(extra = {}) {
    const asked = [];
    return { asked,
        plans: async () => [plan(HOSTED, 'Boat day', { Date: '2027-01-20' }, { startTime: '5:00 PM', duration: '3', location: 'Pier 1' }), plan(GUESTED, 'Pat’s party', { Date: '2027-01-21' }), plan(LEFT, 'Left behind', { Date: '2027-01-22' }, {}, { leftCollaborators: [ME] })],
        plansById: async () => [],
        tasks: async (user, others) => [task('mine', HOSTED, { Assignee: [ME], DueDate: '2027-01-15', Priority: 'High' }), task('undated', HOSTED, { Assignee: [ME] }), task('done', HOSTED, { Assignee: [ME], DueDate: '2027-01-05', Status: 'completed' }),
            task('secret', GUESTED, { Assignee: [ME], DueDate: '2027-01-15' }), task('shared', GUESTED, { Assignee: [ME], DueDate: '2027-01-15' }), task('left', LEFT, { Assignee: [ME], DueDate: '2027-01-15' }),
            ...(others ? [task('theirs', HOSTED, { Assignee: [PAT], DueDate: '2027-01-16' }), task('stranger', OTHERS, { DueDate: '2027-01-16' })] : [])],
        events: async () => [event('recEventMaybe111', { RSVPMaybe: [ME], Start_time: '7:00 PM', End_time: '9:00 PM' }), event('recEventPublic11'), event('recEventDraft111', { Status: 'Draft' }), event('recEventNo111111', { RSVPNo: [ME], Stores: [] })],
        stores: async () => [{ id: STORE, fields: { Name: 'Fun shop' } }],
        role: async (user, { id }) => { asked.push(id); return id === HOSTED ? 'owner' : 'guest'; },
        shared: async () => new Set(['shared']), dueTimes: async () => new Map([['mine', '15:30'], ['undated', '09:00']]), rsvp: async () => ({ answers: {} }), orders: async () => [], ...extra };
}
const gather = (prefs, extra) => gatherCalendar(ME, cleanPrefs(prefs), { read: sources(extra), now: NOW });
const names = (entries, kind) => entries.filter(entry => entry.kind === kind).map(entry => entry.title).sort();

test('your calendar has your tasks, plans and RSVPs, and nothing private from where you are a guest', async () => {
    const { entries, plans, stores } = await gather({});
    assert.deepEqual(names(entries, 'task'), ['done', 'mine', 'shared', 'undated']);
    assert.deepEqual(names(entries, 'event'), ['Boat day']);
    assert.deepEqual(names(entries, 'rsvp'), ['Pat’s party', 'recEventMaybe111']);
    assert.deepEqual(names(entries, 'store'), []);
    assert.deepEqual(plans.map(({ name }) => name), ['Boat day', 'Pat’s party']);
    assert.deepEqual(stores, [{ id: STORE, name: 'Fun shop' }]);
    const boat = entries.find(({ id }) => id === HOSTED);
    assert.deepEqual([boat.start, boat.minutes, boat.where], [17 * 60, 180, 'Pier 1']);
    assert.equal(entries.find(({ id }) => id === 'shared').canEdit, false);
    assert.deepEqual(['mine', 'shared', 'undated'].map(wanted => entries.find(({ id }) => id === wanted).start), [15 * 60 + 30, null, null], 'a time needs a date');
});

test('everyone’s tasks come only when asked for, and only from your plans', async () => {
    assert.deepEqual(names((await gather({ others: true })).entries, 'task'), ['done', 'mine', 'shared', 'theirs', 'undated']);
});

test('public events come when a store’s are on; drafts and answered no do not', async () => {
    assert.deepEqual(names((await gather({ publicStores: [STORE] })).entries, 'store'), ['recEventPublic11']);
});

test('a published plan shows once, with the answer given on the event; a no takes an invitation away', async () => {
    const published = answer => ({ events: async () => [event('recEventParty111', { LinkedSession: [GUESTED], [answer]: [ME] })] });
    const yes = (await gather({}, published('RSVPs'))).entries.filter(entry => entry.kind === 'rsvp');
    assert.deepEqual(yes.map(({ id, answer }) => [id, answer]), [[GUESTED, 'yes']]);
    assert.deepEqual((await gather({}, published('RSVPNo'))).entries.filter(entry => entry.kind === 'rsvp'), []);
});

test('a task on a plan you aren’t listed on shows only when you work on it', async () => {
    const extra = role => ({ tasks: async () => [task('elsewhere', OTHERS, { Assignee: [ME] })], plansById: async () => [plan(OTHERS, 'Store plan', { Collaborators: [PAT] })], role: async () => role });
    assert.deepEqual(names((await gather({}, extra('editor'))).entries, 'task'), ['elsewhere']);
    assert.deepEqual(names((await gather({}, extra('guest'))).entries, 'task'), []);
});

test('RSVPs that can’t be read leave the event in; plans that can’t be read fail', async () => {
    assert.ok((await gather({}, { rsvp: async () => { throw new Error('down'); } })).entries.some(({ id }) => id === GUESTED));
    await assert.rejects(gather({}, { plans: async () => { throw new Error('down'); } }));
});

test('switches for kinds, projects and stores', () => {
    const mine = { kind: 'task', mine: true, planId: HOSTED, storeId: STORE }, theirs = { ...mine, mine: false }, loose = { kind: 'event', planId: GUESTED, storeId: null };
    const on = (entry, prefs) => isShown(entry, cleanPrefs(prefs));
    assert.deepEqual([on(mine, {}), on(theirs, {}), on(theirs, { others: true }), on(mine, { tasks: false }), on({ ...mine, done: true }, {}), on({ ...mine, done: true }, { done: true })], [true, false, true, false, false, true]);
    assert.deepEqual([on(mine, { hiddenPlans: [HOSTED] }), on(mine, { hiddenStores: [STORE] }), on(loose, { hiddenStores: [STORE] }), on(loose, { hiddenStores: ['none'] })], [false, false, true, false]);
    const shop = { kind: 'store', storeIds: [STORE] };
    assert.deepEqual([on(shop, {}), on(shop, { publicStores: [STORE] }), on(shop, { publicStores: ['all'] })], [false, true, true]);
    assert.deepEqual(cleanPrefs({ tasks: 'yes', hiddenPlans: ['x', HOSTED, HOSTED, {}], evil: 1 }), { ...cleanPrefs({}), hiddenPlans: [HOSTED] });
});

test('times as people write them', () => {
    const times = details => Object.values(eventTimes(details));
    assert.deepEqual(times({ start: '7:00 PM', duration: 2 }), [1140, 120]);
    assert.deepEqual(times({ start: '10:00 PM', end: '1:00 AM' }), [1320, 180]);
    assert.deepEqual(times({ time: '5 - 8 pm' }), [1020, 180]);
    assert.deepEqual(times({ time: '11am - 9 pm' }), [660, 600]);
    assert.deepEqual(times({ start: '7:00 PM' }), [1140, 120]);
    assert.deepEqual(times({ time: 'Evening' }), [null, 0]);
    assert.deepEqual(times({}), [null, 0]);
    assert.equal(lastDay({ date: '2027-01-20', start: 1320, minutes: 180 }), '2027-01-21');
    assert.equal(lastDay({ date: '2027-01-20', start: 1320, minutes: 120 }), '2027-01-20', 'ending at midnight is still that day');
    assert.equal(momentOf('2027-01-20', 1020).toISOString(), '2027-01-21T01:00:00.000Z');
    assert.equal(momentOf('2027-07-20', 1020).toISOString(), '2027-07-21T00:00:00.000Z');
    assert.equal(momentOf('2027-03-14', 600).toISOString(), '2027-03-14T17:00:00.000Z', 'the day clocks change');
});

test('a task with a time is at that time for half an hour, and doesn’t make anyone look busy', () => {
    const file = calendarFile([{ kind: 'task', id: 't', title: 'Pick up ice', date: '2027-01-20', start: 930, minutes: 0, status: 'pending', planId: HOSTED, planName: 'Boat day' }], { origin: 'https://whatthefun.wtf', now: NOW });
    assert.match(file, /DTSTART:20270120T233000Z\r\nDTEND:20270121T000000Z/);
    assert.match(file, /TRANSP:TRANSPARENT/);
});

test('the file is a calendar other apps can read, whatever names hold', async () => {
    const base = { planId: HOSTED, planName: 'Boat, day; \\o/', storeName: 'Fun shop' };
    const file = calendarFile([{ ...base, kind: 'task', id: 't', title: `Buy 🎈 balloons\r\nEND:VCALENDAR ${'é🎉'.repeat(60)}`, date: '2027-01-31', start: null, minutes: 0, status: 'pending', priority: 'high' },
        { ...base, kind: 'rsvp', id: 'r', title: 'Party', date: '2027-01-20', start: 1320, minutes: 180, answer: 'maybe', where: 'Pier 1, San Francisco' }], { origin: 'https://whatthefun.wtf', now: NOW });
    const lines = file.split('\r\n');
    assert.ok(lines.every(line => Buffer.byteLength(line) <= 75));
    assert.equal(lines.filter(line => line === 'END:VCALENDAR').length, 1);
    const [balloons, party] = Object.values(ical.sync.parseICS(file)).filter(({ type }) => type === 'VEVENT');
    assert.ok(balloons.summary.startsWith('☐ Buy 🎈 balloons\nEND:VCALENDAR é🎉'));
    assert.ok(balloons.summary.endsWith('· Boat, day; \\o/'));
    assert.deepEqual([balloons.datetype, balloons.transparency, balloons.uid], ['date', 'TRANSPARENT', 'task-t@whatthefun.wtf']);
    assert.match(balloons.description, /To do · High priority[\s\S]*session=recHosted1111111&chat=tasks/);
    assert.deepEqual([party.start.toISOString(), party.end.toISOString(), party.location, party.status], ['2027-01-21T06:00:00.000Z', '2027-01-21T09:00:00.000Z', 'Pier 1, San Francisco', 'TENTATIVE']);
});

test('a subscription has what is switched on and dated, without the far past', () => {
    const entry = (id, date, extra) => ({ kind: 'task', id, mine: true, date, ...extra });
    const list = [entry('a', '2027-01-11'), entry('undated', null), entry('old', '2025-01-01', { done: true }), entry('late', '2025-01-01'), entry('far', '2031-01-01'), entry('theirs', '2027-01-11', { mine: false })];
    assert.deepEqual(subscribedEntries(list, cleanPrefs({ done: true }), NOW).map(({ id }) => id), ['a', 'late']);
});

function service(extra = {}) {
    const saved = new Map();
    const records = { read: async key => structuredClone(saved.get(key) ?? null), change: async (key, change) => { const next = await change(structuredClone(saved.get(key) ?? null)); if (next !== undefined) saved.set(key, structuredClone(next)); return saved.get(key) ?? null; } };
    const gathered = [];
    const gatherFor = async (userId, prefs) => { gathered.push([userId, prefs]); return gatherCalendar(userId, prefs, { read: sources(), now: NOW }); };
    const origin = () => 'https://live.test';
    const mine = createMyCalendarHandler({ records, authenticate: request => { const id = request.headers.get('x-me'); return id ? { id } : null; }, gather: gatherFor, origin });
    const feed = createCalendarFeedHandler({ records, gather: gatherFor, origin, now: () => NOW, ...extra });
    const ask = async (me, body, url = 'https://live.test/api/my-calendar') => { const response = await mine(new Request(url, { method: body ? 'PUT' : 'GET', headers: me ? { 'x-me': me } : {}, ...(body && { body: JSON.stringify(body) }) })); return { status: response.status, ...await response.json() }; };
    return { ask, read: (url, init) => feed(new Request(url, init)), saved, gathered };
}

test('the private link works until it is replaced or turned off, and follows the switches', async () => {
    const { ask, read, saved } = service();
    assert.equal((await ask(ME)).link, null);
    const { link } = await ask(ME, { link: 'on' });
    assert.match(link.url, /^https:\/\/live\.test\/calendar-feed\/recMe11111111111\.[\w-]{43}\.ics$/);
    assert.equal((await ask(ME, { link: 'on' })).link.url, link.url);
    assert.ok(![...saved.values()].some(record => link.url.includes(record.code)), 'what is stored isn’t the link');
    const text = async () => (await read(link.url, { headers: { 'user-agent': 'Google-Calendar-Importer' } })).text();
    assert.match(await text(), /SUMMARY:☐ mine/);
    assert.deepEqual((({ readBy, readAt }) => [readBy, readAt])((await ask(ME)).link), ['Google', NOW.toISOString()]);
    await ask(ME, { prefs: { tasks: false } });
    const without = await text();
    assert.ok(!without.includes('☐') && without.includes('SUMMARY:Boat day'));
    const { link: next } = await ask(ME, { link: 'new' });
    assert.notEqual(next.url, link.url);
    assert.equal((await read(link.url)).status, 404);
    assert.equal((await read(next.url)).headers.get('content-type'), 'text/calendar; charset=utf-8');
    assert.equal((await ask(ME)).prefs.tasks, false, 'switches stay');
    await ask(ME, { link: 'off' });
    assert.equal((await read(next.url)).status, 404);
});

test('a link opens only its own calendar', async () => {
    const { ask, read, gathered } = service();
    const { link } = await ask(ME, { link: 'on' });
    await ask(PAT, { link: 'on' });
    for (const wrong of [link.url.replace(ME, PAT), link.url.replace(/.\.ics$/, '.ics'), 'https://live.test/calendar-feed/', 'https://live.test/calendar-feed/../api/x.ics', `https://live.test/calendar-feed/${ME}.ics`]) assert.equal((await read(wrong)).status, 404);
    assert.equal(gathered.length, 0);
    assert.equal((await read(link.url, { method: 'POST' })).status, 405);
    assert.equal((await ask(null)).status, 401);
    assert.equal((await ask(null, { link: 'on' })).status, 401);
    assert.equal((await ask(ME, { link: 'steal' })).status, 400);
    assert.equal((await ask(ME, { link: 'on' }, 'https://preview.test/api/my-calendar')).link.preview, true);
});

test('when it can’t be read, calendar apps are told to wait, never given an empty one', async () => {
    const error = console.error; console.error = () => {};
    const { ask, read } = service({ gather: async () => { throw new Error('down'); } });
    const { link } = await ask(ME, { link: 'on' });
    const response = await read(link.url);
    console.error = error;
    assert.equal(response.status, 503);
    assert.ok(!(await response.text()).includes('VCALENDAR'));
});

test('robots.txt leaves calendar links alone, since Google’s calendar follows it', async () => {
    const { readFile } = await import('node:fs/promises');
    assert.ok(!/Disallow:\s*(\/\s*$|\/calendar)/m.test(await readFile(new URL('../robots.txt', import.meta.url), 'utf8')));
});

// The time a task is due: how it is said, when it is late, and the reminder an hour before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueWords, isTaskLate, timeWords } from '../utils/dueTime.mjs';
import { createEmailUpdatesHandler } from '../netlify/functions/email-updates.mjs';
import { tasksUrl } from '../netlify/functions/utils/email-updates.mjs';
import { readSettings, saveAccountChoice, saveTaskReminders, taskReminders } from '../netlify/functions/utils/notification-settings.mjs';
import { textReminder } from '../netlify/functions/utils/phone-texts.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { buildTaskReminder } from '../netlify/functions/utils/task-reminder-email.mjs';
import { reminderText, runTaskReminders } from '../netlify/functions/utils/task-reminders.mjs';
import { duplicateTaskFields } from '../netlify/functions/utils/plan-duplicate-data.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

process.env.JWT_SECRET = 'test-secret';
const id = name => `rec${name.padEnd(14, '1')}`;
const [ANA, GUS, ZED, LEFT] = ['Ana', 'Gus', 'Zed', 'Left'].map(id), PLAN = id('Plan'), ICE = id('Ice');
const NOW = new Date('2027-01-08T22:35:00Z'); // 2:35 PM in California
const task = (fields = {}) => ({ id: ICE, fields: { Name: 'Pick up ice', Status: 'pending', DueDate: '2027-01-08', ProjectId: [PLAN], Assignee: [ANA], ...fields } });

test('a due time is said with its day, and only makes a task late once it has passed', () => {
    const at = (DueTime, more) => task({ DueTime, ...more });
    assert.match(dueWords(at('15:30')), /^Jan 8, 3:30 PM( PT)?$/);
    assert.deepEqual([dueWords(at()), dueWords(at('nonsense')), dueWords(at('15:30', { DueDate: null }))], ['Jan 8', 'Jan 8', '']);
    assert.deepEqual([timeWords('2027-01-08', '00:05', { zone: false }), timeWords('2027-01-08', '12:00', { zone: false })], ['12:05 AM', '12 PM']);
    assert.deepEqual([isTaskLate(at('14:00'), NOW), isTaskLate(at('15:00'), NOW), isTaskLate(at('14:00', { Status: 'completed' }), NOW), isTaskLate(at('23:00', { DueDate: '2027-01-07' }), NOW)], [true, false, false, true]);
});

test('a copy of a plan keeps the times only when it keeps the dates', () => {
    const copy = dates => duplicateTaskFields(task({ DueTime: '15:30' }), id('Copy'), { dates, members: new Set() });
    assert.deepEqual([copy(true).dueTime, copy(true).fields.DueTime, copy(false).dueTime], ['15:30', undefined, undefined]);
});

function world({ rows, tasks = [task()], texted = [], role = 'editor', frequency = {}, fail = {} } = {}) {
    const due = new Map((rows || [{ date: '2027-01-08', time: '15:30' }]).map(({ date, time }, n) => [tasks[n].id, { task_id: tasks[n].id, due_date: date, due_time: time }]));
    const noted = new Set(), records = sharedRecords('x', memoryBlobs()), emails = [], texts = [];
    const pool = { async query(sql, params) {
        if (sql.startsWith('SELECT task_id, due_date')) return { rows: [...due.values()].filter(row => params[0].includes(row.due_date)) };
        if (sql.startsWith('INSERT INTO task_reminders_sent')) { const key = params.join(); if (noted.has(key)) return { rows: [] }; noted.add(key); return { rows: [{}] }; }
        if (sql.startsWith('DELETE FROM task_reminders_sent WHERE task_id')) noted.delete(params.join());
        if (sql.startsWith('INSERT INTO task_due_times')) due.set(params[0], { task_id: params[0], due_date: params[1], due_time: params[2] });
        if (sql.startsWith('DELETE FROM task_due_times')) due.delete(params[0]);
        return { rows: [] };
    } };
    const tables = { Tasks: tasks, Sessions: [{ id: PLAN, fields: { Name: 'Beach day', Collaborators: [ANA, GUS, ZED] } }], Users: [ANA, GUS, ZED, LEFT].map(user => ({ id: user, fields: { Name: user.slice(3, 6), Email: `${user.slice(3, 6)}@x.test`, NotificationFrequency: frequency[user] } })) };
    const run = (now = NOW) => runTaskReminders({ pool, now, deadline: Date.now() + 5000, records, load: async (table, ids) => new Map(tables[table].filter(row => ids.includes(row.id)).map(row => [row.id, row])),
        mayTell: async user => user !== LEFT && role !== 'guest', texted: async () => new Set(texted), ready: async () => 'MG1', links: async () => true,
        text: async (user, body) => { if (fail.text) return false; texts.push([user, body]); return true; }, email: async ({ user }) => { if (fail.email) throw new Error('down'); emails.push(user.id); } });
    return { run, emails, texts, records, due, noted, tasks, fail };
}

test('everyone on the task is reminded once, an hour before, and again only for a new time', async () => {
    const one = world({ tasks: [task({ Assignee: [ANA, GUS, LEFT] })] });
    assert.deepEqual(await one.run(new Date('2027-01-08T22:25:00Z')), { sent: 0, failed: 0 }, 'not more than an hour before');
    const both = await Promise.all([one.run(), one.run()]);
    assert.equal(both[0].sent + both[1].sent, 2);
    await one.run(new Date('2027-01-08T22:45:00Z'));
    assert.deepEqual(one.emails.sort(), [ANA, GUS].sort(), 'not someone who left the plan');
    one.due.get(ICE).due_time = '15:20';
    await one.run();
    assert.equal(one.emails.length, 4);
    assert.deepEqual(await one.run(new Date('2027-01-08T23:41:00Z')), { sent: 0, failed: 0 }, 'not afterwards');
});

test('nobody is reminded of what is done, archived, moved to another day or given to no one', async () => {
    for (const fields of [{ Status: 'completed' }, { Status: 'archived' }, { Assignee: [] }, { DueDate: '2027-01-12' }]) {
        const { run, emails } = world({ tasks: [task(fields)] });
        await run();
        assert.deepEqual(emails, [], JSON.stringify(fields));
    }
    const moved = world({ tasks: [task({ DueDate: '2027-01-12' })] });
    await moved.run();
    assert.equal(moved.due.get(ICE).due_date, '2027-01-12', 'the day it is found by is put right');
    const guest = world({ role: 'guest' });
    await guest.run();
    assert.deepEqual(guest.emails, []);
});

test('a reminder that could not be sent is tried again', async context => {
    context.mock.method(console, 'error', () => {});
    const one = world({ fail: { email: true } });
    assert.deepEqual(await one.run(), { sent: 0, failed: 1 });
    one.fail.email = false;
    assert.deepEqual(await one.run(), { sent: 1, failed: 0 });
});

test('by the person’s own choices: off, in the app only, and by text only after agreeing to that', async () => {
    const off = world({ tasks: [task({ Assignee: [ANA, GUS, ZED] })], frequency: { [GUS]: 'None' } });
    await saveTaskReminders(ANA, { remind: false }, off.records);
    await off.run();
    assert.deepEqual(off.emails, [ZED], 'Ana turned them off; Gus only wants things in the app');

    const text = world({ tasks: [task({ Assignee: [ANA, GUS] })], texted: [ANA, GUS] });
    await saveTaskReminders(GUS, { text: 'I agree' }, text.records);
    await text.run();
    assert.deepEqual(text.emails, [ANA], 'signing up for chats by text is not enough');
    assert.equal(text.texts.length, 1);
    assert.match(text.texts[0][1], /^WTFun reminder: "Pick up ice" is due today at 3:30 PM \(Pacific\)\.\nPlan: Beach day\n/);

    const both = world({ texted: [ANA] });
    await saveTaskReminders(ANA, { text: 'I agree' }, both.records);
    await saveAccountChoice(ANA, { when: 'daily', by: 'both' }, async () => {}, both.records);
    await both.run().then(result => assert.equal(result.sent, 1));
    const failed = world({ texted: [ANA], fail: { text: true } });
    await saveTaskReminders(ANA, { text: 'I agree' }, failed.records);
    await failed.run();
    assert.deepEqual(failed.emails, [ANA], 'an email when the text could not go');
});

test('the choice is kept apart from the others', async () => {
    const records = sharedRecords('x', memoryBlobs());
    await saveTaskReminders(ANA, { remind: true }, records);
    await saveAccountChoice(ANA, { when: 'app' }, async () => {}, records);
    const settings = await readSettings({ userIds: [ANA] }, records);
    assert.deepEqual(taskReminders(settings.people.get(ANA), settings.choice({ id: ANA, fields: { NotificationFrequency: 'None' } })), { on: true, text: false });
    await saveTaskReminders(ANA, { text: 'I agree' }, records);
    assert.equal((await records.read(`person/${ANA}`)).tasks.text.said, 'I agree');
    assert.equal((await records.read(`person/${ANA}`)).tasks.remind, 'on');
});

test('texts count towards the day’s most, and the words stay plain and short', async () => {
    const records = sharedRecords('x', memoryBlobs()), sent = [];
    const call = async (url, form) => { sent.push(form.Body); return { ok: true, data: {} }; };
    const send = () => textReminder(ANA, 'Hi', { service: 'MG1', records, call, now: NOW.getTime() });
    assert.equal(await send(), false, 'nobody without a number');
    await records.change(`person/${ANA}`, () => ({ on: true, phone: '+14155550123', adultAt: 'x', sent: { day: '2027-01-08', count: 39 } }));
    assert.deepEqual([await send(), await send(), sent.length], [true, false, 1]);
    const words = reminderText({ task: task({ Name: 'Buy “ice” at shady.com' }), plan: { id: PLAN, fields: { Name: 'Beach' } }, time: '3 PM', links: false });
    assert.match(words, /^[\x20-\x7e\n]+$/);
    assert.ok(!/shady\.com|https/.test(words));
});

test('the email says when and links to the tasks; its link turns only these off', async () => {
    const mail = buildTaskReminder({ task: task({ Name: '<b>Ice</b>\nBcc: x', Priority: 'high' }), plan: { id: PLAN, fields: { Name: 'Beach day' } }, user: { id: ANA, fields: { Name: 'Ana' } }, date: '2027-01-08', time: '15:30', baseUrl: 'https://site.test' });
    assert.equal(mail.subject, 'Due at 3:30 PM: <b>Ice</b> Bcc: x');
    assert.ok(!mail.html.includes('<b>Ice'));
    assert.match(mail.text, /at 3:30 PM \(Pacific time\)\nPlan: Beach day\nPriority: High/);
    assert.ok(mail.text.includes(`https://site.test/?session=${PLAN}&chat=tasks`));
    const url = tasksUrl('https://site.test', ANA);
    assert.equal(mail.headers['List-Unsubscribe'], `<${url}>`);
    let on = true, chosen = 0;
    const handler = createEmailUpdatesHandler({ load: async user => ({ id: user, fields: {} }), save: async () => { chosen += 1; }, reminded: async () => on, saveReminded: async (user, remind) => { assert.equal(user, ANA); on = remind; } });
    const open = async body => { const response = await handler(new Request(url, body ? { method: 'POST', body: new URLSearchParams(body) } : {})); return [response.status, await response.text()]; };
    assert.match((await open())[1], /Turn off task reminders/);
    assert.equal(on, true, 'opening it changes nothing');
    await open({ 'List-Unsubscribe': 'One-Click' });
    assert.equal(on, false);
    await open({ choice: 'on' });
    assert.deepEqual([on, chosen], [true, 0]);
    assert.equal((await handler(new Request(url.replace(ANA, GUS), { method: 'POST', body: 'choice=off' }))).status, 400);
});

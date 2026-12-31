import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { planRsvps } from '../netlify/functions/utils/shared-plan-rsvps.mjs';
import { emailKey, readRsvpLink, rsvpLinkUrl, signRsvpLink } from '../netlify/functions/utils/rsvp-links.mjs';
import { buildReminder } from '../netlify/functions/utils/event-reminder-email.mjs';
import { runReminders, stopReminders, whereItIs, whoToRemind } from '../netlify/functions/utils/event-reminders.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

process.env.JWT_SECRET = 'test-only';
const planId = 'recPlan1111111111';
const [ann, bob, cat, dan] = ['recAnn11111111111', 'recBob11111111111', 'recCat11111111111', 'recDan11111111111'];
const old = '2027-01-01T00:00:00.000Z';
const now = new Date('2027-06-04T17:00:00Z');

test('a link is only good as it was signed, and an address can’t be read from its code', () => {
    const link = signRsvpLink(planId, ' Ann@Example.test ');
    assert.deepEqual(readRsvpLink(link), { planId, email: 'ann@example.test' });
    const forged = `${Buffer.from(JSON.stringify([planId, 'bob@example.test'])).toString('base64url')}.${link.split('.')[1]}`;
    for (const bad of [forged, `${link}x`, link.split('.')[0], '', null, 'a.b']) assert.equal(readRsvpLink(bad), null);
    assert.doesNotMatch(emailKey(planId, 'ann@example.test'), /ann/);
    assert.notEqual(emailKey(planId, 'ann@example.test'), emailKey('recOther111111111', 'ann@example.test'));
});

test('who is due: going the day before, maybe three days, invited a week, and nobody who said no or turned email off', () => {
    const users = new Map([[ann, { email: 'ann@x.test', name: 'Ann' }], [bob, { email: 'bob@x.test', name: 'Bob' }], [cat, { email: 'cat@x.test', name: 'Cat', quiet: true }], [dan, { email: 'dan@x.test', name: 'Dan' }]]);
    const answers = [{ userId: ann, response: 'yes', updatedAt: old }, { userId: bob, response: 'maybe', updatedAt: old }, { userId: cat, response: 'yes', updatedAt: old }, { userId: dan, response: 'no' }, { userId: 'email-1', response: 'maybe', email: 'eve@x.test', updatedAt: now.toISOString() }];
    const invites = [{ email: 'ann@x.test', sentAt: old }, { email: 'dan@x.test', sentAt: old }, { email: 'New@x.test', sentAt: now.toISOString() }, { email: 'fay@x.test', sentAt: old }, { email: 'left@x.test', joinedId: 'recLeft1111111111', sentAt: old }];
    const due = days => whoToRemind({ days, answers, invites, users, now: now.getTime() }).map(({ kind, email }) => [kind, email]);
    assert.deepEqual(due(1), [['going', 'ann@x.test']]);
    assert.deepEqual(due(3), [['maybe', 'bob@x.test']], 'eve answered just now');
    assert.deepEqual(due(7), [['waiting', 'fay@x.test']]);
    for (const days of [0, 4, 5, 8, -1]) assert.deepEqual(due(days), []);
});

function world({ data = {}, date = '2027-06-05', open = true, answers = [], invites = [], orders = [], event = null } = {}) {
    const plan = { id: planId, fields: { Name: 'Garden party', Date: date, 'Items with Variations': JSON.stringify(data) } };
    const records = sharedRecords('reminders', memoryBlobs());
    const rsvps = planRsvps({ records: sharedRecords('rsvps', memoryBlobs()), getPool: async () => ({ query: async () => ({ rows: [] }) }), now: () => old });
    const sent = [];
    const mail = { failing: false };
    const run = (at = now) => runReminders({
        now: at, deadline: Date.now() + 5000, records, rsvps, tickets: { read: async () => ({ orders }) }, loadPlans: async () => [plan],
        loadUsers: async ids => new Map(ids.map(id => [id, { email: `${id.slice(3, 6).toLowerCase()}@x.test`, name: id.slice(3, 6) }])),
        loadEvent: async () => event, loadInvites: async () => invites, loadPlace: async () => ({ where: '', address: false }),
        sendEmail: async ({ person }) => { if (mail.failing) throw new Error('no'); sent.push([person.kind, person.email]); }
    });
    const ready = async () => { await rsvps.setOpen(planId, open, 'host'); for (const [id, response, email] of answers) await rsvps.answer(planId, id, { name: id, response, email }); };
    return { plan, records, sent, mail, run, ready };
}

test('each person gets it once, one that failed is tried again, and a new date counts again', async context => {
    context.mock.method(console, 'error', () => {});
    const { plan, sent, mail, run, ready } = world({ answers: [[ann, 'yes'], [bob, 'yes'], ['email-1', 'yes', 'eve@x.test']] });
    await ready();
    mail.failing = true;
    assert.deepEqual(await run(), { sent: 0, failed: 3 });
    mail.failing = false;
    await Promise.all([run(), run()]);
    await run();
    assert.deepEqual(sent.map(([, email]) => email).sort(), ['ann@x.test', 'bob@x.test', 'eve@x.test']);
    plan.fields.Date = '2027-06-12';
    await run(new Date('2027-06-11T17:00:00Z'));
    assert.equal(sent.length, 6);
});

test('a host can turn them off, and so can each person', async () => {
    const off = world({ data: { guestPage: { reminders: false } }, answers: [[ann, 'yes']] });
    await off.ready(); await off.run();
    assert.deepEqual(off.sent, []);
    const one = world({ answers: [[ann, 'yes'], [bob, 'yes']] });
    await one.ready();
    await stopReminders(planId, 'ANN@x.test', one.records);
    await one.run();
    assert.deepEqual(one.sent, [['going', 'bob@x.test']]);
    assert.doesNotMatch(JSON.stringify(await one.records.read(planId)), /@/, 'no addresses are kept');
});

test('nothing goes out for a plan without RSVPs or tickets, and invited people are asked only when they can answer', async () => {
    const invites = [{ email: 'fay@x.test', sentAt: old }];
    const quiet = world({ open: false, invites, date: '2027-06-11' });
    await quiet.ready(); await quiet.run();
    assert.deepEqual(quiet.sent, []);
    const ticketed = world({ open: true, invites, date: '2027-06-11', data: { guestPage: { join: 'ticket', tickets: { general: { price: 5 } } } } });
    await ticketed.ready(); await ticketed.run();
    assert.deepEqual(ticketed.sent, [], 'tickets aren’t on sale yet');
    const asked = world({ invites, date: '2027-06-11' });
    await asked.ready(); await asked.run();
    assert.deepEqual(asked.sent, [['waiting', 'fay@x.test']]);
});

test('ticket holders are going, and a published event’s answers count over earlier ones', async () => {
    const orders = [{ id: 'o1', email: 'Gil@x.test', name: 'Gil', quantity: 2, status: 'paid', createdAt: old }, { id: 'o2', email: 'hal@x.test', name: 'Hal', quantity: 1, status: 'refunded', createdAt: old }, { id: 'o3', email: 'ida@x.test', status: 'paid', test: true, quantity: 1 }];
    const tickets = world({ open: false, orders, data: { guestPage: { join: 'ticket', tickets: { general: { price: 5 } } } } });
    await tickets.ready(); await tickets.run();
    assert.deepEqual(tickets.sent, [['going', 'gil@x.test']]);
    const published = world({ open: false, answers: [[ann, 'yes'], [bob, 'yes']], event: { fields: { RSVPs: [cat], RSVPNo: [ann] } } });
    await published.ready(); await published.run();
    assert.deepEqual(published.sent.map(([, email]) => email).sort(), ['bob@x.test', 'cat@x.test']);
});

test('the location is the marked item or the venue, never one kept from guests', async () => {
    const items = { recHall1111111111: { Name: 'Rose Hall', 'Location Details': '1 Main St\nSan Diego\n\nHours: 9 to 5', Categories: 'Venue' }, recCrew1111111111: { Name: 'Crew entrance', 'Location Details': 'Back gate', Categories: 'Venue' } };
    const read = async (_, ids) => ids.map(id => ({ id, fields: items[id] }));
    const plan = page => ({ fields: { 'Items with Variations': JSON.stringify({ lockedInItems: { recCrew1111111111: {}, recHall1111111111: {} }, guestPage: page }) } });
    assert.deepEqual(await whereItIs(plan({ items: { recHall1111111111: 'location' } }), read), { where: 'Rose Hall, 1 Main St, San Diego', address: true });
    assert.equal((await whereItIs(plan({ items: { recCrew1111111111: 'behind' } }), read)).where, 'Rose Hall, 1 Main St, San Diego');
});

test('what each reminder says and links to', () => {
    const plan = { id: planId, fields: { Name: 'Garden <party>', Date: '2027-06-05', 'Items with Variations': '{"eventDetails":{"startTime":"5:00 PM"}}' } };
    const baseUrl = 'https://example.test';
    const make = (kind, days, more = {}) => buildReminder({ plan, person: { kind, email: 'ann@x.test', name: 'Ann', answered: true, orders: [] }, place: { where: 'Rose Hall, 1 Main St', address: true }, days, rsvps: true, onSale: false, baseUrl, ...more });
    const going = make('going', 1, { person: { kind: 'going', email: 'ann@x.test', name: 'Ann', answered: true, orders: [{ id: 'abcdef1234', quantity: 2 }] } });
    assert.equal(going.subject, 'Tomorrow: Garden <party>');
    assert.match(going.text, /When: Saturday, June 5, 2027 at 5:00 PM\nWhere: Rose Hall, 1 Main St\nYour ticket: 2 tickets, order ABCDEF12/);
    assert.match(going.text, /Can’t make it after all\? https:\/\/example\.test\/\?session=.*rsvp=no/);
    assert.ok(going.html.includes('Garden &lt;party&gt;') && going.html.includes('maps/search'));
    assert.match(going.headers['List-Unsubscribe'], /^<https:\/\/example\.test\/api\/plan-rsvp\?stop=/);
    const maybe = make('maybe', 3);
    assert.match(maybe.text, /in 3 days, and you said maybe[\s\S]*Yes: https[\s\S]*No: https/);
    assert.match(make('waiting', 7).text, /Yes: https[\s\S]*Maybe: https[\s\S]*No: https/);
    const tickets = make('waiting', 7, { onSale: true });
    assert.match(tickets.text, /Get tickets: https/);
    assert.doesNotMatch(tickets.text, /Yes: /);
    assert.ok(rsvpLinkUrl(baseUrl, planId, 'ann@x.test', 'yes').endsWith('&rsvp=yes'));
});

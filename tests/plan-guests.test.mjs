import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { handlePlanWrite } from '../netlify/functions/plan-write.mjs';
import { createPlanAccessHandler } from '../netlify/functions/plan-access.mjs';
import { createEventPageHandler } from '../netlify/functions/event-page.mjs';
import { createPlanRsvpHandler } from '../netlify/functions/plan-rsvp.mjs';
import { planEventData } from '../netlify/functions/utils/plan-event.mjs';
import { createSharedPlanPeople } from '../netlify/functions/utils/shared-plan-people.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { planRsvps } from '../netlify/functions/utils/shared-plan-rsvps.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';
import { createPusherAuthHandler } from '../netlify/functions/pusher-auth.js';

process.env.JWT_SECRET = 'test-secret';
const planId = 'recPlan1111111111', storeId = 'recStore111111111';
const owner = 'recOwner111111111', editor = 'recEditor11111111', guest = 'recGuest111111111', visitor = 'recVisitor1111111', staff = 'recStaff111111111';
const token = id => `Bearer ${jwt.sign({ userId: id, email: `${id}@example.test`.toLowerCase(), name: id }, 'test-secret')}`;
const request = (path, method, body, user) => new Request(`https://example.test/api/${path}`, { method, headers: user ? { authorization: token(user) } : { 'x-plan-guest': 'user-1-abc' },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) });

/** A plan, and a small stand-in for the tables these endpoints use. */
function world(context, { collaborators = [owner, editor, guest], invites = [] } = {}) {
    const plan = { id: planId, fields: { Name: 'Picnic', Collaborators: collaborators, Stores: [storeId], 'Items with Variations': JSON.stringify({
        lockedInItems: { recItem1111111111: { quantity: 1 } }, planActivity: collaborators.length ? { createdBy: owner } : undefined }) } };
    const messages = { recOpen11111111111: { SessionID: [planId], Content: 'Open' }, recSecret11111111: { SessionID: [planId], Content: 'Secret' } };
    const tables = { guests: new Map(collaborators.includes(guest) ? [[guest, null]] : []), shares: new Set(['recOpen11111111111']) };
    const log = [];
    const joinedAt = new Date().toISOString(), lockedAt = new Date(Date.now() + 1).toISOString();
    const query = async (sql, params = []) => {
        const has = text => sql.includes(text);
        if (has('INSERT INTO plan_guests')) { log.push('guest'); for (const id of params[1]) tables.guests.set(id, params[2]); }
        else if (has('json_agg')) return { rows: [{ guests: [...tables.guests].map(([user_id, locked]) => ({ user_id, added_at: joinedAt, locked_at: locked ? lockedAt : null })),
            shares: [...tables.shares].map(record_id => ({ record_id, shared_by: null, created_at: joinedAt })) }] };
        else if (has('FROM plan_guests g JOIN')) return { rows: invites.includes(params[2]) && tables.guests.has(params[1]) && !tables.guests.get(params[1]) ? [{}] : [] };
        else if (has('DELETE FROM plan_guests')) tables.guests.delete(params[1]);
        else if (has('FROM plan_guests WHERE user_id')) return { rows: tables.guests.has(params[0]) ? [{ plan_id: planId, added_at: joinedAt, locked_at: null }] : [] };
        else if (has('SELECT user_id FROM plan_guests')) return { rows: [...tables.guests.keys()].map(user_id => ({ user_id })) };
        else if (has('SELECT 1 FROM plan_guests')) return { rows: tables.guests.has(params[1]) ? [{}] : [] };
        else if (has('FROM plan_email_invites')) return { rows: invites.includes(params[1]) ? [{}] : [] };
        else if (has('INSERT INTO plan_guest_shares')) params[1].forEach(id => tables.shares.add(id));
        else if (has('DELETE FROM plan_guest_shares')) tables.shares.delete(params[1]);
        else if (has('FROM plan_guest_shares')) return { rows: [...tables.shares].map(record_id => ({ record_id })) };
        else if (has('SELECT 1 FROM plan_replay_events')) return { rows: [{}] };
        return { rows: [] };
    };
    const pool = { query, connect: async () => ({ query, release() {} }) };
    context.mock.method(globalThis, 'fetch', async (url, options = {}) => {
        const [table, id] = new URL(url).pathname.split('/').slice(3);
        if (table === 'Collaborator_Permissions') return Response.json({ records: [] });
        if (table === 'Stores') return Response.json({ id, fields: { PublishPermission: [staff] } });
        if (table === 'Sessions') {
            if (options.method === 'PATCH') { log.push('saved'); Object.assign(plan.fields, JSON.parse(options.body).fields); }
            return Response.json(plan);
        }
        if (table === 'Messages' && options.method === 'POST') {
            const { fields } = JSON.parse(options.body).records[0];
            return Response.json({ records: [{ id: 'recNew11111111111', fields }] });
        }
        if (table === 'Messages') return Response.json({ id, fields: messages[id] });
        return Response.json({}, { status: 404 });
    });
    const write = (method, body, user) => handlePlanWrite(request('plan-write', method, { operationId: randomUUID(), ...body }, user), pool);
    const join = user => write('PATCH', { table: 'Sessions', record: planId, data: { fields: { Collaborators: [...plan.fields.Collaborators, user] } } }, user);
    const say = (fields, user) => write('POST', { table: 'Messages', data: { records: [{ fields: { SessionID: [planId], Content: 'Hi', SenderID: user || 'user-1-abc', ...fields } }] } }, user);
    return { plan, tables, log, pool, write, join, say };
}

test('joining by link makes a guest, recorded before they are added; editors by invitation and shop staff are not', async context => {
    const link = world(context);
    assert.equal((await link.join(visitor)).status, 200);
    assert.deepEqual(link.log, ['guest', 'saved']);
    assert.ok(link.tables.guests.has(visitor));

    const invited = world(context, { invites: [`${visitor}@example.test`.toLowerCase()] });
    assert.equal((await invited.join(visitor)).status, 200);
    assert.equal(invited.tables.guests.has(visitor), false);
    await invited.join(staff);
    assert.equal(invited.tables.guests.has(staff), false);

    // The first person to sign in to a plan made while signed out owns the work on it.
    const fresh = world(context, { collaborators: [] });
    assert.equal((await fresh.join(visitor)).status, 200);
    assert.equal(fresh.tables.guests.size, 0);
});

test('a guest’s save keeps only their reactions, and they cannot touch tasks', async context => {
    const { plan, write } = world(context);
    const save = user => write('PATCH', { table: 'Sessions', record: planId, data: { fields: { Name: 'Hijacked',
        'Items with Variations': JSON.stringify({ lockedInItems: {}, planActivity: { createdBy: owner }, itemReactions: { recItem1111111111: { [user]: ['🎉'], [owner]: ['🤢'] } } }) } } }, user);
    assert.equal((await save(guest)).status, 200);
    const saved = JSON.parse(plan.fields['Items with Variations']);
    assert.equal(plan.fields.Name, 'Picnic');
    assert.deepEqual(saved.lockedInItems, { recItem1111111111: { quantity: 1 } });
    assert.deepEqual(saved.itemReactions, { recItem1111111111: { [guest]: ['🎉'] } });
    assert.equal((await write('POST', { table: 'Tasks', data: { records: [{ fields: { Name: 'x', ProjectId: [planId] } }] } }, guest)).status, 403);
    assert.equal((await save(editor)).status, 200);
    assert.equal(plan.fields.Name, 'Hijacked');
});

test('only collaborators change an event’s page, and nothing else in its plan changes', async context => {
    const { plan, pool, log } = world(context);
    const handler = createEventPageHandler({ getPool: () => pool });
    const before = { ...JSON.parse(plan.fields['Items with Variations']), guestPage: { join: 'ticket', tickets: { general: { price: 25, onSale: true } }, items: { recItem1111111111: 'behind' }, style: 'citrus', sway: '20-80' } };
    plan.fields['Items with Variations'] = JSON.stringify(before);
    const stored = () => JSON.parse(plan.fields['Items with Variations']);
    const save = (body, user) => handler(request('event-page', 'POST', { planId, operationId: randomUUID(), ...body }, user));
    const may = async user => (await (await handler(request(`event-page?planId=${planId}`, 'GET', null, user))).json()).canEdit;
    assert.deepEqual([await may(owner), await may(editor), await may(guest), await may(visitor), await may(null)], [true, true, false, false, false]);

    const choices = { style: 'garden-party', sway: '', page: { layout: 'cover', tagline: 'Hi', evil: 1 } };
    assert.deepEqual(await Promise.all([guest, visitor, null].map(async user => (await save(choices, user)).status)), [403, 403, 401]);
    assert.equal((await save({ ...choices, style: 'url(evil)' }, editor)).status, 400);
    assert.deepEqual([stored(), log], [before, []]);

    const response = await save(choices, editor);
    assert.deepEqual(await response.json(), { style: 'garden-party', sway: '', page: { layout: 'cover', tagline: 'Hi' } });
    const { sway, ...page } = before.guestPage;
    assert.deepEqual(stored(), { ...before, guestPage: { ...page, style: 'garden-party', page: { layout: 'cover', tagline: 'Hi' } } });
    // Back to the store's look and the page as it comes: nothing of either is left.
    await save({ style: '', sway: '20-80', page: { layout: 'side' } }, owner);
    const { style, ...plain } = page;
    assert.deepEqual(stored(), { ...before, guestPage: plain });
});

test('someone who left and came back by link can react as a guest, and change nothing else', async context => {
    const { plan, write } = world(context);
    const before = { ...JSON.parse(plan.fields['Items with Variations']), leftCollaborators: [guest], itemReactions: { recItem1111111111: { [owner]: ['👍'] } } };
    plan.fields['Items with Variations'] = JSON.stringify(before);
    const save = (reactions, extra = {}) => write('PATCH', { table: 'Sessions', record: planId, data: { fields: { Name: 'Hijacked', Stores: null,
        'Items with Variations': JSON.stringify({ ...before, leftCollaborators: undefined, lockedInItems: {}, itemReactions: { recItem1111111111: reactions }, ...extra }) } } }, guest);
    const stored = () => JSON.parse(plan.fields['Items with Variations']);

    assert.equal((await save({ [owner]: ['🤢'], [guest]: ['🎉'] })).status, 200);
    assert.deepEqual(stored(), { ...before, itemReactions: { recItem1111111111: { [owner]: ['👍'], [guest]: ['🎉'] } } });
    assert.equal(plan.fields.Name, 'Picnic');
    // Taking the reaction back is saved too. A save without a reaction of theirs is refused, not silently dropped.
    assert.equal((await save({ [owner]: ['👍'] })).status, 200);
    assert.deepEqual(stored(), before);
    assert.equal((await save({ [owner]: ['👍'] })).status, 403);
    assert.equal((await save({ [owner]: ['🤢'] })).status, 403);
    assert.deepEqual(stored(), before);
});

test('a guest can leave a plan', async context => {
    const { plan, write } = world(context);
    const data = { ...JSON.parse(plan.fields['Items with Variations']), lockedInItems: {}, leftCollaborators: [guest] };
    assert.equal((await write('PATCH', { table: 'Sessions', record: planId, data: { fields: { Collaborators: [owner, editor], 'Items with Variations': JSON.stringify(data) } } }, guest)).status, 200);
    assert.deepEqual(plan.fields.Collaborators, [owner, editor]);
    const saved = JSON.parse(plan.fields['Items with Variations']);
    assert.deepEqual([saved.leftCollaborators, Object.keys(saved.lockedInItems)], [[guest], ['recItem1111111111']]);
});

test('what guests write is shared with guests; collaborators’ chats stay private; guests cannot answer private chats', async context => {
    for (const user of [guest, null]) {
        const { tables, say } = world(context);
        assert.equal((await say({}, user)).status, 200);
        assert.ok(tables.shares.has('recNew11111111111'));
        assert.equal((await say({ ParentMessageID: 'recOpen11111111111' }, user)).status, 200);
        assert.equal((await say({ ParentMessageID: 'recSecret11111111' }, user)).status, 403);
    }
    const { tables, say } = world(context);
    assert.equal((await say({}, editor)).status, 200);
    assert.equal(tables.shares.has('recNew11111111111'), false);
    assert.equal((await say({ ParentMessageID: 'recSecret11111111' }, editor)).status, 200);
});

test('plan access: collaborators share, owners change roles, guests see only their role and who is on the plan', async context => {
    const { tables, pool, plan } = world(context, { invites: [`${guest}@example.test`.toLowerCase()] });
    const handler = createPlanAccessHandler({ getPool: async () => pool, load: async () => plan, people: createSharedPlanPeople({ open: memoryBlobs() }) });
    const call = async (body, user) => { const response = await handler(request('plan-access', 'POST', { sessionId: planId, ...body }, user)); return [response.status, await response.json()]; };
    const asGuest = { role: 'guest', guests: [guest], members: [owner, editor, guest] };
    assert.deepEqual(await call({}, visitor), [200, asGuest]);
    assert.deepEqual(await call({}), [200, asGuest]);
    assert.equal((await call({ action: 'share', ids: ['recSecret11111111'], shared: true }, visitor))[0], 403);
    assert.deepEqual((await call({ action: 'share', ids: ['recSecret11111111'], shared: true }, editor))[1].shared, ['recOpen11111111111', 'recSecret11111111']);
    assert.equal((await call({ action: 'set-role', userId: guest, guest: false }, editor))[0], 403);
    // An editor invitation lifts a guest, but not once an owner has made them a guest.
    assert.equal((await call({}, guest))[1].role, 'editor');
    assert.deepEqual((await call({ action: 'set-role', userId: guest, guest: true }, owner))[1].guests, [guest]);
    assert.equal((await call({}, guest))[1].role, 'guest');
    assert.equal((await call({ action: 'set-role', userId: owner, guest: true }, owner))[0], 400);
    assert.equal((await call({ action: 'set-role', userId: guest, guest: false }, owner))[0], 200);
    assert.equal(tables.guests.size, 0);
});

test('plan RSVPs: owners open them, guests answer, and the reply says whether the email went out', async context => {
    const { pool, plan } = world(context);
    const emails = [];
    let failing = false;
    const handler = createPlanRsvpHandler({ getPool: async () => pool, load: async () => plan, rsvps: planRsvps({ records: sharedRecords('rsvps', memoryBlobs()), getPool: async () => pool }), sendEmail: async (_, actor, response) => { if (failing) throw new Error('no'); emails.push([actor.id, response]); return true; } });
    const call = async (method, body, user) => { const response = await handler(request(`plan-rsvp${method === 'GET' ? `?sessionId=${planId}` : ''}`, method, { sessionId: planId, ...body }, user)); return [response.status, await response.json()]; };
    context.mock.method(console, 'error', () => {});
    assert.equal((await call('POST', { response: 'yes' }, guest))[0], 409);
    assert.equal((await call('PUT', { open: true }, guest))[0], 403);
    assert.equal((await call('PUT', { open: true }, owner))[1].open, true);
    assert.equal((await call('POST', { response: 'yes' }))[0], 401);
    const [, yes] = await call('POST', { response: 'yes', partySize: 3 }, guest);
    assert.deepEqual([yes.counts, yes.mine, yes.emailed], [{ yes: 3, maybe: 0, no: 0 }, { response: 'yes', partySize: 3 }, true]);
    assert.equal((await call('POST', { response: 'yes', partySize: 2 }, guest))[1].emailed, undefined);
    failing = true;
    const [status, maybe] = await call('POST', { response: 'maybe' }, guest);
    assert.deepEqual([status, maybe.emailed, maybe.counts.maybe], [200, false, 1]);
    assert.deepEqual(emails, [[guest, 'yes']]);
    assert.deepEqual((await call('GET'))[1].responses, []);
    assert.equal((await call('GET', {}, owner))[1].responses[0].name, guest);
    assert.deepEqual((await call('POST', { response: null }, guest))[1].counts, { yes: 0, maybe: 0, no: 0 });
    // Once tickets are on sale, going means having one. The team doesn't need one.
    plan.fields['Items with Variations'] = JSON.stringify({ planActivity: { createdBy: owner }, guestPage: { join: 'ticket', tickets: { general: { price: 20, onSale: true } } } });
    assert.match((await call('POST', { response: 'yes' }, guest))[1].error, /ticketed/);
    assert.equal((await call('POST', { response: 'no' }, guest))[0], 200);
    assert.equal((await call('POST', { response: 'yes' }, owner))[0], 200);
});

test('an answer from an invitation counts without signing in, and becomes the account’s later', async context => {
    process.env.JWT_SECRET ||= 'test-only';
    const { signRsvpLink } = await import('../netlify/functions/utils/rsvp-links.mjs');
    const { plan } = world(context);
    const invited = new Set(['ann@example.test', 'bob@example.test']);
    const pool = { query: async (sql, [, email]) => ({ rows: sql.includes('plan_email_invites WHERE session_id = $1 AND email') && invited.has(email) ? [{}] : [] }) };
    const users = { 'bob@example.test': { id: guest, email: 'bob@example.test', name: 'Bob' } };
    const lists = { RSVPs: [], RSVPMaybe: [], RSVPNo: [] };
    const stopped = []; const emails = [];
    const { eventAnswer } = await import('../netlify/functions/utils/event-answers.mjs');
    const handler = createPlanRsvpHandler({ getPool: async () => pool, load: async () => plan, readRole: async actor => (actor?.id === owner ? 'owner' : 'guest'), rsvps: planRsvps({ records: sharedRecords('rsvps', memoryBlobs()), getPool: async () => pool }),
        sendEmail: async (_, person, response) => { emails.push([person.email, response]); return true; }, findUser: async email => users[email] || null, stop: async (id, email) => { stopped.push(email); },
        loadEvent: async () => ({ id: 'recEvent111111111', fields: lists }),
        saveEvent: async (eventId, userId, response) => { for (const [answer, field] of [['yes', 'RSVPs'], ['maybe', 'RSVPMaybe'], ['no', 'RSVPNo']]) lists[field] = [...lists[field].filter(id => id !== userId), ...(answer === response ? [userId] : [])]; return { eventId, fields: { ...lists } }; } });
    const token = (id, email) => `Bearer ${jwt.sign({ userId: id, email, name: 'Ann' }, process.env.JWT_SECRET)}`;
    const call = async (method, body = {}, { link = null, auth = null } = {}) => {
        const response = await handler(new Request(`https://example.test/api/plan-rsvp${method === 'GET' ? `?sessionId=${planId}` : ''}`, { method, headers: { ...(auth && { Authorization: auth }), ...(link && method === 'GET' && { 'X-Rsvp-Link': link }) }, ...(method !== 'GET' && { body: JSON.stringify({ sessionId: planId, ...(link && { link }), ...body }) }) }));
        return [response.status, await response.json()];
    };
    const [annLink, bobLink, noLink] = ['ann@example.test', 'bob@example.test', 'zed@example.test'].map(email => signRsvpLink(planId, email));
    assert.equal((await call('POST', { response: 'yes' }, { link: annLink }))[0], 409, 'RSVPs are off');
    await call('PUT', { open: true }, { auth: token(owner, 'host@example.test') });
    const [status, yes] = await call('POST', { response: 'yes', partySize: 2 }, { link: annLink });
    assert.deepEqual([status, yes.mine, yes.counts.yes, yes.emailed, yes.responses], [200, { response: 'yes', partySize: 2 }, 2, true, []]);
    assert.equal((await call('POST', { response: 'yes' }, { link: noLink }))[0], 403, 'not invited');
    assert.equal((await call('POST', { response: 'yes' }, { link: signRsvpLink('recOther111111111', 'ann@example.test') }))[0], 400);
    assert.equal((await call('POST', { response: 'yes' }, { link: `${annLink}x` }))[0], 400);
    assert.equal((await call('GET', {}, { link: annLink }))[1].mine.response, 'yes');
    // Someone who has an account answers as that account, and the host sees which invitation it was.
    await call('POST', { response: 'maybe' }, { link: bobLink });
    const seen = (await call('GET', {}, { auth: token(owner, 'host@example.test') }))[1];
    assert.deepEqual(seen.responses.map(({ userId, email }) => [userId.replace(/-.*/, ''), email]), [['email', 'ann@example.test'], [guest, 'bob@example.test']]);
    assert.ok(!JSON.stringify((await call('GET', {}, { auth: token(guest, 'bob@example.test') }))[1]).includes('@'), 'guests don’t');
    // Ann makes an account: the answer moves to it, once.
    const annId = 'recAnn11111111111';
    const moved = (await call('GET', {}, { auth: token(annId, 'ann@example.test') }))[1];
    assert.deepEqual([moved.mine, moved.counts], [{ response: 'yes', partySize: 2 }, { yes: 2, maybe: 1, no: 0 }]);
    assert.deepEqual((await call('POST', { response: 'no' }, { auth: token(annId, 'ann@example.test') }))[1].counts, { yes: 0, maybe: 1, no: 1 });
    // Once it is a published event, an account's answer goes on the event.
    plan.fields.LinkedItem = ['recEvent111111111'];
    const event = (await call('POST', { response: 'no' }, { link: bobLink }))[1];
    assert.deepEqual([event.mine.response, event.counted, eventAnswer({ fields: lists }, guest)], ['no', true, 'no']);
    // Stopping reminders takes the page, or a mail program's own button; opening the address alone does nothing.
    const ask = method => handler(new Request(`https://example.test/api/plan-rsvp?stop=${encodeURIComponent(annLink)}`, { method, ...(method === 'POST' && { body: 'List-Unsubscribe=One-Click' }) }));
    const opened = await ask('GET');
    assert.equal(opened.status, 302);
    assert.match(opened.headers.get('location'), /reminders=off/);
    assert.deepEqual(stopped, []);
    assert.equal((await ask('POST')).status, 200);
    await call('POST', { reminders: false }, { link: annLink });
    assert.deepEqual(stopped, ['ann@example.test', 'ann@example.test']);
    assert.deepEqual(emails, [['ann@example.test', 'yes'], ['bob@example.test', 'maybe']]);
});

test('a paid ticket is an RSVP, until it is refunded or they say they can’t go', async context => {
    const { pool, plan } = world(context);
    plan.fields['Items with Variations'] = JSON.stringify({ planActivity: { createdBy: owner }, guestPage: { join: 'ticket', tickets: { general: { price: 20, onSale: true } } } });
    const order = (id, changes) => ({ id, name: id, email: `${id}@example.test`, quantity: 2, status: 'paid', createdAt: '2026-01-01T00:00:00.000Z', ...changes });
    const orders = [order('a', { userId: guest }), order('b', {}), order('c', { status: 'pending' }), order('d', { status: 'refunded' }), order('e', { test: true }), order('f', { email: 'b@example.test', quantity: 1 })];
    const ticketOrders = sharedRecords('tickets', memoryBlobs());
    await ticketOrders.change(planId, () => ({ orders }));
    const handler = createPlanRsvpHandler({ getPool: async () => pool, load: async () => plan, rsvps: planRsvps({ records: sharedRecords('rsvps', memoryBlobs()), getPool: async () => pool }), sendEmail: async () => true, ticketOrders });
    const call = async (method, body, user) => { const response = await handler(request(`plan-rsvp${method === 'GET' ? `?sessionId=${planId}` : ''}`, method, { sessionId: planId, ...body }, user)); return response.json(); };
    await call('PUT', { open: true }, owner);
    const seen = await call('GET', {}, owner);
    assert.deepEqual(seen.counts, { yes: 5, maybe: 0, no: 0 });
    assert.deepEqual(seen.responses.map(({ userId, partySize, email }) => [userId, partySize, email]), [[guest, 2, undefined], ['ticket-b', 3, 'b@example.test']]);
    const theirs = await call('GET', {}, guest);
    assert.deepEqual(theirs.mine, { response: 'yes', partySize: 2, ticket: true });
    assert.ok(theirs.responses.every(({ email }) => !email), 'addresses are for the hosts');
    assert.deepEqual((await call('POST', { response: 'no' }, guest)).mine, { response: 'no', partySize: 1, ticket: true });
    assert.deepEqual((await call('POST', { response: null }, guest)).mine, { response: 'yes', partySize: 2, ticket: true });
    await ticketOrders.change(planId, record => ({ orders: record.orders.map(each => ({ ...each, status: 'refunded' })) }));
    assert.deepEqual((await call('GET', {}, guest)).counts, { yes: 0, maybe: 0, no: 0 });
});

test('the confirmation email links to the plan', () => {
    const data = planEventData({ id: planId, fields: { Name: 'Picnic', Date: '2026-12-30T00:00:00.000Z', 'Items with Variations': '{"eventDetails":{"startTime":"5:00 PM","duration":"3"}}' } }, 'https://example.test');
    assert.deepEqual([data.date, data.time, data.duration, data.wtfLink], ['2026-12-30', '5:00 PM', 3, `https://example.test/?session=${planId}&view=present`]);
});

test('private realtime channels are for collaborators; the presence channel is unchanged', async () => {
    let role = 'guest';
    const handler = createPusherAuthHandler({ authorize: (_, channel) => ({ auth: channel }), load: async () => ({}), readRole: async () => role });
    const ask = async channel => (await handler(new Request('https://example.test/', { method: 'POST', body: new URLSearchParams({ socket_id: '1.1', channel_name: channel }) }))).status;
    assert.equal(await ask(`private-plan-team-${planId}`), 403);
    assert.equal(await ask(`private-project-${planId}`), 403);
    assert.equal(await ask('private-plan-team-other'), 403);
    assert.equal(await ask(`presence-session-${planId}`), 200);
    assert.equal(await ask('private-auth-abc'), 200);
    role = 'editor';
    assert.equal(await ask(`private-plan-team-${planId}`), 200);
});

test('the guest version of a plan is what a guest’s save answers with, and is never saved over the plan', async context => {
    const { plan, write } = world(context);
    const whole = { lockedInItems: { recItem1111111111: { quantity: 1, overridePrice: 9 }, recStaff11111111: { quantity: 1 } }, planActivity: { createdBy: owner },
        itemReactions: { recStaff11111111: { [guest]: ['👀'] } }, guestPage: { join: 'ticket', items: { recStaff11111111: 'behind' } } };
    plan.fields['Items with Variations'] = JSON.stringify(whole);
    const save = (data, user) => write('PATCH', { table: 'Sessions', record: planId, data: { fields: { 'Items with Variations': JSON.stringify(data) } } }, user);
    const trimmed = { lockedInItems: { recItem1111111111: { quantity: 1 } }, planActivity: { createdBy: owner }, guestPage: { join: 'ticket' }, guestCopy: true };

    const answer = await save({ ...trimmed, itemReactions: { recItem1111111111: { [guest]: ['🎉'] } } }, guest);
    assert.equal(answer.status, 200);
    assert.ok(!JSON.stringify(await answer.json()).includes('recStaff'));
    const stored = JSON.parse(plan.fields['Items with Variations']);
    assert.deepEqual([stored.lockedInItems, stored.guestPage, stored.guestCopy], [whole.lockedInItems, whole.guestPage, undefined]);
    assert.deepEqual(stored.itemReactions, { recStaff11111111: { [guest]: ['👀'] }, recItem1111111111: { [guest]: ['🎉'] } });

    assert.equal((await save(trimmed, editor)).status, 409);
    assert.deepEqual(JSON.parse(plan.fields['Items with Variations']), stored);
    const own = await save({ ...stored, goalItems: ['recItem1111111111'] }, owner);
    assert.equal(own.status, 200);
    assert.ok(JSON.stringify(await own.json()).includes('recStaff'));
});

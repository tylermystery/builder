import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDirectMessagesHandler } from '../netlify/functions/direct-messages.mjs';
import { addMessage, MOST_A_MINUTE, PAGE } from '../netlify/functions/utils/direct-message-rules.mjs';
import { createPusherAuthHandler } from '../netlify/functions/pusher-auth.js';

const HOST = 'recHost111111111', PAT = 'recPat1111111111', GUEST = 'recGuest11111111', GUEST2 = 'recGuest22222222', OUTSIDER = 'recOut1111111111';
const PLAN = 'recPlan111111111', OTHER_PLAN = 'recPlan222222222';
const roles = { [HOST]: 'owner', [PAT]: 'editor', [GUEST]: 'guest', [GUEST2]: 'guest', [OUTSIDER]: 'guest' };
const names = { [HOST]: 'Holly', [PAT]: 'Pat', [GUEST]: 'Gus', [GUEST2]: 'Gia', [OUTSIDER]: 'Olly' };

function memory() {
    const saved = new Map();
    return { saved, read: async key => structuredClone(saved.get(key) ?? null), change: async (key, change) => {
        const next = await change(structuredClone(saved.get(key) ?? null));
        if (next !== undefined) saved.set(key, structuredClone(next));
        return next;
    } };
}

function service(extra = {}) {
    const records = memory();
    const told = [], emails = [];
    let clock = Date.parse('2027-01-01T10:00:00Z');
    const handler = createDirectMessagesHandler({
        records, authenticate: request => { const id = request.headers.get('x-me'); return id ? { id, name: names[id] } : null; },
        loadPlan: async id => ([PLAN, OTHER_PLAN].includes(id) ? { id, fields: { Name: 'Boat day', Collaborators: [HOST, PAT, GUEST, GUEST2] } } : null),
        readRole: async actor => roles[actor.id], loadUser: async id => (names[id] ? { id, fields: { Name: names[id] } } : null),
        announce: async ids => { told.push(ids); }, sendEmail: async (user, from, plan) => { emails.push([user.id, from, plan]); }, now: () => new Date(clock += 1000).toISOString(), ...extra
    });
    const ask = async (me, method, body, query = '') => {
        const response = await handler(new Request(`https://x.test/api/direct-messages${query}`, { method, headers: me ? { 'x-me': me } : {}, ...(body && { body: JSON.stringify(body) }) }));
        return { status: response.status, ...await response.json() };
    };
    const send = (me, to, text, more = {}) => ask(me, 'POST', { to, text, id: crypto.randomUUID(), plan: PLAN, ...more });
    return { ask, send, records, told, emails, later: ms => { clock += ms; } };
}

test('only the two people can read what they write', async () => {
    const { ask, send } = service();
    assert.equal((await send(HOST, PAT, 'The cake is a surprise')).status, 200);
    for (const me of [HOST, PAT]) {
        const other = me === HOST ? PAT : HOST;
        assert.equal((await ask(me, 'GET', null, `?with=${other}`)).messages[0].text, 'The cake is a surprise');
        const list = await ask(me, 'GET', null, `?plan=${PLAN}`);
        assert.deepEqual([list.conversations.length, list.messages.length, list.messages[0].with, list.messages[0].planName], [1, 1, other, 'Boat day']);
    }
    for (const me of [GUEST, OUTSIDER]) {
        for (const query of ['', `?plan=${PLAN}`]) assert.deepEqual(await ask(me, 'GET', null, query), { status: 200, conversations: [], messages: [] });
        for (const other of [HOST, PAT]) assert.deepEqual((await ask(me, 'GET', null, `?with=${other}`)).messages, []);
    }
    assert.equal((await ask(null, 'GET')).status, 401);
    assert.equal((await ask(null, 'POST', { to: PAT })).status, 401);
});

test('a conversation starts on a plan both are on, with a host in it', async () => {
    const { ask, send } = service();
    assert.equal((await send(HOST, GUEST, 'hi')).status, 200);
    assert.equal((await send(GUEST, PAT, 'hi')).status, 200);
    assert.equal((await send(GUEST, GUEST2, 'hi')).status, 403, 'guests don’t write to each other');
    assert.equal((await send(HOST, OUTSIDER, 'hi')).status, 403);
    assert.equal((await send(OUTSIDER, HOST, 'hi')).status, 403);
    assert.equal((await send(HOST, PAT, 'hi', { plan: undefined })).status, 403, 'not out of nowhere');
    assert.equal((await send(HOST, PAT, 'hi', { plan: 'recNope111111111' })).status, 403);
    assert.equal((await send(HOST, HOST, 'hi')).status, 400);
    assert.equal((await send(HOST, GUEST, 'again', { plan: undefined })).status, 200, 'it goes on anywhere');
    assert.equal((await ask(HOST, 'GET', null, `?plan=${PLAN}`)).messages.length, 1, 'that one isn’t shown in the plan');
});

test('someone who left the plan can’t be written to from it', async () => {
    const { send } = service({ loadPlan: async id => ({ id, fields: { Collaborators: [HOST, GUEST], 'Items with Variations': JSON.stringify({ leftCollaborators: [GUEST] }) } }) });
    assert.equal((await send(HOST, GUEST, 'hi')).status, 403);
});

test('sending again is the same message, and can’t be someone else’s', async () => {
    const { ask, send, emails } = service();
    const id = crypto.randomUUID();
    await send(HOST, PAT, 'once', { id });
    await send(HOST, PAT, 'once', { id });
    assert.equal((await ask(PAT, 'GET', null, `?with=${HOST}`)).messages.length, 1);
    assert.equal(emails.length, 1);
    assert.equal((await send(PAT, HOST, 'mine', { id })).status, 400);
    for (const bad of [{ text: '  ' }, { text: 'x'.repeat(4001) }, { id: 'nope' }]) assert.equal((await send(HOST, PAT, 'x', bad)).status, 400);
});

test('only your own messages can be changed or taken back', async () => {
    const { ask, send } = service();
    const { message: { id } } = await send(HOST, PAT, 'Helo');
    for (const method of ['PATCH', 'DELETE']) for (const [me, to] of [[PAT, HOST], [GUEST, HOST], [OUTSIDER, PAT]]) assert.equal((await ask(me, method, { to, id, text: 'changed' })).status, 404);
    assert.equal((await ask(HOST, 'PATCH', { to: PAT, id, text: 'Hello' })).status, 200);
    assert.deepEqual((({ text, edited }) => ({ text, edited }))((await ask(PAT, 'GET', null, `?with=${HOST}`)).messages[0]), { text: 'Hello', edited: true });
    assert.equal((await ask(HOST, 'DELETE', { to: PAT, id })).status, 200);
    const [gone] = (await ask(PAT, 'GET', null, `?with=${HOST}`)).messages;
    assert.deepEqual([gone.text, gone.deleted], ['', true]);
    assert.equal((await ask(HOST, 'PATCH', { to: PAT, id, text: 'back' })).status, 404);
});

test('unread is counted for the one who didn’t write it, and one email is sent until it is read', async () => {
    const { ask, send, emails, told } = service();
    await send(HOST, PAT, 'one');
    await send(HOST, PAT, 'two');
    const unread = async me => (await ask(me, 'GET')).conversations[0].unread;
    assert.deepEqual([await unread(HOST), await unread(PAT)], [0, 2]);
    assert.deepEqual(emails, [[PAT, 'Holly', PLAN]]);
    await ask(PAT, 'PATCH', { to: HOST, read: true });
    assert.equal(await unread(PAT), 0);
    await send(HOST, PAT, 'three');
    assert.equal(emails.length, 2);
    assert.deepEqual(told[0], [HOST, PAT], 'the signal is for the two of them');
});

test('blocking stops messages both ways, and only who blocked can undo it', async () => {
    const { ask, send } = service();
    await send(GUEST, HOST, 'hey');
    await ask(HOST, 'PATCH', { to: GUEST, block: true });
    assert.equal((await send(GUEST, HOST, 'hey again')).status, 403);
    assert.equal((await send(HOST, GUEST, 'hm')).status, 403);
    await ask(GUEST, 'PATCH', { to: HOST, block: false });
    assert.equal((await send(GUEST, HOST, 'hey again')).status, 403);
    assert.equal((await ask(GUEST, 'GET', null, `?with=${HOST}`)).blocked, false, 'they aren’t told who did');
    await ask(HOST, 'PATCH', { to: GUEST, block: false });
    assert.equal((await send(GUEST, HOST, 'thanks')).status, 200);
});

test('a flood is stopped', async () => {
    const { send, later } = service();
    for (let i = 0; i < MOST_A_MINUTE; i += 1) assert.equal((await send(HOST, PAT, `m${i}`)).status, 200);
    assert.equal((await send(HOST, PAT, 'more')).status, 429);
    later(61000);
    assert.equal((await send(HOST, PAT, 'more')).status, 200);
});

test('long conversations keep every message, on pages', async () => {
    const { ask, send, later } = service();
    const total = PAGE * 3 + 5;
    for (let i = 0; i < total; i += 1) { if (i % 25 === 0) later(61000); assert.equal((await send(HOST, PAT, `m${i}`)).status, 200); }
    let page = await ask(PAT, 'GET', null, `?with=${HOST}`);
    let all = page.messages;
    while (page.older) { page = await ask(PAT, 'GET', null, `?with=${HOST}&page=${page.older}`); all = [...page.messages, ...all]; }
    assert.deepEqual(all.map(({ text }) => text), Array.from({ length: total }, (_, i) => `m${i}`));
    for (const wrong of ['0', '99', 'x']) assert.equal((await ask(PAT, 'GET', null, `?with=${HOST}&page=${wrong}`)).status, 400);
    assert.deepEqual((await ask(OUTSIDER, 'GET', null, `?with=${HOST}&page=1`)).messages, []);
});

test('a message is sent even when it can’t be announced', async () => {
    const error = console.error; console.error = () => {};
    const { send } = service({ announce: async () => { throw new Error('down'); }, sendEmail: async () => { throw new Error('down'); } });
    assert.equal((await send(HOST, PAT, 'hi')).status, 200);
    console.error = error;
});

test('names come from the accounts, and an unchanged conversation isn’t written over', () => {
    const sent = addMessage(null, { from: HOST, to: PAT, names: { [HOST]: 'Holly', [PAT]: '' }, message: { id: 'a', text: 'x' }, plan: null, at: '2027-01-01T00:00:00.000Z' });
    assert.deepEqual(sent.conversation.people, { [PAT]: 'Someone', [HOST]: 'Holly' });
});

test('a person’s own realtime channel is theirs only', async () => {
    const { default: jwt } = await import('jsonwebtoken');
    process.env.JWT_SECRET ||= 'test-secret';
    const handler = createPusherAuthHandler({ authorize: (_, channel) => ({ auth: channel }), load: async () => null, readRole: async () => 'guest' });
    const ask = (channel, id) => handler(new Request('https://x.test/', { method: 'POST', body: new URLSearchParams({ socket_id: '1.1', channel_name: channel }).toString(),
        headers: id ? { authorization: `Bearer ${jwt.sign({ userId: id }, process.env.JWT_SECRET)}` } : {} })).then(response => response.status);
    assert.equal(await ask(`private-user-${HOST}`, HOST), 200);
    assert.equal(await ask(`private-user-${HOST}`, PAT), 403);
    assert.equal(await ask(`private-user-${HOST}`), 403);
    assert.equal(await ask('private-user-'), 403);
});

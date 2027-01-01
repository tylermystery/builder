// Who gets which emails by default, changing it from an email without signing in, and being asked once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEmailUpdatesHandler } from '../netlify/functions/email-updates.mjs';
import { ASK_SINCE, frequencyOf, readUpdatesToken, updatesFooter, updatesUrl } from '../netlify/functions/utils/email-updates.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

process.env.JWT_SECRET = 'test-secret';
const old = 'recOld11111111111', fresh = 'recNew11111111111', early = 'recEarly111111111';
const day = offset => new Date(ASK_SINCE + offset * 86400000).toISOString();

function world() {
    const users = { [old]: { createdTime: day(-90), fields: { Email: 'old@<mail>.test' } }, [early]: { createdTime: day(-90), fields: { Email: 'e@mail.test', NotificationFrequency: 'Real-Time' } },
        [fresh]: { createdTime: day(3), fields: { Email: 'new@mail.test', NotificationFrequency: 'Real-Time' } } };
    const handler = createEmailUpdatesHandler({ records: sharedRecords('x', memoryBlobs()), load: async id => users[id] ? { id, ...users[id] } : null,
        save: async (id, choice) => { users[id].fields.NotificationFrequency = choice; }, authenticate: request => request.headers.get('x-user') ? { id: request.headers.get('x-user') } : null });
    const app = async (user, body) => { const response = await handler(new Request('https://site.test/api/email-updates', { method: body ? 'POST' : 'GET', headers: user ? { 'x-user': user } : {}, ...(body && { body: JSON.stringify(body) }) })); return { status: response.status, ...await response.json() }; };
    const link = async (url, form) => { const response = await handler(new Request(url, form ? { method: 'POST', body: new URLSearchParams(form) } : {})); return { status: response.status, text: await response.text() }; };
    return { users, app, link };
}

test('an account that never chose gets the daily summary; a saved choice is kept', () => {
    assert.equal(frequencyOf({ fields: {} }), 'Digest');
    for (const choice of ['None', 'Real-Time']) assert.equal(frequencyOf({ fields: { NotificationFrequency: choice } }), choice);
});

test('the link in an email changes the setting of that person only, and only when a button is pressed', async () => {
    const { users, link } = world();
    const url = updatesUrl('https://site.test', old);
    const shown = await link(url);
    assert.equal(shown.status, 200);
    assert.match(shown.text, /value="Digest" aria-current="true"/);
    assert.ok(shown.text.includes('old@&lt;mail&gt;.test'));
    assert.equal(users[old].fields.NotificationFrequency, undefined, 'opening it changes nothing');
    assert.match((await link(url, { choice: 'Real-Time' })).text, /Saved/);
    assert.equal(users[old].fields.NotificationFrequency, 'Real-Time');
    assert.equal((await link(url, { choice: 'Everything' })).status, 400);
    // A mail program's own unsubscribe button.
    await link(url, { 'List-Unsubscribe': 'One-Click' });
    assert.equal(users[old].fields.NotificationFrequency, 'None');
    for (const bad of [url.replace(old, fresh), `${url}x`, 'https://site.test/api/email-updates?t=']) assert.equal((await link(bad, { choice: 'None' })).status, 400);
    assert.equal(users[fresh].fields.NotificationFrequency, 'Real-Time');
});

test('new accounts, and older ones without a setting, are asked until they answer or close it', async () => {
    const { app } = world();
    assert.deepEqual(await app(fresh), { status: 200, frequency: 'Real-Time', ask: true });
    assert.deepEqual(await app(old), { status: 200, frequency: 'Digest', ask: true });
    assert.equal((await app(early)).ask, false, 'already settled');
    assert.equal((await app(fresh, { choice: 'Real-Time' })).frequency, 'Real-Time');
    assert.equal((await app(fresh)).ask, false);
    await app(old, { later: true });
    assert.deepEqual(await app(old), { status: 200, frequency: 'Digest', ask: false });
    assert.equal((await app(null)).status, 401);
    assert.equal((await app(old, { choice: 'x' })).status, 400);
});

test('emails carry the link and the headers for the unsubscribe button; an address without an account has none', () => {
    const { html, text, headers } = updatesFooter('https://site.test', old, 'Why.');
    assert.ok(html.includes(updatesUrl('https://site.test', old)) && text.includes('turn these off'));
    assert.equal(headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.equal(readUpdatesToken(headers['List-Unsubscribe'].match(/t=([^>]+)/)[1]), old);
    assert.deepEqual(updatesFooter('https://site.test', null, 'Why.'), { html: '', text: '', headers: {} });
});

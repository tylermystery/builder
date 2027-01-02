// /api/auth-start, /api/auth-email and the link page together, for a phone number. Airtable, Twilio,
// the database and Blobs are stand-ins.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import jwt from 'jsonwebtoken';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

Object.assign(process.env, { JWT_SECRET: 'test-secret', AIRTABLE_PAT: 'x', BASE_ID: 'app1', SENDGRID_API_KEY: 'SG.x', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', NETLIFY_DB_URL: '' });
for (const key of ['PUSHER_APP_ID', 'PUSHER_KEY', 'PUSHER_SECRET', 'PUSHER_CLUSTER']) delete process.env[key];
/** The older handlers use require(), which mock.module doesn't reach for packages with a file for each. */
const require = createRequire(import.meta.url);
const standIn = (name, exports) => { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const stores = {};
mock.module('netlify-blobs-conditional', { namedExports: { getStore: ({ name }) => (stores[name] ??= memoryBlobs())(), connectLambda() {} } });

const rows = [];
const pool = { async query(sql, p) {
    if (sql.startsWith('INSERT')) { rows.push({ id: rows.length + 1, channel_id: p[0], email: p[1], token_hash: p[2], code_hash: p[3], poll_key_hash: p[4], expires_at: p[5], phone: p[6], code_kind: p[7], code_attempts: 0, confirmed_at: null, delivered_at: null }); return { rows: [] }; }
    if (sql.includes('FROM email_sign_in_requests WHERE channel_id')) return { rows: rows.filter(row => row.channel_id === p[0]) };
    const row = rows.find(each => (sql.includes('WHERE token_hash') ? each.token_hash : each.id) === p[0]);
    if (!row || row.delivered_at) return { rows: [] };
    if (sql.includes('code_attempts + 1')) row.code_attempts++; else if (sql.includes('SET delivered_at')) row.delivered_at = row.confirmed_at = new Date(); else row.confirmed_at = new Date();
    return { rows: [row] };
} };
standIn('@netlify/database', { getDatabase: () => ({ pool }) });

const users = {}, texts = [];
let compliance = [];
const reply = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
async function outside(address, { method = 'GET', body } = {}) {
    const url = new URL(address);
    if (url.hostname === 'api.airtable.com') {
        const [, , , table, id] = url.pathname.split('/');
        if (table !== 'Users') return reply({ records: [] });
        if (method === 'POST') { const record = { id: `recNew${Object.keys(users).length}`.padEnd(17, '0'), fields: JSON.parse(body).records[0].fields }; users[record.id] = record; return reply({ records: [record] }); }
        return id ? reply(users[id] || {}, users[id] ? 200 : 404) : reply({ records: [] });
    }
    const form = body && Object.fromEntries(body);
    if (url.hostname === 'messaging.twilio.com') return reply(url.pathname.endsWith('Usa2p') ? { compliance } : url.pathname.endsWith('PhoneNumbers') ? { phone_numbers: [{}] } : { services: [{ sid: 'MG1' }] });
    if (url.hostname === 'verify.twilio.com') return reply(url.pathname.endsWith('/VerificationCheck') ? { status: form.Code === '123456' ? 'approved' : 'pending' } : { sid: 'VA1', services: [] });
    if (url.hostname === 'api.twilio.com') { texts.push(form.Body); return reply({ sid: 'SM1' }); }
    throw new Error(`unexpected request to ${url.hostname}`);
}
globalThis.fetch = outside;
standIn('node-fetch', outside);
for (const method of ['log', 'warn', 'error']) mock.method(console, method, () => {});

const handlers = {};
for (const name of ['auth-start', 'auth-email', 'auth-confirm']) handlers[name] = (await import(`../netlify/functions/utils/${name}-handler.js`)).default.handler;
const post = async (name, body) => { const answer = await handlers[name]({ httpMethod: 'POST', headers: { host: 'site.test' }, body: JSON.stringify(body) }); return { http: answer.statusCode, ...JSON.parse(answer.body) }; };
const begin = phone => post('auth-start', { phone, emojis: true });
const pick = ({ channelId, pollKey }) => ({ channelId, pollKey });

test('someone new signs up with only a number, and the same number signs them in again', async () => {
    const asked = await begin('(206) 555-0123');
    assert.deepEqual([asked.http, asked.kind], [200, 'verify']);
    const wrong = await post('auth-email', { action: 'code', ...pick(asked), code: '111111' });
    assert.deepEqual([wrong.http, wrong.attemptsLeft, wrong.token], [400, 4, undefined]);
    const proved = await post('auth-email', { action: 'code', ...pick(asked), code: '123456' });
    assert.equal(proved.status, 'ok');
    assert.equal(proved.token, undefined, 'no account yet');
    assert.equal(Object.keys(users).length, 0);
    const { proof } = proved.newNumber;
    assert.equal((await post('auth-email', { action: 'new-account', proof: 'nope', name: 'Sam' })).error, 'That took a while, so we need to check your number again.');
    assert.match((await post('auth-email', { action: 'new-account', proof, name: ' ' })).error, /Enter a name/);
    const made = await post('auth-email', { action: 'new-account', proof, name: 'Sam' });
    assert.deepEqual([made.user.name, made.user.email, made.user.signInPhone], ['Sam', undefined, '(•••)\u00a0•••-0123']);
    assert.equal(jwt.verify(made.token, 'test-secret').userId, made.user.id);
    assert.equal((await post('auth-email', { action: 'new-account', proof, name: 'Sam again' })).user.id, made.user.id, 'pressed twice');
    assert.equal(Object.keys(users).length, 1);

    const again = await begin('206.555.0123');
    assert.equal((await post('auth-email', { action: 'code', ...pick(again), code: '123456' })).user.id, made.user.id);
});

test('once the campaign is approved the link in the text works too, after a press', async () => {
    compliance = [{ campaign_status: 'VERIFIED', us_app_to_person_usecase: '2FA', has_embedded_links: true }];
    stores['sign-in-numbers'].entries.delete('campaign'); // as an hour later
    const asked = await begin('2065550123');
    assert.equal(asked.kind, 'emoji');
    const token = texts.at(-1).match(/token=([a-f0-9]+)/)[1];
    const page = await handlers['auth-confirm']({ httpMethod: 'GET', headers: {}, queryStringParameters: { token } });
    assert.match(page.body, /Only continue if you just asked to sign in/);
    assert.equal((await post('auth-email', { action: 'status', ...pick(asked) })).status, 'pending', 'opening it isn’t enough');
    await handlers['auth-confirm']({ httpMethod: 'POST', headers: {}, body: `token=${token}` });
    const done = await post('auth-email', { action: 'status', ...pick(asked) });
    assert.deepEqual([done.status, done.user.name], ['confirmed', 'Sam']);
});

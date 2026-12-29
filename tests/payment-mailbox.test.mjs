import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import jwt from 'jsonwebtoken';

const { outputFiles } = await build({
    entryPoints: [new URL('../netlify/functions/utils/payment-mailbox.ts', import.meta.url).pathname], bundle: true, write: false,
    platform: 'node', format: 'cjs', external: ['@netlify/*', 'pg'],
});
const compiled = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(compiled, compiled.exports, (await import('node:module')).createRequire(import.meta.url));
const { finishConnection } = compiled.exports;

async function connect(context, { token = [200, { access_token: 'a', refresh_token: 'r', scope: 'https://www.googleapis.com/auth/gmail.readonly' }], profile = [200, { emailAddress: 'Shop@example.com' }], use } = {}) {
    const signing = randomUUID();
    const env = { CRM_SIGNING_SECRET: signing, CRM_TOKEN_ENCRYPTION_KEY: randomUUID(), GOOGLE_CRM_CLIENT_ID: 'id', GOOGLE_CRM_CLIENT_SECRET: randomUUID(), URL: 'https://example.test' };
    const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    context.after(() => { for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
    const logs = context.mock.method(console, 'error', () => {}).mock;
    context.mock.method(globalThis, 'fetch', async url => {
        const [status, body] = String(url).includes('airtable') ? [200, { fields: { PublishPermission: ['recPublisher000001'] } }] : String(url).includes('oauth2') ? token : profile;
        return Response.json(body, { status });
    });
    const saved = [];
    const queries = [];
    const state = jwt.sign({ use, purpose: 'payment_mailbox_oauth', storeId: 'recStore0000000001', actorId: 'recPublisher000001', from: '2026-01-01T00:00:00Z', timeZone: 'America/Los_Angeles', nonce: createHash('sha256').update('n').digest('hex') }, signing);
    const response = await finishConnection(new Request(`https://example.test/api/email-payments/google/callback?code=c&state=${state}`, { headers: { cookie: 'payment_mailbox_state=n' } }), { query: async (sql, args) => { saved.push(args); queries.push(sql); return { rows: [] }; } }, { change: (pool, storeId, work) => work(pool) });
    const location = new URL(response.headers.get('location'), 'https://example.test');
    return { result: location.searchParams.get('mailbox'), location, queries, saved, log: logs.calls[0]?.arguments[1] };
}

test('connects a mailbox', async context => {
    const { result, saved } = await connect(context);
    assert.equal(result, 'connected');
    assert.equal(saved[0][1], 'shop@example.com');
});

test('a mailbox connected for quotes is not searched for payments', async context => {
    const { location, queries } = await connect(context, { use: 'insights' });
    assert.deepEqual([location.searchParams.get('quotes'), location.hash], ['connected', '#email-insights-section']);
    assert.match(queries[0], /\$8, false\)/);
    assert.doesNotMatch(queries[0], /page_token|history_from = /);
});

test('says when the client ID and secret do not belong together', async context => {
    const { result, saved, log } = await connect(context, { token: [401, { error: 'invalid_client', error_description: 'Unauthorized' }] });
    assert.deepEqual([result, saved.length], ['credentials', 0]);
    assert.deepEqual(log, { step: 'exchange-code', name: 'Error', status: 401, reason: 'invalid_client' });
});

test('says when the Gmail API is off, without logging Google’s full message', async context => {
    const { result, log } = await connect(context, { profile: [403, { error: { message: 'Gmail API has not been used in project 123', errors: [{ reason: 'accessNotConfigured' }] } }] });
    assert.equal(result, 'gmail-off');
    assert.deepEqual(log, { step: 'read-gmail', name: 'Error', status: 403, reason: 'accessNotConfigured' });
});

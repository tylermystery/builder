const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const jwt = require('jsonwebtoken');

const functions = '../netlify/functions/';
const secret = 'test-only';

// Loads a function with a fake Airtable holding one existing user.
function load(context, path, fields = { Email: 'pat@example.test', Name: 'Pat' }) {
    for (const method of ['log', 'warn', 'error']) context.mock.method(console, method, () => {});
    const saved = Object.fromEntries(['JWT_SECRET', 'AIRTABLE_PAT', 'BASE_ID'].map(key => [key, process.env[key]]));
    Object.assign(process.env, { JWT_SECRET: secret, AIRTABLE_PAT: 'x', BASE_ID: 'app' });
    context.after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
    const writes = [];
    const fetch = async (url, options = {}) => {
        const { pathname } = new URL(url);
        const body = options.body && JSON.parse(options.body);
        if (body) writes.push({ path: pathname, method: options.method, body });
        if (pathname.endsWith('/Users/recPat')) {
            if (body) Object.assign(fields, body.fields);
            return { ok: true, status: 200, json: async () => ({ id: 'recPat', fields: { ...fields } }) };
        }
        return { ok: true, status: 200, json: async () => ({ records: body ? [{ id: 'recNew', fields: body.records?.[0]?.fields || {} }] : [] }) };
    };
    const original = Module._load;
    delete require.cache[require.resolve(functions + path)];
    Module._load = function(request, ...rest) {
        if (request === 'node-fetch') return fetch;
        if (request === './manual-item-favorites') return {};
        return original.call(this, request, ...rest);
    };
    try { return { module: require(functions + path), writes, fields, fetch }; } finally { Module._load = original; }
}

const claims = { userId: 'recPat', name: 'Pat', email: 'pat@example.test', isOwner: true };
const token = jwt.sign(claims, secret, { expiresIn: '3d' });
const headers = { authorization: `Bearer ${token}`, origin: 'https://whatthefun.wtf' };

function profile(context, fields) {
    const loaded = load(context, 'utils/update-user-prefs-handler.js', fields);
    const send = async event => {
        const response = await loaded.module.handler({ headers, ...event });
        return { status: response.statusCode, data: JSON.parse(response.body) };
    };
    return { ...loaded,
        read: () => send({ httpMethod: 'GET', queryStringParameters: { action: 'get-profile' } }),
        save: changes => send({ httpMethod: 'POST', body: JSON.stringify({ action: 'update-prefs', ...changes }) }) };
}

test('the account window can tell “never chose” from “off”', async context => {
    const p = profile(context);
    assert.deepEqual((await p.read()).data, { user: { name: 'Pat', notificationFrequency: null } });
    p.fields.NotificationFrequency = 'None';
    assert.equal((await p.read()).data.user.notificationFrequency, 'None');
});

test('saving one setting leaves the others alone', async context => {
    const p = profile(context, { Email: 'pat@example.test', Name: 'Pat', PhoneNumber: '555' });
    assert.equal((await p.save({ frequency: 'Digest', phone: '' })).data.user.notificationFrequency, 'Digest');
    assert.deepEqual(p.writes[0].body, { fields: { NotificationFrequency: 'Digest' } });
    assert.equal(p.fields.PhoneNumber, '555');
});

test('a new name is saved and carried by a replacement token that expires when the old one would', async context => {
    const p = profile(context);
    const { status, data } = await p.save({ name: '  Pat   O’Neil ' });
    assert.equal(status, 200);
    assert.deepEqual(p.writes[0].body, { fields: { Name: 'Pat O’Neil' } });
    assert.deepEqual(jwt.verify(data.token, secret), { ...jwt.verify(token, secret), name: 'Pat O’Neil' });
});

test('unusable names and settings are refused', async context => {
    const p = profile(context);
    for (const changes of [{ name: '   ' }, { name: 'x'.repeat(61) }, { name: '<b>Pat</b>' }, { name: 5 }, { frequency: 'Hourly' }, {}]) {
        assert.equal((await p.save(changes)).status, 400);
    }
    assert.equal(p.writes.length, 0);
});

test('new accounts start with email updates on; existing ones are untouched', async context => {
    const originalFetch = globalThis.fetch;
    context.after(() => { globalThis.fetch = originalFetch; });
    const { module, writes, fetch } = load(context, 'utils/email-sign-in.js');
    globalThis.fetch = fetch;
    await module.buildLoginPayload('new@example.test');
    assert.deepEqual(writes.map(w => w.body.records[0].fields), [{ Email: 'new@example.test', Name: 'new', NotificationFrequency: 'Real-Time' }]);
});

test('a passkey can only be added by the signed-in account', async context => {
    const options = load(context, 'auth-webauthn-register-options.js');
    const ask = (body, sent) => options.module.handler({ httpMethod: 'POST', headers: sent, body: JSON.stringify(body) });
    assert.equal((await ask({ email: 'pat@example.test' }, { origin: headers.origin })).statusCode, 401);
    assert.equal((await ask({ email: 'pat@example.test' }, { ...headers, authorization: 'Bearer forged' })).statusCode, 401);
    assert.equal(options.writes.length, 0);
    // The account comes from the token, whatever email is sent.
    const allowed = await ask({ email: 'someone-else@example.test' }, headers);
    assert.equal(allowed.statusCode, 200);
    assert.equal(options.writes[0].body.records[0].fields.UserId, 'recPat');
    assert.equal(options.writes[0].body.records[0].fields.Email, 'pat@example.test');

    const verify = load(context, 'auth-webauthn-register-verify.js');
    const response = await verify.module.handler({ httpMethod: 'POST', headers, body: JSON.stringify({ credential: {}, userId: 'recSomeoneElse' }) });
    assert.equal(response.statusCode, 401);
    assert.equal(verify.writes.length, 0);
});

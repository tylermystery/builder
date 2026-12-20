const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { verifyAssertion, verifyRegistration } = require('../netlify/functions/utils/webauthn');
const signIn = require('../netlify/functions/utils/email-sign-in');

// ---- Minimal CBOR encoder for building test passkeys ----
function cbor(value) {
    const head = (major, n) => {
        if (n < 24) return Buffer.from([(major << 5) | n]);
        if (n < 256) return Buffer.from([(major << 5) | 24, n]);
        const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b;
    };
    if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
    if (typeof value === 'string') { const b = Buffer.from(value); return Buffer.concat([head(3, b.length), b]); }
    if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
    if (value instanceof Map) return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
    throw new Error('unsupported');
}
const sha = d => crypto.createHash('sha256').update(d).digest();

function makePasskey(rpId) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const cose = new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]);
    const credId = crypto.randomBytes(16);
    const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
    const authData = Buffer.concat([sha(rpId), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), len, credId, cbor(cose)]);
    const attestationObject = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]])).toString('base64url');
    const sign = ({ signRpId = rpId, counter = 5, flags = 0x05 } = {}) => {
        const counterBuf = Buffer.alloc(4); counterBuf.writeUInt32BE(counter);
        const assertionAuthData = Buffer.concat([sha(signRpId), Buffer.from([flags]), counterBuf]);
        const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: 'abc', origin: `https://${rpId}` }));
        const signature = crypto.sign('sha256', Buffer.concat([assertionAuthData, sha(clientDataJSON)]), privateKey);
        return { authenticatorData: assertionAuthData.toString('base64url'), clientDataJSON: clientDataJSON.toString('base64url'), signature: signature.toString('base64url') };
    };
    return { attestationObject, sign };
}

test('a genuine passkey signature is accepted', () => {
    const key = makePasskey('whatthefun.wtf');
    verifyRegistration({ attestationObject: key.attestationObject, rpId: 'whatthefun.wtf' });
    const result = verifyAssertion({ storedAttestation: key.attestationObject, rpId: 'whatthefun.wtf', ...key.sign() });
    assert.equal(result.counter, 5);
});

test('forged, tampered or other-site passkey responses are rejected', () => {
    const key = makePasskey('whatthefun.wtf');
    const other = makePasskey('whatthefun.wtf');
    const good = key.sign();
    // Signed by a different key (forgery with a known credential id).
    assert.throws(() => verifyAssertion({ storedAttestation: key.attestationObject, rpId: 'whatthefun.wtf', ...other.sign() }), /signature/);
    // Tampered client data.
    const tampered = { ...good, clientDataJSON: Buffer.from('{"type":"webauthn.get","challenge":"evil"}').toString('base64url') };
    assert.throws(() => verifyAssertion({ storedAttestation: key.attestationObject, rpId: 'whatthefun.wtf', ...tampered }), /signature/);
    // A passkey for a different site address.
    assert.throws(() => verifyAssertion({ storedAttestation: key.attestationObject, rpId: 'whatthefun.wtf', ...key.sign({ signRpId: 'preview--whatthefunfinder.netlify.app' }) }), /different site/);
    assert.throws(() => verifyRegistration({ attestationObject: key.attestationObject, rpId: 'whatthefunfinder.netlify.app' }), /different site/);
    // User presence flag missing.
    assert.throws(() => verifyAssertion({ storedAttestation: key.attestationObject, rpId: 'whatthefun.wtf', ...key.sign({ flags: 0x04 }) }), /presence/);
});

// ---- Fake database for the email sign-in requests table ----
function fakePool() {
    const rows = [];
    let id = 0;
    const live = r => new Date(r.expires_at) > new Date();
    return {
        rows,
        async query(sql, p) {
            if (sql.startsWith('INSERT INTO email_sign_in_requests')) {
                rows.push({ id: ++id, channel_id: p[0], email: p[1], token_hash: p[2], code_hash: p[3], poll_key_hash: p[4], expires_at: p[5], code_attempts: 0, confirmed_at: null, delivered_at: null });
                return { rows: [] };
            }
            if (sql.includes('SET confirmed_at = COALESCE(confirmed_at, now())\n         WHERE token_hash')) {
                const r = rows.find(x => x.token_hash === p[0] && live(x) && !x.confirmed_at && !x.delivered_at);
                if (r) r.confirmed_at = new Date();
                return { rows: r ? [r] : [] };
            }
            if (sql.includes('FROM email_sign_in_requests WHERE token_hash')) return { rows: rows.filter(x => x.token_hash === p[0]) };
            if (sql.includes('FROM email_sign_in_requests WHERE channel_id')) return { rows: rows.filter(x => x.channel_id === p[0]) };
            if (sql.includes('SET delivered_at = now()')) {
                const r = rows.find(x => x.id === p[0] && !x.delivered_at);
                if (r) { r.delivered_at = new Date(); r.confirmed_at ||= new Date(); }
                return { rows: r ? [r] : [] };
            }
            if (sql.includes('SET code_attempts = code_attempts + 1')) {
                const r = rows.find(x => x.id === p[0] && !x.delivered_at && x.code_attempts < p[1]);
                if (r) r.code_attempts += 1;
                return { rows: r ? [r] : [] };
            }
            throw new Error(`unexpected SQL: ${sql}`);
        },
    };
}

test('opening the link confirms once, and only the requesting browser can collect the session', async () => {
    const pool = fakePool();
    const req = await signIn.createSignInRequest('pat@example.test', pool);
    assert.match(req.code, /^\d{6}$/);
    assert.ok(!JSON.stringify(pool.rows).includes(req.token) && !JSON.stringify(pool.rows).includes(req.pollKey), 'only hashes are stored');
    assert.deepEqual(await signIn.pollRequest(req.channelId, req.pollKey, pool), { status: 'pending' });
    assert.equal((await signIn.confirmByToken(req.token, pool)).status, 'confirmed');
    assert.equal((await signIn.confirmByToken(req.token, pool)).status, 'already');
    assert.deepEqual(await signIn.pollRequest(req.channelId, 'x'.repeat(32), pool), { status: 'unknown' });
    assert.deepEqual(await signIn.pollRequest(req.channelId, req.pollKey, pool), { status: 'confirmed', email: 'pat@example.test' });
    assert.deepEqual(await signIn.pollRequest(req.channelId, req.pollKey, pool), { status: 'used' });
});

test('the 6-digit code signs in, is limited to 5 tries, and is spent after use', async () => {
    const pool = fakePool();
    const req = await signIn.createSignInRequest('pat@example.test', pool);
    const wrong = req.code === '000000' ? '111111' : '000000';
    assert.deepEqual(await signIn.verifyCode(req.channelId, req.pollKey, wrong, pool), { status: 'wrong', attemptsLeft: 4 });
    assert.equal((await signIn.verifyCode(req.channelId, 'y'.repeat(32), req.code, pool)).status, 'unknown');
    assert.deepEqual(await signIn.verifyCode(req.channelId, req.pollKey, `${req.code.slice(0, 3)} ${req.code.slice(3)}`, pool), { status: 'ok', email: 'pat@example.test' });
    assert.equal((await signIn.verifyCode(req.channelId, req.pollKey, req.code, pool)).status, 'used');
    assert.equal((await signIn.confirmByToken(req.token, pool)).status, 'already');

    const locked = await signIn.createSignInRequest('pat@example.test', pool);
    const bad = locked.code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) assert.equal((await signIn.verifyCode(locked.channelId, locked.pollKey, bad, pool)).status, 'wrong');
    assert.equal((await signIn.verifyCode(locked.channelId, locked.pollKey, bad, pool)).status, 'locked');
    assert.equal((await signIn.verifyCode(locked.channelId, locked.pollKey, locked.code, pool)).status, 'locked');
});

test('expired requests cannot be confirmed or used', async () => {
    const pool = fakePool();
    const req = await signIn.createSignInRequest('pat@example.test', pool);
    pool.rows[0].expires_at = new Date(Date.now() - 1000);
    assert.equal((await signIn.confirmByToken(req.token, pool)).status, 'expired');
    assert.equal((await signIn.verifyCode(req.channelId, req.pollKey, req.code, pool)).status, 'expired');
    assert.deepEqual(await signIn.pollRequest(req.channelId, req.pollKey, pool), { status: 'expired' });
});

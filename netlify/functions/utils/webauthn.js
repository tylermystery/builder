// WebAuthn helpers: minimal CBOR decoding, public-key extraction from a stored
// attestation object, and assertion (sign-in) signature verification.
//
// Passkeys are stored with their full attestation object (base64url) in the
// Airtable Passkeys table's PublicKey column; the credential public key is read
// from it here, so existing passkeys keep working.
const crypto = require('crypto');

const b64 = value => Buffer.from(String(value || ''), 'base64'); // Node accepts base64url too.

function decodeCbor(buffer, start = 0) {
    let offset = start;
    const readLength = info => {
        if (info < 24) return info;
        if (info === 24) { const v = buffer.readUInt8(offset); offset += 1; return v; }
        if (info === 25) { const v = buffer.readUInt16BE(offset); offset += 2; return v; }
        if (info === 26) { const v = buffer.readUInt32BE(offset); offset += 4; return v; }
        if (info === 27) { const v = Number(buffer.readBigUInt64BE(offset)); offset += 8; return v; }
        throw new Error('Unsupported CBOR length');
    };
    const item = () => {
        const initial = buffer.readUInt8(offset);
        offset += 1;
        const major = initial >> 5;
        const info = initial & 0x1f;
        if (major === 7) {
            if (info === 20) return false;
            if (info === 21) return true;
            if (info === 22 || info === 23) return null;
            throw new Error('Unsupported CBOR simple value');
        }
        const length = readLength(info);
        switch (major) {
            case 0: return length;
            case 1: return -1 - length;
            case 2: { const v = buffer.subarray(offset, offset + length); offset += length; return v; }
            case 3: { const v = buffer.toString('utf8', offset, offset + length); offset += length; return v; }
            case 4: return Array.from({ length }, item);
            case 5: { const map = new Map(); for (let i = 0; i < length; i++) { const k = item(); map.set(k, item()); } return map; }
            case 6: return item(); // tag: ignore, return the tagged value
            default: throw new Error('Unsupported CBOR type');
        }
    };
    const value = item();
    return { value, offset };
}

// Parses authenticator data. When attested credential data is present (during
// registration) also returns the credential's COSE public key.
function parseAuthenticatorData(authData) {
    if (authData.length < 37) throw new Error('Authenticator data too short');
    const flags = authData[32];
    const result = { rpIdHash: authData.subarray(0, 32), flags, counter: authData.readUInt32BE(33) };
    if (flags & 0x40) {
        const idLength = authData.readUInt16BE(53);
        result.credentialId = authData.subarray(55, 55 + idLength);
        result.cosePublicKey = decodeCbor(authData, 55 + idLength).value;
    }
    return result;
}

function coseToKey(cose) {
    if (!(cose instanceof Map)) throw new Error('Invalid credential public key');
    const kty = cose.get(1);
    const alg = cose.get(3);
    const url = buf => Buffer.from(buf).toString('base64url');
    if (kty === 2) {
        const curves = { 1: 'P-256', 2: 'P-384', 3: 'P-521' };
        const crv = curves[cose.get(-1)];
        if (!crv) throw new Error('Unsupported curve');
        return { alg, key: crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv, x: url(cose.get(-2)), y: url(cose.get(-3)) } }) };
    }
    if (kty === 3) {
        return { alg, key: crypto.createPublicKey({ format: 'jwk', key: { kty: 'RSA', n: url(cose.get(-1)), e: url(cose.get(-2)) } }) };
    }
    if (kty === 1 && cose.get(-1) === 6) {
        return { alg, key: crypto.createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: url(cose.get(-2)) } }) };
    }
    throw new Error('Unsupported key type');
}

function parseAttestationObject(attestationObjectB64) {
    const attestation = decodeCbor(b64(attestationObjectB64)).value;
    const authData = attestation instanceof Map ? attestation.get('authData') : null;
    if (!Buffer.isBuffer(authData)) throw new Error('Attestation has no authenticator data');
    const parsed = parseAuthenticatorData(authData);
    if (!parsed.cosePublicKey) throw new Error('Attestation has no credential public key');
    return { ...parsed, ...coseToKey(parsed.cosePublicKey) };
}

const sha256 = data => crypto.createHash('sha256').update(data).digest();

// Verifies a sign-in assertion against the stored attestation object.
// Returns { counter } on success; throws on any failure.
function verifyAssertion({ storedAttestation, authenticatorData, clientDataJSON, signature, rpId }) {
    const { key, alg } = parseAttestationObject(storedAttestation);
    const authData = b64(authenticatorData);
    const parsed = parseAuthenticatorData(authData);
    if (!parsed.rpIdHash.equals(sha256(rpId))) throw new Error('Passkey belongs to a different site');
    if (!(parsed.flags & 0x01)) throw new Error('User presence was not confirmed');
    const signed = Buffer.concat([authData, sha256(b64(clientDataJSON))]);
    const sig = b64(signature);
    let ok;
    if (key.asymmetricKeyType === 'ec') ok = crypto.verify('sha256', signed, { key, dsaEncoding: 'der' }, sig);
    else if (key.asymmetricKeyType === 'rsa') ok = crypto.verify('sha256', signed, key, sig);
    else if (key.asymmetricKeyType === 'ed25519') ok = crypto.verify(null, signed, key, sig);
    if (!ok) throw new Error(`Invalid passkey signature${alg ? '' : ''}`);
    return { counter: parsed.counter };
}

// Checks a new registration's attestation: right site, and a usable public key.
function verifyRegistration({ attestationObject, rpId }) {
    const parsed = parseAttestationObject(attestationObject);
    if (!parsed.rpIdHash.equals(sha256(rpId))) throw new Error('Passkey was created for a different site');
    return parsed;
}

module.exports = { decodeCbor, parseAuthenticatorData, parseAttestationObject, verifyAssertion, verifyRegistration };

// Encrypts keys and tokens before they're saved. Changing the format locks out everything saved before.
import crypto from 'node:crypto';

function encryptionKey() {
    const secret = process.env.CRM_TOKEN_ENCRYPTION_KEY;
    if (!secret) throw new Error('CRM token encryption is not configured');
    return crypto.createHash('sha256').update(secret).digest();
}

/** @param {string} value */
export function encryptSecret(value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return { encrypted: encrypted.toString('base64url'), iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url') };
}

/** @param {{ encrypted: string, iv: string, tag: string }} payload */
export function decryptSecret(payload) {
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(payload.iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(payload.encrypted, 'base64url')), decipher.final()]).toString('utf8');
}

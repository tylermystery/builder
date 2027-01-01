// The private address of someone's calendar. It is made from a random code kept with their settings and
// this site's secret, so the address itself is stored nowhere, can be shown again, and stops working when
// the code is replaced. Whoever has it can read that calendar and nothing else.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const sign = (userId, code) => {
    if (!process.env.JWT_SECRET) throw new Error('Calendar links can’t be made');
    return createHmac('sha256', process.env.JWT_SECRET).update(`calendar-link\n${userId}\n${code}`).digest();
};
export const newCode = () => randomBytes(18).toString('base64url');
export const calendarKey = userId => `user/${userId}`;
export const linkToken = (userId, code) => `${userId}.${sign(userId, code).toString('base64url')}`;

/** Whose calendar a token might be: { userId, matches(code) }, or null when it isn't one. */
export function readToken(token) {
    const [, userId, signature] = String(token || '').match(/^(rec[A-Za-z0-9]{10,20})\.([A-Za-z0-9_-]{43})$/) || [];
    if (!userId) return null;
    const given = Buffer.from(signature, 'base64url');
    return { userId, matches: code => { if (!code) return false; const right = sign(userId, code); return given.length === right.length && timingSafeEqual(given, right); } };
}

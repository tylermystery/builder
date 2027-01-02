// The address a chat email is answered to. It says whose email it was and what it was about, and is
// signed, so nothing is stored and every release can read it:
//
//   m-…  one person, one chat message
//   s-…  a store's default chat email, one chat message (that address may have no account)
//   d-…  one person, one daily digest; what its numbers stand for is kept in Blobs (`digest/<id>`)
//
// Knowing an address is not enough to post: email-replies.mjs also checks who sent the reply.
// Mail programs may change capitals, so everything is written in lower-case letters and digits.
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { connectLambda, getStore } from 'netlify-blobs-conditional';
import { sharedRecords } from './shared-record.mjs';

export const REPLY_DOMAIN = 'reply.whatthefun.wtf';
export const REPLY_MARKER = 'Reply above this line to post in the chat';
export const MOST_DAYS = 90;

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const ID_LENGTH = 14, ID_CHARS = 17, DAY_CHARS = 3, MAC_CHARS = 16;
const FIRST_DAY = Date.UTC(2026, 0, 1);
const NOBODY = 'rec' + '0'.repeat(ID_LENGTH);
const PATTERN = new RegExp(`^([msd])-([a-z2-7]{${2 * ID_CHARS + DAY_CHARS}})([a-z2-7]{${MAC_CHARS}})$`);

const write = (number, length) => {
    let text = '';
    for (let left = number; text.length < length; left /= 32n) text = BASE32[Number(left % 32n)] + text;
    return text;
};
const read = text => [...text].reduce((total, letter) => total * 32n + BigInt(BASE32.indexOf(letter)), 0n);
const packId = id => write([...id.slice(3)].reduce((total, letter) => total * 62n + BigInt(BASE62.indexOf(letter)), 0n), ID_CHARS);
function unpackId(text) {
    let id = '';
    for (let left = read(text); id.length < ID_LENGTH; left /= 62n) id = BASE62[Number(left % 62n)] + id;
    return `rec${id}`;
}
const sign = body => {
    if (!process.env.JWT_SECRET) throw new Error('Reply addresses can’t be signed');
    const bytes = createHmac('sha256', process.env.JWT_SECRET).update(`email-reply\n${body}`).digest();
    return write(BigInt(`0x${bytes.subarray(0, 10).toString('hex')}`), MAC_CHARS);
};
const today = now => Math.floor((now - FIRST_DAY) / 86400000);

export const newDigestId = () => `rec${Array.from({ length: ID_LENGTH }, () => BASE62[randomInt(62)]).join('')}`;

/** The address, or null when an id has a shape that doesn't fit (the email then has no reply address). */
export function replyAddress(kind, { userId = NOBODY, id }, now = Date.now()) {
    if (![userId, id].every(value => /^rec[A-Za-z0-9]{14}$/.test(value || ''))) return null;
    const body = packId(userId) + packId(id) + write(BigInt(today(now)), DAY_CHARS);
    return `${kind}-${body}${sign(`${kind}-${body}`)}@${REPLY_DOMAIN}`;
}

/** { kind, userId, id, expired }, or null when it isn't one of ours. */
export function readReplyAddress(address, now = Date.now()) {
    const [local, domain] = String(address || '').trim().toLowerCase().split('@');
    const [, kind, body, mac] = (domain === REPLY_DOMAIN && PATTERN.exec(local)) || [];
    if (!kind || !timingSafeEqual(Buffer.from(mac), Buffer.from(sign(`${kind}-${body}`)))) return null;
    const userId = unpackId(body.slice(0, ID_CHARS));
    return { kind, userId: userId === NOBODY ? null : userId, id: unpackId(body.slice(ID_CHARS, 2 * ID_CHARS)),
        expired: today(now) - Number(read(body.slice(2 * ID_CHARS))) > MOST_DAYS };
}

let consistency = 'strong';
/** Shared by every release: whether replies arrive, what digests listed, and which replies were handled. */
export const replyRecords = sharedRecords('email-replies', () => getStore({ name: 'email-replies', consistency }));

/** Functions in the older `handler` format have to pass their event before they can reach Blobs. */
export function connectReplies(event) {
    if (!event?.blobs) return;
    connectLambda(event);
    consistency = 'eventual';
}

/**
 * Whether emails may ask for replies. Only once an email has really come in through SendGrid
 * (email-replies.mjs notes the first one): until then a reply would bounce.
 */
export async function repliesReady(records = replyRecords) {
    if (!process.env.EMAIL_REPLY_KEY || !process.env.JWT_SECRET) return false;
    try { return Boolean(await records.read('ready')); } catch (error) {
        console.error('email replies: could not read whether they are on:', error?.message || error);
        return false;
    }
}

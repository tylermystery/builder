// The signed link in a guest's emails. It says which event and which address it was sent to, so whoever
// opens it can answer for that address without signing in. Nothing else accepts it: it is not a session,
// and it only works while the invitation (or an answer) for that address is there (see plan-rsvp.mjs).
import { createHmac, timingSafeEqual } from 'node:crypto';

const mac = (purpose, text) => {
    if (!process.env.JWT_SECRET) throw new Error('Links can’t be signed');
    return createHmac('sha256', process.env.JWT_SECRET).update(`${purpose}\n${text}`).digest();
};
export const cleanEmail = email => (typeof email === 'string' ? email.trim().toLowerCase() : '');

export function signRsvpLink(planId, email) {
    const body = Buffer.from(JSON.stringify([planId, cleanEmail(email)])).toString('base64url');
    return `${body}.${mac('rsvp-link', body).toString('base64url')}`;
}

/** { planId, email }, or null when it isn't one of ours. */
export function readRsvpLink(token) {
    if (typeof token !== 'string' || token.length > 1000) return null;
    const [body, signature = ''] = token.split('.');
    try {
        const [given, right] = [Buffer.from(signature, 'base64url'), mac('rsvp-link', body)];
        if (given.length !== right.length || !timingSafeEqual(given, right)) return null;
        const [planId, email] = JSON.parse(Buffer.from(body, 'base64url').toString());
        return { planId, email };
    } catch { return null; }
}

/** Stands for an address without an account wherever other people can see who answered. */
export const emailKey = (planId, email) => `email-${mac('rsvp-email', `${planId} ${cleanEmail(email)}`).toString('hex').slice(0, 20)}`;

/** The event's page, knowing who opened it; with an answer, it is sent as the page opens. */
export function rsvpLinkUrl(baseUrl, planId, email, answer = null) {
    const url = new URL('/', baseUrl);
    url.search = new URLSearchParams({ session: planId, view: 'present', rsvp_link: signRsvpLink(planId, email), ...(answer && { rsvp: answer }) });
    return url.href;
}
export const answerUrls = (baseUrl, planId, email) => Object.fromEntries(['yes', 'maybe', 'no'].map(answer => [answer, rsvpLinkUrl(baseUrl, planId, email, answer)]));

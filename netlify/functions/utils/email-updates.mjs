// How often someone hears about their plans, and the link in every such email to change it.
//
// What counts is worked out in notification-settings.mjs. NotificationFrequency on the person is the older,
// single setting, kept in step for the emails that read only that. Accounts without a choice follow the
// defaults, and are asked once (components/emailUpdatesPrompt.js).
// That someone was asked, or chose, is kept in Blobs, so they are asked once across devices and releases.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { replyRecords } from './reply-address.mjs';

/** What the page behind an email's link and the app's card offer, and what each means in notificationRules.mjs. */
export const CHOICES = { 'Real-Time': 'Every message, right away', Digest: 'Mentions right away, the rest daily', Weekly: 'Mentions right away, the rest weekly', None: 'In the app only' };
export const WHEN_OF = { 'Real-Time': 'all', Digest: 'daily', Weekly: 'weekly', None: 'app' };
export const choiceOf = when => Object.keys(WHEN_OF).find(key => WHEN_OF[key] === when) || null;
/** Accounts made from this day on are asked. Older ones were either never asked, or already have a setting. */
export const ASK_SINCE = Date.UTC(2027, 0, 2);


const sign = userId => createHmac('sha256', process.env.JWT_SECRET).update(`email-updates\n${userId}`).digest('base64url');

/** Opens the page where this person can change their setting without signing in. It can do nothing else. */
export const updatesUrl = (baseUrl, userId) => `${baseUrl}/api/email-updates?t=${userId}.${sign(userId)}`;

/** The same page, about reminders of tasks only. */
export const tasksUrl = (baseUrl, userId) => `${updatesUrl(baseUrl, userId)}&for=tasks`;

export function readUpdatesToken(token) {
    const [userId, signature = ''] = String(token || '').split('.');
    if (!process.env.JWT_SECRET || !/^rec[A-Za-z0-9]{10,20}$/.test(userId)) return null;
    const [given, right] = [Buffer.from(signature), Buffer.from(sign(userId))];
    return given.length === right.length && timingSafeEqual(given, right) ? userId : null;
}

/** What to add to an email about plans: a line for its end, and the headers behind a mail program's own unsubscribe button. */
export function updatesFooter(baseUrl, userId, why) {
    if (!process.env.JWT_SECRET || !userId) return { html: '', text: '', headers: {} };
    const url = updatesUrl(baseUrl, userId);
    return {
        html: `<p style="color: #888; font-size: 12px; margin-top: 24px;">${why} <a href="${url}" style="color: #667eea;">Change how often, or turn these off</a></p>`,
        text: `\n\n${why} Change how often, or turn these off: ${url}`,
        headers: { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
    };
}

const key = userId => `updates-asked/${userId}`;
export const markAsked = (userId, records = replyRecords) => records.change(key(userId), before => before ? undefined : { at: new Date().toISOString() });
export const shouldAsk = async (user, records = replyRecords) =>
    (!user.fields?.NotificationFrequency || Date.parse(user.createdTime) >= ASK_SINCE) && !await records.read(key(user.id));

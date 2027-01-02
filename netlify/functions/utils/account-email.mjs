// Emails about deleting an account: to the platform's publishers when someone asks, and to them once it is decided.
import sgMail from '@sendgrid/mail';
import emailConfig from './email-config.js';
import { shell } from './ticket-email.mjs';

const esc = value => String(value ?? '').replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);

export function buildAccountEmails(kind, { name, email, reason, note, reviewers = [] }, site = process.env.URL || 'https://whatthefun.wtf') {
    const make = (to, subject, lead, rows, button, link) => ({
        to, subject: subject.replace(/[\r\n]+/g, ' '), from: emailConfig.buildFrom(null),
        text: [subject, lead, ...rows.filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`), `${button}: ${link}`].join('\n\n'),
        html: shell({ title: subject, lead: `<p style="margin:0;">${esc(lead)}</p>`, rows, button, link, colour: '#5b3fa6' })
    });
    if (kind === 'asked') return reviewers.map(to => make(to, `Account deletion asked for: ${name || 'someone'}`, 'Nothing is deleted until a platform publisher approves it.', [['Reason', reason]], 'Look at it', `${site}/?account=requests`));
    if (kind === 'deleted') return [make(email, 'Your WTFun account is deleted', 'Your name, email address, phone number, photo and passkeys are removed. Plans and messages you shared with others stay. This is the last email about your account.', [], 'Visit WTFun', site)];
    if (kind === 'declined') return [make(email, 'About deleting your account', 'We couldn’t delete your account yet. You can ask again from your account at any time.', [['From WTFun', note]], 'Open your account', `${site}/?account=security`)];
    return [];
}

export async function sendAccountEmail(kind, details) {
    const messages = buildAccountEmails(kind, details);
    if (!messages.length) return;
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
    const results = await Promise.allSettled(messages.map(message => sgMail.send({ ...message, trackingSettings: { clickTracking: { enable: false } } })));
    const failed = results.find(({ status }) => status === 'rejected');
    if (failed) throw failed.reason;
}

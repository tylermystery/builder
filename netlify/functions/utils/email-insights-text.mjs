// Turns Gmail conversations into plain text for the quote and question finder, and checks what
// comes back: a quote is kept only when the client's own email contains those exact words.
import { createHash } from 'node:crypto';
import { htmlToText } from './payment-email-parser.mjs';
import { messageBodies } from './payment-email-sync.mjs';

const MAX_MESSAGE = 2500;
const MAX_THREAD = 9000;
const PUBLIC_MAIL = /^(gmail|googlemail|yahoo|hotmail|outlook|live|icloud|me|aol|comcast|proton|protonmail)\./;

const PRAISE = ['"had a blast"', '"so much fun"', '"super fun"', '"great time"', '"amazing"', '"awesome"', '"fantastic"', '"incredible"', '"wonderful"', '"loved it"', '"loved the"', '"everyone loved"',
    '"huge hit"', '"big hit"', '"highly recommend"', '"exceeded"', '"best team"', '"great job"', '"thank you so much"', '"thanks so much"', '"memorable"'];
const ASKING = ['"how many"', '"how long"', '"how much"', '"how does"', '"do you"', '"can we"', '"could we"', '"can you"', '"is there"', '"are there"', '"would it be possible"', '"what is included"', '"what if"', '"do we need"', '"should we"'];

/** The Gmail search for one stretch of time. */
export function insightSearch(from, to) {
    const seconds = value => Math.floor(new Date(value).getTime() / 1000);
    return `after:${seconds(from)} before:${seconds(to)} -from:me -in:chats -category:promotions -category:social -category:forums {${[...PRAISE, ...ASKING].join(' ')}}`;
}

const header = (headers, name) => headers?.find(entry => entry.name?.toLowerCase() === name)?.value || '';

export function sender(value) {
    const email = value.match(/[\w.!#$%&'*+/=?^`{|}~-]+@[\w-]+(?:\.[\w-]+)+/)?.[0].toLowerCase() || '';
    return { email, name: value.replace(/<[^>]*>/, '').replace(/^["'\s]+|["'\s]+$/g, '').replace(/\S+@\S+/, '').trim() };
}

/** What the person wrote, without the earlier emails quoted below it or their signature. */
export function ownWords(body) {
    return String(body || '').replace(/\r/g, '')
        .split(/(?:^|\s)On [^\n]{6,200}(?:\n[^\n]{0,160})?\s?wrote:|\n?-{2,}\s?(?:Original|Forwarded) [Mm]essage|\nFrom: [^\n]+\n(?:Sent|Date): |\n_{10,}\n/)[0]
        .split(/\n--\s*\n/)[0]
        .split('\n').filter(line => !/^\s*>/.test(line)).join('\n')
        .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

const automated = message => {
    const headers = message.payload?.headers;
    return /no-?reply|mailer-daemon|notifications?@|calendar-notification/i.test(header(headers, 'from'))
        || /^auto-/i.test(header(headers, 'auto-submitted')) || /bulk|list/i.test(header(headers, 'precedence')) || Boolean(header(headers, 'list-id') || header(headers, 'list-unsubscribe'));
};

/**
 * A conversation between a client and the store, or null for newsletters, internal mail and
 * anything the store never answered (so a stranger's sales pitch is not read as a client's words).
 */
export function readConversation(thread, mailboxEmail) {
    const own = mailboxEmail.toLowerCase();
    const domain = own.split('@')[1];
    const isStore = email => email === own || (!PUBLIC_MAIL.test(domain) && email.endsWith(`@${domain}`));
    const messages = [];
    let length = 0;
    for (const message of thread.messages || []) {
        if (message.labelIds?.some(label => ['DRAFT', 'SPAM', 'TRASH'].includes(label)) || automated(message)) continue;
        const from = sender(header(message.payload?.headers, 'from'));
        const text = ownWords(messageBodies(message.payload, htmlToText)[0]).slice(0, MAX_MESSAGE);
        if (!from.email || !text || length + text.length > MAX_THREAD) continue;
        length += text.length;
        messages.push({ ...from, text, fromStore: isStore(from.email), at: Number(message.internalDate) || 0 });
    }
    if (!messages.some(message => message.fromStore) || !messages.some(message => !message.fromStore)) return null;
    return { id: thread.id, subject: header(thread.messages[0].payload?.headers, 'subject').slice(0, 200), messages };
}

const plain = value => String(value || '').replace(/[‘’`´]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

/** True when every part of `edited` (parts are separated by … or a [replacement]) appears in `original`, in the same order. */
export function isShortened(edited, original) {
    let rest = plain(original);
    const parts = String(edited || '').split(/…|\.{3}|\[[^\]]{1,60}\]/).map(plain).filter(Boolean);
    return parts.length > 0 && parts.every(part => {
        const at = rest.indexOf(part);
        if (at < 0) return false;
        rest = rest.slice(at + part.length);
        return true;
    });
}

/** A usable quote: the client's exact words, long enough to mean something, with no contact details. */
export function isRealQuote(text, message) {
    return Boolean(message) && !message.fromStore && typeof text === 'string' && text.trim().length >= 20 && text.length <= 600
        && !/\S+@\S+|\d{3}[\s.)-]+\d{3}[\s.-]+\d{4}|https?:/.test(text) && plain(message.text).includes(plain(text));
}

export const fingerprint = (...parts) => createHash('sha256').update(parts.map(plain).join('\n')).digest('hex');

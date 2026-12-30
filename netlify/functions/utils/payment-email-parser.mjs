// Reads payment emails from the services a store is paid through. To support another
// service, add an entry to `sources` with its sender addresses and a reader.

const zeroWidth = /[\u00ad\u034f\u200b-\u200f\u2060\ufeff]/g;
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', bull: '•', reg: '®', ndash: '–', mdash: '—', zwnj: '' };

const tidy = value => String(value || '').replace(zeroWidth, '').replace(/\s+/g, ' ').trim();
const decodeEntities = value => value
    .replace(/&#x([\da-f]{1,6});/gi, (match, code) => codePoint(parseInt(code, 16), match))
    .replace(/&#(\d{1,7});/g, (match, code) => codePoint(Number(code), match))
    .replace(/&([a-z]+);/gi, (match, name) => entities[name.toLowerCase()] ?? match);
const codePoint = (code, fallback) => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback);

export function htmlToText(html) {
    return tidy(decodeEntities(String(html || '')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')));
}

export function cents(value) {
    const amount = Number(String(value || '').replace(/,/g, ''));
    const result = Math.round(amount * 100);
    return Number.isSafeInteger(result) && result > 0 && result <= 2147483647 ? result : null;
}

const money = String.raw`\$\s?(\d[\d,]*(?:\.\d{2})?)`;
const find = (text, pattern) => tidy(text.match(pattern)?.[1]) || null;

function readCashApp(text, subject) {
    const fromSubject = subject.match(new RegExp(`^(.+?) (?:sent|paid) you ${money}(?: for (.+))?$`, 'i'));
    const amount = text.match(new RegExp(String.raw`\+\s?${money}`))?.[1] || fromSubject?.[2];
    if (!amount) return null;
    const progress = find(text, /\bTransaction details\s+([A-Za-z]+)/);
    return {
        method: 'direct-cashapp',
        payer: find(text, /\bSender:?\s+(.{1,120}?)\s+(?:Deposited to|Transaction number|Recipient\b|Cash balance|Fees\b|Open this receipt)/) || tidy(fromSubject?.[1]) || null,
        amountCents: cents(amount),
        feeCents: cents(find(text, new RegExp(String.raw`\bFees\s+${money}`))),
        memo: find(text, /\bFor\s+(.{1,200}?)\s*\+\s?\$/) || tidy(fromSubject?.[3]) || null,
        reference: find(text, /\bTransaction number\s+#?\s?([A-Z0-9-]{6,40})/i),
        destination: find(text, /\bRecipient:?\s+(.{1,120}?)\s+Sender\b/),
        problem: progress && !/^completed?$/i.test(progress) ? `Cash App showed this payment as “${progress}”.` : null,
    };
}

function readMercury(text) {
    const match = text.match(new RegExp(`${money} was received from (.{1,160}?) via (.{1,40}?) in ?to (.{1,160}?) account\\b\\s*(?:[•·*.\\s]*(\\d{2,6}))?`, 'i'));
    if (!match) return null;
    return {
        method: /\bach\b/i.test(match[3]) ? 'direct-ach' : 'direct-other',
        payer: tidy(match[2]),
        amountCents: cents(match[1]),
        destination: tidy(`${match[4]}${match[5] ? ` ••${match[5]}` : ''}`),
        memo: null,
    };
}

function readUsBank(text) {
    const match = text.match(new RegExp(`new payment of ${money} from (.{1,120}?) was deposited`, 'i'));
    if (!match) return null;
    const account = find(text, /Credited to account ending in:?\s*(\d{2,6})/i);
    const date = text.match(/Received date:?\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
    return {
        method: 'direct-zelle',
        payer: tidy(match[2]),
        amountCents: cents(match[1]),
        memo: find(text, /Message from .{1,120}?:\s*(.{1,200}?)\s+(?:The money is ready|Pay it forward|Thanks for using)/i),
        destination: account ? `U.S. Bank ••${account}` : 'U.S. Bank',
        receivedOn: date ? calendarDay(date[3], date[1], date[2]) : null,
    };
}

// An order code (utils/ticketFees.mjs), for when the note itself can't be made out.
const codeIn = text => text.match(/\b(?=[0-9A-F]*\d)[0-9A-F]{8}\b/)?.[0] || null;

// Venmo and PayPal: who and how much come from the subject or a fixed sentence, which a payer's note can't fake.
function readVenmo(text, subject) {
    const match = subject.match(new RegExp(`^(.{1,120}?) paid you ${money}$`, 'i')) || subject.match(new RegExp(`^(.{1,120}?) paid ${money} to your Venmo account\\b`, 'i'))
        || subject.match(new RegExp(`^(.{1,120}?) paid your ${money} request$`, 'i'));
    if (!match || /^you$/i.test(match[1])) return null;
    const note = find(text, new RegExp(`paid (?:you|your .{0,20}?request)\\s+(?:${money.replace('(', '(?:')}\\s+)?(.{1,200}?)\\s+(?:See transaction|Transaction details|Money credited|Transfer Date)`, 'i'));
    return {
        method: 'direct-other', payer: tidy(match[1]), amountCents: cents(match[2]), memo: note || codeIn(text),
        reference: find(text, /\b(?:Transaction|Payment) ID:?\s*#?(\d{12,24})\b/i),
    };
}

function readPayPal(text, subject) {
    if (!/^you[’']ve got money$/i.test(subject)) return null;
    const match = text.match(new RegExp(`([^!.,$]{1,120}?) sent you ${money} USD`, 'i'));
    if (!match) return null;
    return {
        method: 'direct-other', payer: find(text, /\bNote from (.{1,120}?):/i) || tidy(match[1]), amountCents: cents(match[2]),
        feeCents: cents(find(text, new RegExp(`\\bFee\\s+-?${money}`, 'i'))),
        memo: find(text, /\bNote from .{1,120}?:\s*(?:quote\s+)?(.{1,200}?)\s+(?:quote\s+)?Transaction Details/i)?.replace(/^["“]|["”]$/g, '') || codeIn(text),
        reference: find(text, /\bTransaction ID:?\s*([A-Z0-9]{17})\b/),
    };
}

function calendarDay(year, month, day) {
    const value = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}

export const sources = {
    cashapp: { label: 'Cash App', method: 'direct-cashapp', senders: ['cash@square.com', 'noreply@notifications.cash.app'], read: readCashApp },
    mercury: { label: 'Mercury', method: 'direct-ach', senders: ['hello@mercury.com'], read: readMercury },
    usbank: { label: 'U.S. Bank', method: 'direct-zelle', senders: ['usbank@notifications.usbank.com'], read: readUsBank },
    // `exact`: their other emails are receipts, requests and offers, so only a payment that was read counts.
    venmo: { label: 'Venmo', method: 'direct-other', senders: ['venmo@venmo.com'], read: readVenmo, exact: true },
    paypal: { label: 'PayPal', method: 'direct-other', senders: ['service@paypal.com'], read: readPayPal, exact: true },
};

export const paymentSearch = `{${Object.values(sources).flatMap(source => source.senders).map(sender => `from:${sender}`).join(' ')}}`;

// Money moved out, or not moved at all.
const notIncoming = /\byou (?:sent|paid)\b|\bpayment (?:to|sent)\b|\b(?:was|were|has been|have been) sent\b|\bsent from\b|\bwithdraw|\bpurchase\b|\brequest(?:ed|s|ing)?\b|\bpayment (?:is )?due\b|\bstatement\b|\bcash(?:ed)? out\b|\brefund/i;
const incoming = /\b(?:payment|deposit|transfer|credit|wire|money)\b.{0,80}\b(?:received|deposited|credited|posted|in your account)\b|\bsent you\b|\bwas (?:received|deposited)\b|\bpayment received\b/i;
// These services pay out money that customers already paid by card or app.
const payoutFrom = /^(?:stripe|square|block,? inc|cash ?app|paypal|venmo|shopify|eventbrite)\b/i;

/** A sender's address, from a From header such as `U.S. Bank Alerts <usbank@…>`. */
export function senderAddress(from) {
    const value = String(from || '').trim();
    return (value.match(/<([^<>\s]+@[^<>\s]+)>\s*$/)?.[1] || (/^[^\s<>]+@[^\s<>]+$/.test(value) ? value : '')).toLowerCase();
}

const covers = (domain, signed) => Boolean(signed) && (domain === signed || domain.endsWith(`.${signed}`) || signed.endsWith(`.${domain}`));

/**
 * Whether Gmail itself confirmed the sender. Only the first result is read: Gmail adds its own
 * above anything the message arrived with, so a forged copy further down is never trusted.
 */
export function isVerifiedSender(headers, address) {
    const domain = address.split('@')[1];
    const result = headers.find(header => header.name.toLowerCase() === 'authentication-results')?.value || '';
    if (!domain || !/^\s*mx\.google\.com\s*;/i.test(result)) return false;
    const dmarc = result.match(/\bdmarc=(\w+)[^;]*?\bheader\.from=([\w.-]+)/i);
    if (dmarc) return dmarc[1].toLowerCase() === 'pass' && covers(domain, dmarc[2].toLowerCase());
    return [...result.matchAll(/\bdkim=pass\b[^;]*?\bheader\.[id]=@?([\w.-]+)/gi)].some(match => covers(domain, match[1].toLowerCase()));
}

export function localDay(timestamp, timeZone) {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(timestamp));
}

/** The payment in an email, or null when it isn't about money coming in. */
export function readPaymentEmail({ headers, texts, receivedAt, timeZone }) {
    const header = name => headers.find(item => item.name.toLowerCase() === name)?.value || '';
    const address = senderAddress(header('from'));
    const [key, source] = Object.entries(sources).find(([, { senders }]) => senders.includes(address)) || [];
    if (!source) return null;

    const subject = tidy(header('subject')).slice(0, 300);
    const bodies = texts.map(tidy).filter(Boolean);
    const readings = bodies.map(body => source.read(body, subject)).filter(Boolean);
    let payment = readings.find(reading => reading.amountCents && reading.payer) || readings[0];
    if (!payment && source.exact) return null;
    if (!payment) {
        const body = bodies.find(text => incoming.test(text)) || '';
        const summary = `${subject} ${body}`;
        if (!incoming.test(summary) || notIncoming.test(summary)) return null;
        const amounts = new Set([...summary.matchAll(new RegExp(money, 'g'))].map(match => cents(match[1])).filter(Boolean));
        if (!amounts.size) return null;
        payment = { method: source.method, amountCents: amounts.size === 1 ? [...amounts][0] : null, payer: null };
    }
    const problem = payment.problem || (!payment.amountCents ? 'The amount could not be read. Open the email to check it.'
        : !payment.payer ? 'The payer could not be read. Open the email to check it.' : null);
    return {
        source: key,
        method: payment.method,
        verified: isVerifiedSender(headers, address),
        payer: payment.payer?.slice(0, 200) || null,
        amountCents: payment.amountCents || null,
        feeCents: payment.feeCents || null,
        memo: payment.memo || null,
        // An unfinished payment keeps no number, so the email saying it finished is still added.
        reference: problem ? null : payment.reference || null,
        destination: payment.destination?.slice(0, 200) || null,
        subject,
        problem,
        ignoredReason: payoutFrom.test(payment.payer || '') ? `Payout from ${payment.payer}, not a new customer payment.`.slice(0, 300) : null,
        receivedOn: payment.receivedOn || localDay(receivedAt, timeZone),
    };
}

// What someone wrote in an email reply, without the email they answered and their signature, and
// which numbered answer belongs to which message of a digest.
import { REPLY_DOMAIN, REPLY_MARKER } from './reply-address.mjs';

const WROTE = /\b(?:wrote|writes|schrieb|a écrit|escribió|ha scritto|escreveu|schreef|skrev)\b/i;
const DIVIDER = /^\s*-{2,}\s*(?:original message|forwarded message|ursprüngliche nachricht|message d'origine|mensaje original)\s*-{2,}/i;
const FROM = /^\s*\*?(?:From|Von|De|Da|Van)\s?:\*?\s*\S/i;
const HEADER = /^\s*\*?(?:Sent|Date|To|Subject|Gesendet|Datum|An|Betreff|Envoyé|À|Objet|Enviado|Fecha|Para|Asunto|Inviato|Oggetto)\s?:/i;
const SIGNED_OFF = /^\s*(?:sent from (?:my |outlook|yahoo|mail for|proton)|get outlook for|sent via |von meinem .+ gesendet|envoyé de mon )/i;
const quoted = line => /^\s*>/.test(line);

/** "On Friday, Sam <sam@…> wrote:", which may run over three lines. Returns how many lines, or 0. */
function attribution(lines, at) {
    if (!lines[at]?.trim()) return 0;
    for (let count = 1; count <= 3; count++) {
        const last = lines[at + count - 1];
        if (!last?.trim() || quoted(last)) return 0;
        if (!/:\s*$/.test(last)) continue;
        const text = lines.slice(at, at + count).join(' ');
        return (/^\s*On\b/.test(text) && /\bwrote\s?:\s*$/.test(text)) || (WROTE.test(text) && /@|\d{4}/.test(text)) ||
            /<(?:mailto:)?[^\s<>]+@[^\s<>]+>\s*:\s*$/.test(text) ? count : 0;
    }
    return 0;
}

const startsQuote = (lines, at) => lines[at].includes(REPLY_MARKER) || quoted(lines[at]) || DIVIDER.test(lines[at]) || attribution(lines, at) > 0 ||
    (FROM.test(lines[at]) && lines.slice(at + 1, at + 7).filter(line => HEADER.test(line)).length >= 2);

function withoutSignature(lines) {
    const end = lines.findIndex(line => /^--\s?$/.test(line));
    const kept = end < 0 ? [...lines] : lines.slice(0, end);
    while (kept.length && (!kept.at(-1).trim() || SIGNED_OFF.test(kept.at(-1)) || /^\s*_{10,}\s*$/.test(kept.at(-1)))) kept.pop();
    while (kept.length && !kept[0].trim()) kept.shift();
    return kept;
}

/** Mail programs break long lines. A line is joined to the next when its first word would not have fitted. */
function unwrap(lines) {
    const out = [];
    let before = '';
    for (const line of lines) {
        const next = line.trim();
        const word = next.split(/\s/)[0];
        const listed = /^(?:[-*•]|#?\d{1,3}\s?[.:)-])/.test(next);
        if (out.length && before.length >= 50 && before.length <= 80 && next && !listed && before.length + 1 + word.length > 70) out[out.length - 1] += ` ${next}`;
        else out.push(next);
        before = next;
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** For emails that come only as HTML. Everything from the first quote on is left out. */
function fromHtml(html) {
    return String(html || '')
        .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, '')
        .replace(/<(?:blockquote\b|[^>]*\b(?:class|id)="?[^">]*(?:gmail_quote|divRplyFwdMsg|yahoo_quoted|moz-cite-prefix))[\s\S]*$/i, '')
        .replace(/\s+/g, ' ')
        .replace(/<br\b[^>]*>|<\/(?:p|div|li|tr|h\d)>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&(#x[\da-f]{1,6}|#\d{1,7}|\w+);/gi, (all, name) => {
            if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? all;
            const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
            return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
        });
}

export function replyText({ text, html }) {
    const source = String(text || '').trim() ? String(text) : fromHtml(html);
    const lines = source.replace(/\r\n?/g, '\n').replace(/[\u00a0\u202f]/g, ' ').replace(/[\u200b\ufeff]/g, '').split('\n');
    const at = lines.findIndex((_, index) => startsQuote(lines, index));
    let own = withoutSignature(at < 0 ? lines : lines.slice(0, at));
    if (!own.length && at >= 0 && lines.slice(at).some(quoted)) {
        // Answered below the quote. Only when the quote is marked line by line can the two be told apart.
        const from = at + attribution(lines, at);
        const last = lines.findLastIndex(quoted);
        if (!lines.slice(from, last).some(line => line.trim() && !quoted(line)) && !lines.slice(last).some(line => !quoted(line) && line.includes(REPLY_MARKER))) own = withoutSignature(lines.slice(last + 1));
    }
    // A reply address works like a key, so it never ends up in a chat.
    return unwrap(own).replace(new RegExp(`[\\w-]+@${REPLY_DOMAIN.replaceAll('.', '\\.')}`, 'gi'), '').trim();
}

const GREETING = /^(?:hi|hey|hello|hiya|thanks|thank you|good (?:morning|afternoon|evening))\b[^\n]{0,40}$/i;

/**
 * "1: Yes" and "2: No" as { answers: [{ number, text }], left }, where `left` is text that belongs to no
 * message. Someone's own numbers ("3 of us", "10:30") must not choose a chat, so a number without a
 * sign after it counts only before a capital letter; anything doubtful is left.
 */
export function numberedAnswers(text, count) {
    const answers = [], left = [];
    let into = null;
    for (const line of String(text || '').split('\n')) {
        const signed = /^\s*#?(\d{1,3})\s?(?:[.:)]\s+(?=\S)|[.:)\-–—]+\s*(?=[^\s\d]))(.*)$/u.exec(line) || /^\s*#(\d{1,3})\s+(.*)$/.exec(line);
        const bare = signed ? null : /^\s*(\d{1,3})\s+(?=\p{Lu}|\p{Extended_Pictographic})(.*)$/u.exec(line);
        const [, digits, rest] = signed || bare || [];
        const number = Number(digits);
        if (digits && number >= 1 && number <= count) {
            // The same number twice: most likely a list inside an answer. Nobody can tell which is which.
            if (answers.some(answer => answer.number === number)) return { answers: [], left: text };
            into = { number, text: rest };
            answers.push(into);
        } else if (signed) { into = null; left.push(line); } else if (into) into.text += `\n${line}`;
        else left.push(line);
    }
    const rest = left.join('\n').trim();
    return { answers: answers.map(answer => ({ ...answer, text: answer.text.trim() })).filter(answer => answer.text), left: GREETING.test(rest) ? '' : rest };
}

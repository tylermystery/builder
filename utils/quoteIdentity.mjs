// How a client's quote appears on the site. Unless the client agreed to be named, their name and
// company are taken out of the words and a general description stands in for them.
const PUBLIC_MAIL = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|comcast|att|sbcglobal|proton|protonmail)\./;
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (value, flags = '') => new RegExp(`(?<![\\p{L}\\p{N}])${escape(value)}(?![\\p{L}\\p{N}])`, `gu${flags}`);

/** The client's words without their own name or company. Other people's names are left for the publisher to check. */
export function withoutClient(text, { client_name: name, client_company: company, client_email: email }) {
    let result = String(text || '');
    const domain = String(email || '').toLowerCase().split('@')[1] || '';
    if (company?.trim().length > 1) {
        result = result.replace(word(company.trim(), 'i'), '[our company]');
        const first = company.trim().split(/\s+/)[0];
        if (first.length > 2 && !/^the$/i.test(first)) result = result.replace(word(first), '[our company]');
    }
    if (domain && !PUBLIC_MAIL.test(domain)) {
        const label = domain.split('.').at(-2) || '';
        // "Events" from events.example is an ordinary word unless it is written as a name.
        if (label.length > 2) result = result.replace(word(label, 'i'), found => /^\p{Lu}/u.test(found) ? '[our company]' : found);
    }
    if (name?.trim()) {
        result = result.replace(word(name.trim(), 'i'), '[name]');
        for (const part of name.trim().split(/[\s,]+/)) if (part.length > 1 && /^\p{Lu}/u.test(part)) result = result.replace(word(part), '[name]');
    }
    return result.replace(/\[name\](?: \[name\])+/g, '[name]');
}

/** A truthful general description, from the kind of address the client wrote from. */
export function generalLabel({ client_email: email }) {
    const domain = String(email || '').toLowerCase().split('@')[1] || '';
    if (!domain || PUBLIC_MAIL.test(domain)) return 'Past client';
    if (/\.edu$/.test(domain)) return 'School or university client';
    if (/\.gov$/.test(domain)) return 'Government client';
    if (/\.org$/.test(domain)) return 'Nonprofit or community client';
    return 'Company client';
}

export const isOnSite = row => row.kind === 'quote' && row.status === 'approved' && row.permission !== 'declined' && Boolean(row.text);

/** What visitors see: named only when the client said yes. */
export function publicQuote(row) {
    if (row.permission === 'granted' && row.credit) return { text: row.text, credit: row.credit };
    return { text: withoutClient(row.text, row), credit: row.public_label || generalLabel(row) };
}

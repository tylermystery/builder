// Light rich text: what descriptions are stored as, and the ways they are shown.
//
// Stored text is plain text with a few marks (**bold**, _italic_, [text](https://…), "- item"
// lines), the same ones Airtable's rich text uses. A web address on its own is a link too; Airtable
// stores one as <https://…>. No HTML is ever stored or trusted. The browser
// draws it with renderRichText(), emails and calendars use richTextToPlain(), and the editor in the
// event header reads its text back with elementToRichText(). No DOM globals, so servers can use it.

const escapeHtml = value => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// While a line is worked on, parts that are finished are set aside as E000 n E001, and the ends of
// bold and italic are E002–E005. These characters have no meaning of their own.
const KEPT = /\uE000(\d+)\uE001/g;
const PRIVATE = /[\uE000-\uE005]/g;
const LIST_ITEM = /^\s*[-*]\s+/;

const HTML = {
    text: escapeHtml, bold: ['<strong>', '</strong>'], italic: ['<em>', '</em>'],
    link: (label, url) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`
};
const PLAIN = {
    text: value => value, bold: ['', ''], italic: ['', ''],
    link: (label, url) => label.replace(PRIVATE, '').replace(/\/$/, '') === url.replace(/\/$/, '') ? url : `${label} (${url})`
};

const ADDRESS = /<(https?:\/\/[^\s<>]+)>|(?<![\p{L}\p{N}/=])https?:\/\/(?:[^\s<>\uE000]|\uE000\d+\uE001)+/gu;

/** Where a web address in a sentence ends: not with the sentence's own punctuation, or a bracket it didn't open. */
export function trimAddress(text) {
    for (;;) {
        const last = text.at(-1);
        if (!/[.,;:!?'"*_)\]}’”…]/.test(last) || (last === ')' && text.split('(').length >= text.split(')').length)) return text;
        text = text.slice(0, -1);
    }
}

function inline(raw, as) {
    const kept = [];
    const keep = value => `\uE000${kept.push(value) - 1}\uE001`;
    const restore = value => value.replace(KEPT, (_, i) => restore(kept[i]));
    const marks = value => as.text(value)
        .replace(/\*\*([^*\n]+)\*\*/g, '\uE002$1\uE003')
        .replace(/__([^_\n]+)__/g, '\uE002$1\uE003')
        .replace(/(^|[^*])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?!\*)/g, '$1\uE004$2\uE005')
        // Not inside a word, so file_names_like_this and web addresses stay as they are.
        .replace(/(^|[^_\p{L}\p{N}])_([^_\s](?:[^_\n]*[^_\s])?)_(?![_\p{L}\p{N}])/gu, '$1\uE004$2\uE005');
    const text = raw.replace(PRIVATE, '')
        .replace(/\\([\\*_[\]])/g, (_, c) => keep(c))
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) => keep(as.link(restore(marks(label)), restore(url))))
        .replace(ADDRESS, (found, marked) => {
            // Only escaped characters can be part of an address, not a link set aside above.
            const other = marked ? -1 : [...found.matchAll(KEPT)].find(([, i]) => kept[i].length > 1)?.index ?? -1;
            const address = marked || trimAddress(other < 0 ? found : found.slice(0, other));
            if (!/^https?:\/\/[^\s/?#]/.test(address)) return found;
            const url = restore(address);
            return keep(as.link(as.text(url), url)) + (marked ? '' : found.slice(address.length));
        });
    return restore(marks(text))
        .replace(/\uE002/g, as.bold[0]).replace(/\uE003/g, as.bold[1])
        .replace(/\uE004/g, as.italic[0]).replace(/\uE005/g, as.italic[1]);
}

const paragraphs = value => String(value ?? '').replace(/\r\n?/g, '\n').trim().split(/\n{2,}/).filter(Boolean);

/** Stored text as HTML that is safe to insert. */
export function renderRichText(value) {
    return paragraphs(value).map(block => {
        // A list can follow straight on from the line that introduces it.
        const parts = [];
        for (const line of block.split('\n')) {
            const list = LIST_ITEM.test(line);
            if (parts.at(-1)?.list !== list) parts.push({ list, lines: [] });
            parts.at(-1).lines.push(line);
        }
        return parts.map(({ list, lines }) => list
            ? `<ul>${lines.map(line => `<li>${inline(line.replace(LIST_ITEM, ''), HTML)}</li>`).join('')}</ul>`
            : `<p>${inline(lines.join('\n'), HTML).replace(/\n/g, '<br>')}</p>`).join('');
    }).join('');
}

/** Stored text without its marks, for emails, calendars and anywhere else that shows plain text. */
export function richTextToPlain(value) {
    return String(value ?? '').replace(/\r\n?/g, '\n').split('\n')
        .map(line => LIST_ITEM.test(line) ? `- ${inline(line.replace(LIST_ITEM, ''), PLAIN)}` : inline(line, PLAIN)).join('\n').trim();
}

/** A web address someone typed, or '' when it isn't one. "example.com" becomes "https://example.com". */
export function linkAddress(value) {
    const typed = String(value ?? '').trim();
    if (!typed || /\s/.test(typed)) return '';
    const address = /^[a-z][a-z\d+.-]*:(?!\d)/i.test(typed) ? typed.replace(/^https?:/i, scheme => scheme.toLowerCase()) : `https://${typed}`;
    try {
        const { hostname } = new URL(address);
        return /^https?:\/\//.test(address) && (hostname.includes('.') || hostname === 'localhost') ? address.replace(/[()\\*[\]]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`) : '';
    } catch { return ''; }
}

const BLOCKS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'FIGURE', 'TABLE', 'TR', 'UL', 'OL', 'LI', 'DL', 'DT', 'DD', 'HR']);
const SKIPPED = new Set(['STYLE', 'SCRIPT', 'HEAD', 'TITLE', 'META', 'LINK', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'IFRAME', 'OBJECT']);

/** Blocks of text in an element: [{ prefix, runs: [{ text, bold, italic, href }] }]. "\n" in a run is a line break. */
function readBlocks(root) {
    const blocks = [];
    let current = null;
    const add = (text, style, prefix) => {
        if (!current) blocks.push(current = { prefix, runs: [] });
        const last = current.runs.at(-1);
        if (last && last.bold === style.bold && last.italic === style.italic && last.href === style.href) last.text += text;
        else current.runs.push({ text, ...style });
    };
    const walk = (node, style, prefix) => {
        for (const child of node.childNodes) {
            if (child.nodeType === 3) {
                const text = child.nodeValue.replace(PRIVATE, '').replace(/\u200B|\uFEFF/g, '').replace(/[\s\u00A0]+/g, ' ');
                if (text && (current || text !== ' ')) add(text, style, prefix);
                continue;
            }
            if (child.nodeType !== 1) continue;
            const name = child.nodeName.toUpperCase();
            if (SKIPPED.has(name)) continue;
            if (name === 'BR') { add('\n', style, prefix); continue; }
            const next = { ...style };
            if (name === 'B' || name === 'STRONG' || /^H[1-6]$/.test(name)) next.bold = true;
            if (name === 'I' || name === 'EM') next.italic = true;
            // Google Docs and others say it with styles, and wrap everything in a <b> that isn't bold.
            const css = child.getAttribute?.('style') || '';
            const weight = /(?:^|;)\s*font-weight\s*:\s*([\w]+)/i.exec(css)?.[1]?.toLowerCase();
            if (weight) next.bold = weight === 'bold' || weight === 'bolder' || Number(weight) >= 600;
            const slant = /(?:^|;)\s*font-style\s*:\s*(\w+)/i.exec(css)?.[1]?.toLowerCase();
            if (slant) next.italic = slant === 'italic' || slant === 'oblique';
            if (name === 'A') next.href = linkAddress(/^(https?:)?\/\//i.test(child.getAttribute('href') || '') ? child.getAttribute('href').replace(/^\/\//, 'https://') : '') || style.href;
            if (!BLOCKS.has(name)) {
                walk(child, next, prefix);
                if ((name === 'TD' || name === 'TH') && current) add(' ', style, prefix);
                continue;
            }
            // Google Docs puts a <p> inside each <li>: it belongs to that item.
            const inItem = prefix && (name === 'P' || name === 'DIV') && node.nodeName.toUpperCase() === 'LI' && (!current || !current.runs.length);
            if (!inItem) current = null;
            let mark = name === 'UL' || name === 'OL' ? '' : prefix;
            if (name === 'LI') {
                const list = child.parentNode;
                mark = list?.nodeName.toUpperCase() === 'OL' ? `${[...list.childNodes].filter(n => n.nodeName.toUpperCase() === 'LI').indexOf(child) + 1}. ` : '- ';
            }
            walk(child, next, mark);
            current = null;
        }
    };
    walk(root, { bold: false, italic: false, href: '' }, '');
    return blocks;
}

/** One line's runs as stored text. */
function writeLine(runs) {
    const write = escape => {
        const clean = text => escape ? text.replace(/\\(?=[\\*_[\]]|$)|[*_[\]]/g, '\\$&') : text;
        let out = '';
        for (let i = 0; i < runs.length; i++) {
            const { href } = runs[i];
            if (!href) { out += styled(runs[i], runs[i - 1], runs[i + 1], clean); continue; }
            let label = '';
            const from = i;
            for (; i < runs.length && runs[i].href === href; i++) label += styled(runs[i], i > from ? runs[i - 1] : null, runs[i + 1]?.href === href ? runs[i + 1] : null, text => clean(text).replace(/(^|[^\\])([[\]])/g, '$1\\$2'));
            i--;
            const [, before, words, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(label);
            out += words ? `${before}[${words}](${href})${after}` : label;
        }
        return out;
    };
    // Marks someone typed themselves are only escaped when they would otherwise format something.
    const escaped = write(true);
    const simple = write(false);
    return inline(simple, HTML) === inline(escaped, HTML) ? simple : escaped;
}

function styled(run, before, after, clean) {
    const [, lead, words, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(run.text);
    if (!words) return run.text;
    const text = clean(words);
    if (run.bold) return `${lead}**${run.italic ? `_${text}_` : text}**${trail}`;
    if (!run.italic) return lead + text + trail;
    // "_" doesn't work next to a letter, as in "un_believ_able".
    const touches = (other, pattern) => other && !other.bold && !other.italic && !other.href && pattern.test(other.text);
    const inWord = (!lead && touches(before, /[_\p{L}\p{N}]$/u)) || (!trail && touches(after, /^[_\p{L}\p{N}]/u));
    return `${lead}${inWord ? `*${text}*` : `_${text}_`}${trail}`;
}

/** What is in an element (the editor, or something pasted) as stored text. Unknown formatting is dropped. */
export function elementToRichText(root) {
    let out = '';
    let previous = null;
    for (const { prefix, runs } of readBlocks(root)) {
        const lines = [[]];
        for (const run of runs) {
            run.text.split('\n').forEach((text, i) => {
                if (i) lines.push([]);
                if (text) lines.at(-1).push({ ...run, text });
            });
        }
        const written = lines.map(line => writeLine(line).replace(/ {2,}/g, ' ').trim());
        const text = prefix ? prefix + written.filter(Boolean).join(' ') : written.join('\n').trim();
        if (!text || text === prefix) continue;
        if (out) out += prefix && previous ? '\n' : '\n\n';
        out += text;
        previous = prefix;
    }
    return out.replace(/\n{3,}/g, '\n\n');
}

// Approved client quotes in the item window. The server decides what may be shown and how each client is described.
const FIRST = 3;

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

const loaded = new Map();
const changed = new Set(); // items whose quotes were arranged here since they were read

/** Approved quotes and answers for an item: { quotes, faqs }. Never throws; the item is complete without them. */
export function loadClientWords(record) {
    const stores = (Array.isArray(record.fields?.Stores) ? record.fields.Stores : []).slice(0, 20);
    if (!/^rec[A-Za-z0-9]{14}$/.test(record.id) || !stores.length) return Promise.resolve({ quotes: [], faqs: [] });
    const saved = loaded.get(record.id);
    if (saved && Date.now() - saved.at < 60000) return saved.words;
    const words = fetch(`/api/client-quotes?${new URLSearchParams({ itemId: record.id, stores: stores.join(',') })}`, changed.delete(record.id) ? { cache: 'reload' } : {})
        .then(response => response.ok ? response.json() : Promise.reject(new Error(String(response.status))))
        .then(({ quotes = [], faqs = [] }) => ({ quotes, faqs }))
        .catch(() => {
            loaded.delete(record.id);
            return { quotes: [], faqs: [] };
        });
    loaded.set(record.id, { at: Date.now(), words });
    return words;
}

/** Read an item's words again, after its quotes were arranged. */
export function forgetClientWords(itemId) {
    loaded.delete(itemId);
    changed.add(itemId);
}

/** Fill `section` with quotes about the item, or leave it hidden when there are none. */
export async function renderClientQuotes(section, record, isCurrent) {
    section.hidden = true;
    section.replaceChildren();
    const { quotes } = await loadClientWords(record);
    if (!isCurrent() || !quotes.length) return;
    const list = el('ul', {}, ...quotes.map(({ text, credit, general }, index) => el('li', { hidden: index >= FIRST },
        el('blockquote', { textContent: `“${text}”` }),
        el('p', { textContent: `${credit}${general ? ', about our events in general' : ''}` }))));
    section.replaceChildren(el('h3', { textContent: 'What clients say' }), list);
    if (quotes.length > FIRST) {
        const more = el('button', { type: 'button', className: 'modal-description-more', textContent: `Show ${quotes.length - FIRST} more` });
        more.onclick = () => {
            for (const item of list.children) item.hidden = false;
            more.remove();
        };
        section.append(more);
    }
    section.hidden = false;
}

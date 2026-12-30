// Puts an item's approved client quotes in order: which one leads, and which are hidden there. Used in
// Edit Item and on the store dashboard. Every change is saved straight away, for every shop.
function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
}

async function request(query, body) {
    const response = await fetch(`/api/item-quotes${query}`, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${localStorage.getItem('jwt')}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body && JSON.stringify(body),
    }).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (!response?.ok || !data) throw new Error(data?.error || 'Could not connect. Check your connection and try again.');
    return data;
}

/** Fills `container`. Resolves to how many quotes there are. */
export async function mountQuoteArranger(container, { storeId, itemId, onSaved = () => {} }) {
    const status = el('p', { className: 'quote-arranger-status' });
    status.setAttribute('role', 'status');
    const list = el('ol', { className: 'quote-arranger-list' });
    container.classList.add('quote-arranger');
    container.replaceChildren(status, list);
    const say = (message, error = false) => {
        status.textContent = message;
        status.classList.toggle('is-error', error);
    };
    say('Loading quotes…');
    let quotes;
    try {
        ({ quotes } = await request(`?${new URLSearchParams({ storeId, itemId })}`));
    } catch (error) {
        say(error.message, true);
        return 0;
    }
    const hint = () => {
        const hidden = quotes.filter(quote => quote.hidden).length;
        return !quotes.length ? 'No approved quotes yet.' : `Drag quotes, or use the arrows. The first one shown leads. ${hidden ? `${hidden} hidden here. ` : ''}Changes save right away, for every shop that offers this.`;
    };

    // One save at a time, always ending with the latest order.
    let saved = quotes.map(quote => ({ ...quote }));
    let saving = false;
    let again = false;
    async function save() {
        if (saving) { again = true; return; }
        saving = true;
        say('Saving…');
        const sent = quotes.map(quote => ({ ...quote }));
        try {
            await request('', { storeId, itemId, order: sent.map(({ id }) => id), hidden: sent.filter(quote => quote.hidden).map(({ id }) => id) });
            saved = sent;
            onSaved();
            if (!again) say(`Saved. ${hint()}`);
        } catch (error) {
            if (!again) {
                quotes = saved.map(quote => ({ ...quote }));
                draw();
                say(`Not saved: ${error.message}`, true);
            }
        }
        saving = false;
        if (again) { again = false; void save(); }
    }

    let dragged = null;
    function move(quote, to, focus) {
        const from = quotes.indexOf(quote);
        if (from < 0 || to < 0 || to >= quotes.length || from === to) return;
        quotes.splice(to, 0, ...quotes.splice(from, 1));
        draw();
        // Keep the keyboard where it was; at either end only the other arrow is left.
        const moved = list.children[to];
        (moved.querySelector(`[data-do="${focus}"]:not(:disabled)`) || (focus && moved.querySelector('button:not(:disabled)')))?.focus();
        void save();
    }

    function draw() {
        const lead = quotes.find(quote => !quote.hidden);
        list.replaceChildren(...quotes.map((quote, index) => {
            const about = `quote ${index + 1}, ${quote.credit}`;
            const button = (name, text, label, onclick, disabled = false) => {
                const node = el('button', { type: 'button', textContent: text, onclick, disabled });
                node.dataset.do = name;
                node.setAttribute('aria-label', `${label} ${about}`);
                return node;
            };
            const row = el('li', { className: quote.hidden ? 'is-hidden' : quote === lead ? 'is-lead' : '', draggable: quotes.length > 1 },
                (quote === lead || quote.hidden) && el('span', { className: 'quote-arranger-badge', textContent: quote.hidden ? 'Hidden' : 'Leads' }),
                el('blockquote', { textContent: `“${quote.text}”` }),
                el('small', { textContent: `${quote.credit}${quote.general ? ' · about the company in general' : ''}` }),
                el('div', { className: 'quote-arranger-controls' },
                    button('up', '↑', 'Move up', () => move(quote, index - 1, 'up'), index === 0),
                    button('down', '↓', 'Move down', () => move(quote, index + 1, 'down'), index === quotes.length - 1),
                    quote !== lead && !quote.hidden && button('lead', 'Make it lead', 'Lead with', () => move(quote, 0, 'down')),
                    button('hide', quote.hidden ? 'Show' : 'Hide', quote.hidden ? 'Show' : 'Hide', () => {
                        quote.hidden = !quote.hidden;
                        draw();
                        list.children[index].querySelector('[data-do="hide"]').focus();
                        void save();
                    })));
            row.addEventListener('dragstart', event => {
                dragged = quote;
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', '');
            });
            row.addEventListener('dragend', () => { dragged = null; });
            row.addEventListener('dragover', event => { if (dragged && dragged !== quote) { event.preventDefault(); row.classList.add('is-target'); } });
            row.addEventListener('dragleave', () => row.classList.remove('is-target'));
            row.addEventListener('drop', event => {
                event.preventDefault();
                row.classList.remove('is-target');
                if (dragged) move(dragged, quotes.indexOf(quote));
            });
            return row;
        }));
    }
    draw();
    say(hint());
    return quotes.length;
}

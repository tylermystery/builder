// "Needs attention" on the store dashboard: items shoppers can see with something missing, and a way
// to say one is fine as it is. Finished events, which stores leave out on their own, are listed below.
const endpoint = '/api/catalog-attention';
const KINDS = [
    ['past', 'Date has passed', 'Still offered, but the date on it is over.'],
    ['date', 'Event without a date', 'Stays listed until it has a date that passes.'],
    ['price', 'No price', 'Shoppers see no price on the item or its options.'],
    ['photo', 'No photo', 'Shoppers see a placeholder picture.'],
];
const labels = Object.fromEntries(KINDS);

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
}

async function request(query, body) {
    const response = await fetch(`${endpoint}${query}`, {
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('jwt') || ''}` }
    }).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (!response?.ok || !data) throw new Error(data?.error || 'The catalog could not be checked. Try again shortly.');
    return data;
}

const day = value => {
    const date = new Date(`${String(value).slice(0, 10)}T12:00:00`);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

export async function mountCatalogAttention(container, { storeId } = {}) {
    const status = el('p', { className: 'status-msg', textContent: 'Checking the catalog…' });
    status.setAttribute('role', 'status');
    const lists = el('div', { className: 'attention-lists' });
    const again = el('button', { type: 'button', className: 'btn-secondary', textContent: 'Check again' });
    container.replaceChildren(status, lists, again);
    const say = (text, warning = false) => { status.textContent = text; status.classList.toggle('error', warning); };
    let data = null;
    let busy = false;

    const open = item => `/?${new URLSearchParams({ shopId: storeId, openItem: item.key })}`;
    const link = (href, text, name) => {
        const a = el('a', { href, target: '_blank', rel: 'noopener', textContent: text });
        if (name) a.setAttribute('aria-label', `${text}: ${name}`);
        return a;
    };

    function row(item, note, button) {
        return el('li', {},
            el('span', { className: 'organizer-name' }, link(open(item), item.name), note && el('small', { textContent: note })),
            // An event's date is changed in its plan.
            item.planId && link(`/?session=${encodeURIComponent(item.planId)}`, 'Open plan', item.name), button);
    }

    function markButton(item, problem, fine) {
        if (!data.canEdit) return null;
        const button = el('button', { type: 'button', className: 'btn-link', textContent: fine ? 'It’s fine' : 'Undo', disabled: busy });
        button.setAttribute('aria-label', fine ? `${item.name} is fine with this: ${labels[problem]}` : `List ${item.name} again: ${labels[problem]}`);
        button.addEventListener('click', async () => {
            busy = true;
            lists.querySelectorAll('button').forEach(other => { other.disabled = true; });
            try {
                await request('', { storeId, itemId: item.key, problem, fine });
                item.fine = fine ? [...item.fine, problem] : item.fine.filter(entry => entry !== problem);
                busy = false;
                show();
                // The button is gone; keep the keyboard where it was.
                status.tabIndex = -1;
                status.focus({ preventScroll: true });
            } catch (error) {
                busy = false;
                show();
                say(error.message, true);
            }
        });
        return button;
    }

    const opened = new Set(['past', 'date']);
    function group(id, title, help, rows) {
        if (!rows.length) return null;
        const details = el('details', { className: 'settings-section', open: opened.has(id) },
            el('summary', {}, el('span', { textContent: `${title} (${rows.length})` }), el('small', { textContent: help })),
            el('ul', { className: 'attention-list' }, ...rows));
        details.addEventListener('toggle', () => { if (details.open) opened.add(id); else opened.delete(id); });
        return details;
    }

    function show() {
        const waiting = item => item.problems.filter(problem => !item.fine.includes(problem));
        const count = data.items.filter(item => waiting(item).length).length;
        lists.replaceChildren(...[
            ...KINDS.map(([id, title, help]) => group(id, title, help, data.items.filter(item => waiting(item).includes(id))
                .map(item => row(item, [item.type, id === 'past' && day(item.date)].filter(Boolean).join(' · '), markButton(item, id, true))))),
            group('finished', 'Finished events', 'Already out of the store. Their links, RSVPs and plans still work.', data.finished.map(item => row(item, day(item.date)))),
            group('fine', 'Marked as fine', 'Left out of the lists above.', data.items.flatMap(item => item.fine.map(problem => row(item, labels[problem], markButton(item, problem, false))))),
        ].filter(Boolean));
        say([count ? `${count} of ${data.checked} items could use a look.` : `Nothing needs attention among ${data.checked} items.`,
            data.unchecked && `Photos of ${data.unchecked} could not be checked right now.`,
            !data.canEdit && 'Items can be marked as fine on the live site only.'].filter(Boolean).join(' '));
    }

    async function load() {
        again.disabled = true;
        say('Checking the catalog…');
        try {
            data = await request(`?${new URLSearchParams({ storeId })}`);
            show();
        } catch (error) { say(error.message, true); }
        again.disabled = false;
    }
    again.addEventListener('click', load);
    return load();
}

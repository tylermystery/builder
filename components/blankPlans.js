// "Blank plans" on the store dashboard: look through the plans nobody put anything in, then delete them.
// Shown only to WTF publishers, because it covers every store.
const endpoint = '/api/blank-plans';
const BATCH = 50;

async function request(query = '', body) {
    const response = await fetch(`${endpoint}${query}`, {
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('jwt') || ''}` }
    }).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (!response?.ok || !data) throw new Error(data?.error || 'The plans are unavailable right now. Try again shortly.');
    return data;
}

const count = number => `${number.toLocaleString('en-US')} blank plan${number === 1 ? '' : 's'}`;
const element = (tag, props) => Object.assign(document.createElement(tag), props);

export async function mountBlankPlans(section) {
    try { await request('?check'); } catch { return; } // stays hidden
    const status = element('p', { className: 'status-msg' });
    status.setAttribute('role', 'status');
    const list = element('details', { hidden: true });
    const find = element('button', { type: 'button', className: 'btn-secondary', textContent: 'Find blank plans' });
    const remove = element('button', { type: 'button', className: 'btn-danger', hidden: true });
    for (const button of [find, remove]) button.style.cssText = 'margin: 12px 8px 0 0;';
    section.querySelector('[data-blank-plans]').replaceChildren(status, list, find, remove);
    section.hidden = false;
    const say = (text, warning = false) => { status.textContent = text; status.classList.toggle('error', warning); };
    let plans = [];

    function show() {
        list.hidden = remove.hidden = !plans.length;
        remove.textContent = `Delete ${count(plans.length)}`;
        const rows = element('ul', {});
        rows.style.cssText = 'max-height: 320px; overflow: auto; margin: 8px 0; padding-left: 20px;';
        rows.append(...plans.map(plan => {
            const row = element('li', {});
            const link = element('a', { href: `/?session=${encodeURIComponent(plan.id)}`, target: '_blank', rel: 'noopener', textContent: new Date(plan.createdAt).toLocaleString() });
            row.append(link, plan.signedIn ? ' · someone signed in' : ' · a visitor');
            return row;
        }));
        list.replaceChildren(element('summary', { textContent: 'See the list' }), rows);
    }

    async function busy(work) {
        find.disabled = remove.disabled = true;
        try { await work(); } catch (error) { say(error.message, true); }
        find.disabled = remove.disabled = false;
    }

    find.addEventListener('click', () => busy(async () => {
        const found = [];
        let scanned = 0, offset = '';
        plans = [];
        show();
        do {
            say(`Looking… ${scanned.toLocaleString('en-US')} plans checked`);
            const part = await request(offset ? `?offset=${encodeURIComponent(offset)}` : '');
            found.push(...part.plans);
            scanned += part.scanned;
            offset = part.offset;
        } while (offset);
        plans = found.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        show();
        say(`${count(plans.length)} among ${scanned.toLocaleString('en-US')} plans. Plans from the last 7 days are left out.`);
    }));

    remove.addEventListener('click', () => {
        if (!window.confirm(`Delete ${count(plans.length)}? They disappear from everyone's plan list, and links to them stop working.`)) return;
        void busy(async () => {
            const total = plans.length;
            let deleted = 0, kept = 0;
            try {
                while (plans.length) {
                    say(`Deleting… ${deleted.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`);
                    const result = await request('', { ids: plans.slice(0, BATCH).map(plan => plan.id) });
                    deleted += result.deleted;
                    kept += result.kept;
                    plans = plans.slice(BATCH);
                }
                say(`Deleted ${count(deleted)}.${kept ? ` ${kept} were kept because they are in use now or already gone.` : ''}`);
            } catch (error) { say(`Deleted ${count(deleted)}, then stopped. ${error.message}`, true); }
            show();
        });
    });
}

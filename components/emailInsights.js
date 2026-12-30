// "Quotes & questions from email" on the store dashboard: search a connected Gmail inbox for
// client praise and common questions, then decide which to use. An approved quote appears on its
// activity's page, without naming the client unless they agreed. An approved answer appears in the
// activity's full-screen view.
import { mountQuoteArranger } from './quoteArranger.js';
import { generalLabel, isOnSite, publicQuote } from '../utils/quoteIdentity.mjs';

const endpoint = '/api/email-insights';
const PAGE = 15;
const YEARS = 5;
const tabs = [
    ['quotes', 'Quotes to review', row => row.kind === 'quote' && row.status === 'suggested'],
    ['approved', 'Quotes on the site', row => row.kind === 'quote' && row.status === 'approved'],
    ['questions', 'Questions to review', row => row.kind === 'faq' && row.status === 'suggested'],
    ['answers', 'Answers on the site', row => row.kind === 'faq' && row.status === 'approved'],
    ['rejected', 'Not used', row => row.status === 'rejected'],
];
const permissions = [['not_asked', 'Not asked yet'], ['asked', 'Asked, waiting'], ['granted', 'Said yes'], ['declined', 'Said no']];
const connectResults = {
    connected: ['Mailbox connected. Choose the dates and start the search.'],
    cancelled: ['Google sign-in was cancelled. No mailbox was connected.', true],
    permission: ['Google didn’t allow reading email. Connect again and tick the box to view your email messages.', true],
    expired: ['That Google sign-in expired. Connect the mailbox again.', true],
    credentials: ['Google didn’t accept this site’s client ID and secret. Both must come from the same Google OAuth client.', true],
    'gmail-off': ['The Gmail API is turned off in this site’s Google Cloud project. Turn it on, wait a few minutes, then connect again.', true],
    error: ['The mailbox could not be connected. Try again.', true],
};
const day = value => new Date(value).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
const isoDay = date => date.toISOString().slice(0, 10);

/** The next search to offer: five years back at first, then the five years before the oldest search. */
export function nextSearch(scans, now = new Date()) {
    const back = date => new Date(Date.UTC(date.getUTCFullYear() - YEARS, date.getUTCMonth(), date.getUTCDate()));
    const finished = scans.filter(scan => scan.status === 'done');
    if (!finished.length) return { from: isoDay(back(now)), to: isoDay(now) };
    const oldest = new Date(Math.min(...finished.map(scan => new Date(scan.search_from).getTime())));
    return { from: isoDay(back(oldest)), to: isoDay(oldest) };
}

/** The email asking a client for permission, for the publisher to check and send. */
export function permissionEmail(row, storeName, itemName) {
    const first = row.client_name?.split(/\s+/)[0];
    return {
        subject: `May we share your kind words about ${storeName}?`,
        body: `Hi${first ? ` ${first}` : ''},\n\nThank you again for celebrating with us! You wrote something about your ${itemName || 'event'} that made our day:\n\n“${row.text}”\n\nMay we share this on our website, social media and emails? If so, just reply “yes” and tell us how you’d like to be named, for example:\n\n- Full name and company\n- First name and last initial\n- Role and industry only, such as “HR lead, Bay Area tech company”\n\nNo problem at all if you’d rather not.\n\nThank you!\n${storeName}`,
    };
}

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
    return node;
}
const button = (label, onclick, className = 'btn-secondary') => el('button', { type: 'button', textContent: label, onclick, className });

export function mountEmailInsights(container, { storeId, storeName = 'our team' } = {}) {
    let data = null;
    let tab = 'quotes';
    let shown = PAGE;
    let busy = false;
    let timer = null;
    let arranging = null; // the activity whose quotes are being put in order
    const status = el('p', { className: 'email-payments-status' });
    status.setAttribute('role', 'status');
    const body = el('div', { className: 'email-payments-body' });
    container.replaceChildren(el('div', { className: 'email-payments email-insights' }, status, body));
    const say = (message, error = false) => {
        status.textContent = message;
        status.classList.toggle('is-error', error);
    };

    async function request(payload, query = {}) {
        const token = localStorage.getItem('jwt');
        if (!token) throw new Error('Sign in as a store publisher to see quotes and questions from email.');
        let response;
        try {
            response = await fetch(payload ? endpoint : `${endpoint}?${new URLSearchParams({ storeId, ...query })}`, {
                method: payload ? 'POST' : 'GET',
                headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
                body: payload ? JSON.stringify({ ...payload, storeId }) : undefined,
            });
        } catch {
            throw new Error('Could not connect. Check your connection and try again.');
        }
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) throw new Error(result?.error || 'Quotes and questions from email are temporarily unavailable. Try again shortly.');
        return result;
    }

    async function load() {
        data = await request();
        render();
        watch();
    }

    async function run(message, payload, done = '') {
        if (busy) return;
        busy = true;
        container.inert = true;
        say(message);
        let failed = null;
        try { await request(payload); } catch (error) { failed = error; }
        // After a refused change the list stays as it is, so what was typed isn't lost.
        if (!failed) try { await load(); } catch (error) { failed = error; }
        busy = false;
        container.inert = false;
        say(failed ? failed.message : done, Boolean(failed));
        if (failed) status.scrollIntoView?.({ block: 'nearest' });
    }
    const update = (row, changes, done) => run('Saving…', { action: 'update', insightId: row.id, ...changes }, done);

    const running = () => data.scans.find(scan => scan.status === 'running');

    /** While a search runs, refresh its progress only, so reviewing isn't interrupted. */
    function watch() {
        clearTimeout(timer);
        if (!running()) return;
        timer = setTimeout(async () => {
            if (!container.isConnected) return;
            try {
                const { scans } = await request(null, { progress: 1 });
                const before = running();
                data.scans = scans;
                const now = running();
                if (!now) {
                    if (!busy && !container.querySelector('.email-insights-edit[open]')) await load();
                    else progress();
                    const ended = scans.find(scan => scan.id === before?.id);
                    if (ended?.status === 'done') say('Search finished.');
                    return;
                }
                progress();
                if (now.stalled) await request({ action: 'resume', scanId: now.id });
            } catch { /* try again on the next turn */ }
            watch();
        }, 5000);
    }

    const progressBox = el('div', { className: 'email-insights-progress' });
    function progress() {
        const scan = running() || data.scans.find(item => item.status === 'paused');
        if (!scan) {
            const last = data.scans.find(item => item.status === 'done');
            return progressBox.replaceChildren(...(last ? [el('small', { textContent: `Last search covered ${day(last.search_from)} to ${day(last.search_to)}: ${last.conversations_read.toLocaleString()} conversations read.` })] : []));
        }
        const count = `${scan.conversations_read.toLocaleString()} conversations read${scan.reached_at ? `, back to ${day(scan.reached_at)}` : ''}`;
        const live = scan.status === 'running';
        const waiting = live && scan.last_error;
        const retry = waiting && new Date(scan.lease_until) > new Date() ? ` It tries again by itself at about ${new Date(scan.lease_until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : ' It tries again by itself shortly.';
        return progressBox.replaceChildren(el('div', { className: 'email-payments-notice' },
            el('strong', { textContent: waiting ? 'Search waiting' : live ? 'Searching…' : 'Search paused' }), ` ${count}. `,
            waiting ? `${scan.last_error}${retry}` : live ? 'About 40 conversations a minute, the most Gmail allows. You can close this page. New quotes appear when you refresh the list, and questions when the search finishes.' : scan.last_error || '',
            el('div', { className: 'email-payments-actions' }, ...(live
                ? [button('Refresh the list', () => { say(''); load().catch(error => say(error.message, true)); }), waiting && button('Try now', () => run('Trying again…', { action: 'resume', scanId: scan.id })), button('Pause', () => run('Pausing…', { action: 'stop', scanId: scan.id }, 'Search paused.'))].filter(Boolean)
                : [button('Continue', () => run('Continuing…', { action: 'resume', scanId: scan.id }), 'btn-primary')]))));
    }

    async function connect() {
        if (busy) return;
        say('Opening Google…');
        try {
            window.location.assign((await request({ action: 'connect' })).authorizationUrl);
        } catch (error) {
            say(error.message, true);
        }
    }

    function searchForm(mailboxes) {
        const next = nextSearch(data.scans);
        const today = isoDay(new Date());
        const mailbox = el('select', {}, ...mailboxes.map(item => el('option', { value: item.id, textContent: item.email })));
        const from = el('input', { type: 'date', value: next.from, max: today, required: true });
        const to = el('input', { type: 'date', value: next.to, max: today, required: true });
        const form = el('form', { className: 'email-payments-connect' }, mailboxes.length > 1 && el('label', {}, 'Mailbox', mailbox), el('label', {}, 'From', from), el('label', {}, 'To', to),
            el('button', { type: 'submit', className: 'btn-primary', textContent: 'Find quotes and questions' }));
        form.onsubmit = event => {
            event.preventDefault();
            run('Starting the search…', { action: 'scan', mailboxId: mailbox.value, from: from.value, to: to.value });
        };
        return form;
    }

    function setup() {
        if (!data.configured) return el('p', { className: 'email-payments-notice' }, 'Gmail isn’t set up for this site yet. Its administrator needs to add the Google credentials, with this address as an authorized redirect: ', el('code', { textContent: data.callbackUrl }));
        const intro = el('p', {}, 'Finds praise from past clients and the questions they often ask. It can read email but never sends or changes it. Matching conversations are read by an AI service, only what it finds is saved here, and nothing goes on the site until you approve it.');
        if (!data.mailboxes.length) return el('div', {}, intro, button('Connect Gmail', connect, 'btn-primary'));
        const active = data.mailboxes.filter(item => item.status === 'active');
        const list = el('ul', { className: 'email-payments-mailboxes' }, ...data.mailboxes.map(mailbox => el('li', {},
            el('div', {}, el('strong', { textContent: mailbox.email }), mailbox.status === 'reconnect' ? el('small', { className: 'is-error', textContent: 'Google needs you to connect this mailbox again.' }) : mailbox.find_payments && el('small', { textContent: 'Also used by Payments from Email' })),
            !mailbox.find_payments && button('Disconnect', () => {
                if (confirm(`Disconnect ${mailbox.email}? Quotes and questions already found stay here.`)) run('Disconnecting…', { action: 'disconnect', mailboxId: mailbox.id }, 'Mailbox disconnected.');
            }))));
        const unfinished = data.scans.some(scan => scan.status !== 'done');
        return el('div', { className: 'email-insights-setup' }, intro, list, active.length && !unfinished ? searchForm(active) : null,
            el('details', { open: !active.length }, el('summary', { textContent: !active.length ? 'Connect a mailbox' : unfinished && !running() ? 'Search other dates, or connect another mailbox' : 'Connect another mailbox' }), active.length && unfinished && !running() ? searchForm(active) : null, el('p', {}, button('Connect Gmail', connect))));
    }

    const mailLink = (mailboxId, threadId, label) => {
        const mailbox = data.mailboxes.find(item => item.id === mailboxId);
        return el('a', { href: `https://mail.google.com/mail/?${new URLSearchParams(mailbox ? { authuser: mailbox.email } : {})}#all/${encodeURIComponent(threadId)}`, target: '_blank', rel: 'noopener', textContent: label });
    };

    function itemPicker(row) {
        const select = el('select', { onchange: () => update(row, { itemId: select.value }, 'Activity saved.') },
            el('option', { value: '', textContent: row.kind === 'quote' ? 'The company in general' : 'Every activity' }), ...data.items.map(item => el('option', { value: item.id, textContent: item.name })));
        if (row.item_id && !data.items.some(item => item.id === row.item_id)) select.append(el('option', { value: row.item_id, textContent: 'An activity that is no longer available' }));
        select.value = row.item_id || '';
        return el('label', {}, 'About', select);
    }

    function editor(row) {
        const quote = row.kind === 'quote';
        const words = el('textarea', { value: row.text, rows: quote ? 4 : 2, maxLength: 600, required: true });
        const answer = quote ? null : el('textarea', { value: row.answer, rows: 4, maxLength: 1500, required: true });
        const form = el('form', {}, el('label', {}, quote ? 'Quote' : 'Question', words), quote && el('small', { textContent: 'You can cut words but not change them. Mark a gap with “…”, or replace a name like [our host]. If the client agreed to be named, different words need their permission again.' }), answer && el('label', {}, 'Answer', answer),
            el('div', { className: 'email-payments-actions' }, el('button', { type: 'submit', className: 'btn-primary', textContent: 'Save changes' }), quote && row.text !== row.original_text && button('Use the original', () => { words.value = row.original_text; })));
        form.onsubmit = event => {
            event.preventDefault();
            update(row, { text: words.value, ...(answer ? { answer: answer.value } : {}) }, 'Changes saved.');
        };
        return el('details', { className: 'email-insights-edit' }, el('summary', { textContent: quote ? 'Shorten' : 'Edit' }), form);
    }

    function permissionControls(row) {
        const itemName = data.items.find(item => item.id === row.item_id)?.name;
        const mailbox = data.mailboxes.find(item => item.id === row.mailbox_id);
        const { subject, body: message } = permissionEmail(row, storeName, itemName);
        const compose = `https://mail.google.com/mail/?${new URLSearchParams({ ...(mailbox ? { authuser: mailbox.email } : {}), view: 'cm', fs: '1', to: row.client_email || '', su: subject, body: message })}`;
        const label = el('input', { type: 'text', maxLength: 120, value: row.public_label || '', placeholder: generalLabel(row) });
        const general = el('form', { className: 'email-payments-connect' }, el('label', {}, 'Describe the client as', label), el('button', { type: 'submit', className: 'btn-secondary', textContent: 'Save' }));
        general.onsubmit = event => {
            event.preventDefault();
            update(row, { label: label.value }, 'Saved.');
        };
        const answer = el('select', {}, ...permissions.map(([value, label]) => el('option', { value, textContent: label })));
        answer.value = row.permission;
        const credit = el('input', { type: 'text', maxLength: 120, value: row.credit || '', placeholder: 'Dana R., Acme Robotics' });
        const form = el('form', { className: 'email-payments-connect' }, el('label', {}, 'Client’s permission', answer), el('label', {}, 'Named as', credit), el('button', { type: 'submit', className: 'btn-secondary', textContent: 'Save' }));
        form.onsubmit = event => {
            event.preventDefault();
            update(row, { permission: answer.value, credit: credit.value }, 'Saved.');
        };
        const named = row.permission === 'granted';
        return el('div', {}, named ? null : general, el('details', { open: row.permission !== 'not_asked' }, el('summary', { textContent: named ? 'Named with permission' : 'Name the client instead' }), named ? null : el('p', {}, el('a', { href: compose, target: '_blank', rel: 'noopener', textContent: 'Write the permission email in Gmail' }), ' (you check it and send it)'), form));
    }

    function card(row) {
        const quote = row.kind === 'quote';
        const badge = quote && row.status === 'approved' ? (isOnSite(row) ? ['On the site', 'good'] : ['Client said no, not on the site', 'warn'])
            : !quote && row.times_asked > 1 ? [`Asked ${row.times_asked} times`, 'good'] : null;
        const who = [row.client_name, row.client_company].filter(Boolean).join(', ') || row.client_email;
        const links = quote ? [mailLink(row.mailbox_id, row.thread_id, 'Open email')] : row.sources.map((source, index) => mailLink(source.mailboxId, source.threadId, `Email ${index + 1}`));
        const facts = el('p', { className: 'email-payments-facts' }, [quote && who, row.said_at && day(row.said_at)].filter(Boolean).join(' · '), ...links.flatMap(link => [' · ', link]));
        const seen = publicQuote(row);
        const preview = quote && row.status !== 'rejected' && row.permission !== 'declined' && el('p', { className: 'email-insights-preview' }, el('strong', { textContent: row.status === 'approved' ? 'Visitors see: ' : 'Visitors would see: ' }), `“${seen.text}” – ${seen.credit}`);
        const decide = (label, value, message, className) => button(label, () => update(row, { status: value }, message), className);
        const actions = row.status === 'suggested'
            ? [decide('Approve and show', 'approved', quote ? 'Approved. It’s on the site now, without naming the client.' : 'Approved. It’s on the site now, in the full-screen view.', 'btn-primary'), decide('Don’t use', 'rejected', 'Moved to “Not used”.')]
            : [decide(quote && isOnSite(row) ? 'Take off the site' : 'Move back to review', 'suggested', 'Back in the review list.')];
        return el('li', { className: 'email-payments-card' },
            el('div', { className: 'email-payments-heading' }, el(quote ? 'blockquote' : 'strong', { textContent: quote ? `“${row.text}”` : row.text }), badge && el('span', { className: `email-payments-badge ${badge[1]}`, textContent: badge[0] })),
            !quote && el('p', { textContent: row.answer }), facts,
            preview,
            row.needs_check && row.status !== 'rejected' && el('p', { className: 'is-error', textContent: `Check before using: ${row.needs_check}` }),
            row.status !== 'rejected' && el('div', { className: 'email-payments-connect' }, itemPicker(row)), row.status !== 'rejected' && editor(row),
            quote && row.status === 'approved' && permissionControls(row),
            el('div', { className: 'email-payments-actions' }, ...actions));
    }

    /** Which quote leads on an activity's page, and which it leaves out. */
    function arranger() {
        const own = new Map();
        for (const row of data.insights.filter(isOnSite)) if (row.item_id) own.set(row.item_id, (own.get(row.item_id) || 0) + 1);
        const items = [...data.items].sort((a, b) => (own.get(b.id) || 0) - (own.get(a.id) || 0) || a.name.localeCompare(b.name));
        const box = el('div');
        const select = el('select', { onchange: () => { arranging = select.value; void show(); } }, el('option', { value: '', textContent: 'Choose an activity' }),
            ...items.map(item => el('option', { value: item.id, textContent: own.get(item.id) ? `${item.name} (${own.get(item.id)} of its own)` : item.name })));
        select.value = arranging || '';
        const show = async () => { if (arranging) await mountQuoteArranger(box, { storeId, itemId: arranging }); else box.replaceChildren(); };
        const details = el('details', { className: 'email-insights-arrange', open: Boolean(arranging) }, el('summary', { textContent: 'Put an activity’s quotes in order' }),
            el('p', { textContent: 'Choose which quote leads on its page, and hide ones you don’t want there. Hiding one here doesn’t take it off your other activities.' }), el('label', {}, 'Activity', select), box);
        if (arranging) void show();
        return details;
    }

    function render() {
        progress();
        const parts = [setup(), progressBox];
        if (data.insights.length) {
            const lists = new Map(tabs.map(([key, , match]) => [key, data.insights.filter(match)]));
            const visible = lists.get(tab);
            parts.push(el('div', { className: 'email-payments-tabs' }, ...tabs.map(([key, label]) => {
                const item = button(`${label} (${lists.get(key).length})`, () => { tab = key; shown = PAGE; say(''); render(); });
                item.setAttribute('aria-pressed', String(tab === key));
                return item;
            })));
            if (tab === 'quotes' && visible.length) parts.push(el('small', { textContent: 'The client’s name and company are taken out for you. Check for anyone else’s name before you approve.' }));
            if (tab === 'approved' && visible.some(isOnSite)) parts.push(arranger());
            if (tab === 'rejected' && visible.length) parts.push(el('small', { textContent: 'Unused quotes and the client’s details are erased after a week.' }));
            parts.push(visible.length ? el('ul', { className: 'email-payments-list' }, ...visible.slice(0, shown).map(card)) : el('p', { textContent: tab === 'questions' && running() ? 'Questions are grouped and listed when the search finishes.' : 'Nothing here right now.' }));
            if (visible.length > shown) parts.push(button(`Show more (${visible.length - shown} left)`, () => { shown += PAGE; render(); }));
        } else if (data.scans.some(scan => scan.status === 'done')) parts.push(el('p', { textContent: 'No quotes or questions were found in those dates.' }));
        body.replaceChildren(...parts);
    }

    (async () => {
        const url = new URL(window.location.href);
        const result = url.searchParams.get('quotes');
        const [message, failed] = connectResults[result] || [];
        if (result) {
            url.searchParams.delete('quotes');
            window.history.replaceState(null, '', url);
        }
        say(message || 'Loading…', failed);
        try {
            await load();
            if (!message) say('');
            if (result) container.scrollIntoView?.();
        } catch (error) {
            say(error.message, true);
        }
    })();
}

// "Payments from email" on the store dashboard: connect a Gmail inbox, then check which plan
// each payment found there is for. Nothing is added to a plan until a publisher confirms it, except a ticket
// order's own payment: with its order code in the note and the exact amount, it confirms that order by itself.
const endpoint = '/api/email-payments';
const PAGE = 20;
const money = cents => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const day = value => new Date(`${value}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
const monthName = value => new Date(`${value}-01T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long' });
const tabs = [['review', 'To review'], ['matched', 'Recorded'], ['ignored', 'Not customer payments']];
const tabOf = payment => (['pending', 'recording'].includes(payment.status) ? 'review' : payment.status);
const connectResults = {
    connected: ['Mailbox connected. Looking for payments…'],
    cancelled: ['Google sign-in was cancelled. No mailbox was connected.', true],
    permission: ['Google didn’t allow reading email. Connect again and tick the box to view your email messages.', true],
    expired: ['That Google sign-in expired. Connect the mailbox again.', true],
    credentials: ['Google didn’t accept this site’s client ID and secret. Both must come from the same Google OAuth client, and the site must be redeployed after either changes.', true],
    'gmail-off': ['The Gmail API is turned off in this site’s Google Cloud project. Turn it on, wait a few minutes, then connect again.', true],
    error: ['The mailbox could not be connected. Try again.', true],
};

/** January 1 of this year, or of last year during January and February, when people are still closing it. */
export function defaultStart(now = new Date()) {
    return `${now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear()}-01-01`;
}

/** A typed amount in cents, or null when it isn't one. */
export function toCents(value) {
    const text = String(value).trim().replace(/[$,]/g, '');
    return /^\d{1,8}(?:\.\d{1,2})?$/.test(text) && Number(text) > 0 ? Math.round(Number(text) * 100) : null;
}

export function summarize(payments) {
    const sum = list => list.reduce((total, payment) => total + (payment.amount_cents || 0), 0);
    const real = payments.filter(payment => payment.status !== 'ignored');
    const recorded = real.filter(payment => payment.status === 'matched');
    const review = real.filter(payment => payment.status !== 'matched');
    return { found: sum(real), recorded: sum(recorded), review: sum(review), foundCount: real.length, recordedCount: recorded.length, reviewCount: review.length };
}

function el(tag, props = {}, ...children) {
    const { dataset, ...rest } = props;
    const node = Object.assign(document.createElement(tag), rest);
    Object.assign(node.dataset, dataset);
    node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
    return node;
}
const button = (label, onclick, className = 'btn-secondary') => el('button', { type: 'button', textContent: label, onclick, className });

export function mountEmailPayments(container, { storeId } = {}) {
    let data = null;
    let tab = 'review';
    let month = '';
    let shown = PAGE;
    let busy = false;
    const status = el('p', { className: 'email-payments-status' });
    status.setAttribute('role', 'status');
    const body = el('div', { className: 'email-payments-body' });
    container.replaceChildren(el('div', { className: 'email-payments' }, status, body));

    const say = (message, error = false) => {
        status.textContent = message;
        status.classList.toggle('is-error', error);
    };

    async function request(payload) {
        const token = localStorage.getItem('jwt');
        if (!token) throw new Error('Sign in as a store publisher to see payments from email.');
        let response;
        try {
            response = await fetch(payload ? endpoint : `${endpoint}?${new URLSearchParams({ storeId })}`, {
                method: payload ? 'POST' : 'GET',
                headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
                body: payload ? JSON.stringify({ ...payload, storeId }) : undefined,
            });
        } catch {
            throw new Error('Could not connect. Check your connection and try again.');
        }
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) throw new Error(result?.error || 'Payments from email are temporarily unavailable. Try again shortly.');
        return result;
    }

    async function load() {
        data = await request();
        render();
    }

    /** Run one change at a time, then show the latest list. */
    async function run(message, work, done) {
        if (busy) return;
        busy = true;
        container.inert = true;
        say(message);
        let outcome;
        let failed = null;
        try { outcome = await work(); } catch (error) { failed = error; }
        try { await load(); } catch (error) { failed ||= error; }
        busy = false;
        container.inert = false;
        if (failed) say(failed.message, true);
        else say(typeof done === 'function' ? done(outcome) : done || '');
        status.scrollIntoView?.({ block: 'nearest' });
    }

    const act = (payment, action, extra, message, done) => run(message, () => request({ action, paymentId: payment.id, ...extra }), done);

    async function checkMailboxes() {
        let found = 0;
        let tickets = 0;
        for (const mailbox of data.mailboxes.filter(item => item.status === 'active')) {
            // Each request reads for a few seconds and says whether there is more.
            for (let turn = 0; turn < 100; turn += 1) {
                const result = await request({ action: 'sync', mailboxId: mailbox.id });
                if (result.error) throw new Error(result.error);
                if (result.busy) return 'This mailbox is already being checked. Refresh in a minute.';
                found += result.found;
                tickets += result.tickets || 0;
                if (result.done) break;
                say(`Reading ${mailbox.email}… ${found} payment${found === 1 ? '' : 's'} found so far.`);
            }
        }
        return `${found ? `${found} new payment${found === 1 ? '' : 's'} found.` : 'No new payments found.'}${tickets ? ` ${tickets} ticket order${tickets === 1 ? '' : 's'} confirmed.` : ''}`;
    }
    const check = message => run(message || 'Checking for new payments…', checkMailboxes, outcome => outcome);

    async function connect(from) {
        if (busy) return;
        say('Opening Google…');
        try {
            const { authorizationUrl } = await request({ action: 'connect', from, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
            window.location.assign(authorizationUrl);
        } catch (error) {
            say(error.message, true);
        }
    }

    function connectForm(label) {
        const from = el('input', { type: 'date', value: defaultStart(), max: new Date().toISOString().slice(0, 10), required: true });
        const form = el('form', { className: 'email-payments-connect' }, el('label', {}, 'Look back to', from), el('button', { type: 'submit', className: 'btn-primary', textContent: label }));
        form.onsubmit = event => { event.preventDefault(); connect(from.value); };
        return form;
    }

    function setup() {
        if (!data.configured) {
            return el('p', { className: 'email-payments-notice' }, 'Gmail isn’t set up for this site yet. Its administrator needs to add the Google credentials, with this address as an authorized redirect: ', el('code', { textContent: data.callbackUrl }));
        }
        if (!data.mailboxes.length) {
            return el('div', {}, el('p', {}, `Connect the Gmail inbox that gets this store’s payment emails. It searches only for payment emails from ${Object.values(data.sources).join(', ')}, and never sends or changes email.`), connectForm('Connect Gmail'));
        }
        const list = el('ul', { className: 'email-payments-mailboxes' }, ...data.mailboxes.map(mailbox => {
            const reconnect = mailbox.status === 'reconnect';
            const from = new Date(mailbox.history_from).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
            const checked = mailbox.last_error || (mailbox.unfinished ? 'Not finished reading yet' : `Checked ${new Date(mailbox.last_checked_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`);
            return el('li', {}, el('div', {}, el('strong', { textContent: mailbox.email }), el('small', { className: mailbox.last_error ? 'is-error' : '', textContent: `${checked} · Looking back to ${from}` })),
                el('div', { className: 'email-payments-actions' }, reconnect ? null : button('Check now', () => check()),
                    button('Disconnect', () => {
                        if (confirm(`Disconnect ${mailbox.email}? Payments already found stay here, but new ones won’t be added. Quotes & Questions from Email can’t search it either until you connect it again.`)) run('Disconnecting…', () => request({ action: 'disconnect', mailboxId: mailbox.id }), 'Mailbox disconnected.');
                    })));
        }));
        const start = el('input', { type: 'date', value: defaultStart(), max: new Date().toISOString().slice(0, 10), required: true });
        const rescan = el('form', { className: 'email-payments-connect' }, el('label', {}, 'Search again from', start), el('button', { type: 'submit', className: 'btn-secondary', textContent: 'Search again' }));
        rescan.onsubmit = event => {
            event.preventDefault();
            run('Searching from the new date…', async () => {
                for (const mailbox of data.mailboxes.filter(item => item.status === 'active')) await request({ action: 'rescan', mailboxId: mailbox.id, from: start.value });
                return checkMailboxes();
            }, outcome => outcome);
        };
        return el('div', {}, list, el('details', { open: data.mailboxes.every(item => item.status === 'reconnect') },
            el('summary', { textContent: 'Search further back, or connect a mailbox' }), rescan, connectForm('Connect Gmail')));
    }

    const sharesText = shares => shares.filter(share => share.cents).map(share => (share.cents < 0 ? `${money(-share.cents)} credit used from ${share.name}` : `${money(share.cents)} on ${share.name}`)).join(', ');

    /** One plan and its share of the payment, with a search over every plan of the store. */
    function allocationRow(options, amountCents, onChange) {
        const select = el('select', { ariaLabel: 'Plan' });
        const fill = list => select.replaceChildren(el('option', { value: '', textContent: 'Choose a plan…' }), ...list.map(option => el('option', {
            value: option.planId, textContent: `${option.name}${Number.isInteger(option.dueCents) ? ` (${option.dueCents < 0 ? `${money(-option.dueCents)} credit` : `${money(option.dueCents)} due`})` : ''}`,
        })));
        fill(options);
        const search = el('input', { type: 'search', placeholder: 'Search all plans', ariaLabel: 'Search all plans' });
        search.oninput = () => {
            const query = search.value.trim().toLowerCase();
            const matches = query ? data.plans.filter(plan => plan.name.toLowerCase().includes(query)).slice(0, 50).map(plan => ({ planId: plan.id, name: plan.name })) : options;
            fill(matches);
            if (query && matches.length) select.value = matches[0].planId;
            onChange();
        };
        select.onchange = onChange;
        const amount = el('input', { type: 'text', inputMode: 'decimal', ariaLabel: 'Amount for this plan', value: amountCents ? (amountCents / 100).toFixed(2) : '', placeholder: '0.00', oninput: onChange });
        const divide = el('input', { type: 'checkbox', checked: true, onchange: onChange });
        const shares = el('small');
        const divided = el('div', { className: 'email-payments-divide', hidden: true }, el('label', {}, divide, ' Divide with its linked plans'), shares);
        divided.setAttribute('aria-live', 'polite');
        const row = el('div', { className: 'email-payments-allocation' }, select, search, el('span', { className: 'email-payments-amount' }, '$', amount), divided);
        const canDivide = () => data.parents?.includes(select.value);
        return { row, select, showShares: text => { divided.hidden = !canDivide(); shares.textContent = text; },
            read: () => ({ planId: select.value, amountCents: toCents(amount.value), divide: Boolean(canDivide() && divide.checked), name: select.selectedOptions[0]?.textContent }) };
    }

    function reviewControls(payment) {
        if (payment.status === 'recording') {
            return el('div', {}, el('p', { textContent: `Saving to ${payment.allocations.map(row => row.name).join(', ')} didn’t finish.` }), el('div', { className: 'email-payments-actions' },
                button('Finish recording', () => act(payment, 'confirm', {}, 'Finishing…', 'Payment recorded.'), 'btn-primary'),
                button('Undo', () => act(payment, 'reopen', {}, 'Undoing…', 'Back in the review list.'))));
        }
        const { suggestion } = payment;
        const forTicket = ticketControls(payment, suggestion?.ticket);
        const rows = [];
        const holder = el('div', { className: 'email-payments-allocations' });
        const left = el('small');
        const confirmButton = button('Add to plan', () => {
            const allocations = rows.map(row => row.read());
            act(payment, 'confirm', { allocations: allocations.map(({ planId, amountCents, divide }) => ({ planId, amountCents, divide })) }, 'Adding the payment…', `${money(allocations.reduce((sum, row) => sum + row.amountCents, 0))} recorded.`);
        }, 'btn-primary');
        let asked = 0;
        let timer;
        /** Show what each linked plan would get, as the server works it out. */
        const showDivision = (values, ready) => {
            const turn = ++asked;
            clearTimeout(timer);
            for (const [index, row] of rows.entries()) row.showShares(values[index].divide && ready ? 'Working out what each plan gets…' : '');
            if (!ready || !values.some(value => value.divide)) return;
            timer = setTimeout(async () => {
                let result;
                let problem = '';
                try {
                    result = await request({ action: 'preview', paymentId: payment.id, allocations: values.map(({ planId, amountCents, divide }) => ({ planId, amountCents, divide })) });
                } catch (error) { problem = error.message; }
                if (turn !== asked) return;
                for (const [index, row] of rows.entries()) {
                    const { shares } = result?.allocations[index] || {};
                    row.showShares(!values[index].divide ? '' : problem || (shares ? sharesText(shares) : 'Nothing is owed on its linked plans, so it all stays on this plan.'));
                }
            }, 400);
        };
        const refresh = () => {
            const values = rows.map(row => row.read());
            const total = values.reduce((sum, value) => sum + (value.amountCents || 0), 0);
            const remaining = payment.amount_cents ? payment.amount_cents - total : 0;
            const repeated = new Set(values.map(value => value.planId)).size !== values.length;
            confirmButton.disabled = remaining < 0 || repeated || values.some(value => !value.planId || !value.amountCents);
            confirmButton.textContent = rows.length > 1 ? 'Add to plans' : 'Add to plan';
            left.textContent = repeated ? 'Choose each plan only once.' : remaining < 0 ? `${money(-remaining)} more than the payment.` : remaining > 0 ? `${money(remaining)} won’t be added to a plan.` : '';
            showDivision(values, !confirmButton.disabled);
        };
        const add = (amountCents, choose) => {
            const row = allocationRow(suggestion?.options || [], amountCents, refresh);
            if (choose) row.select.value = choose;
            rows.push(row);
            holder.append(row.row);
            refresh();
        };
        add(payment.amount_cents, suggestion?.recorded ? '' : suggestion?.options[0]?.planId);
        const actions = el('div', { className: 'email-payments-actions' }, confirmButton,
            button('Split across plans', () => add(null)),
            button('Not a customer payment', () => act(payment, 'ignore', {}, 'Setting aside…', 'Set aside. You can bring it back from “Not customer payments”.')));
        if (!suggestion?.recorded && forTicket) {
            return el('div', {}, forTicket, el('details', { open: !suggestion.ticket.best && !suggestion.ticket.note }, el('summary', { textContent: 'It isn’t for a ticket' }), holder, left, actions));
        }
        if (!suggestion?.recorded) return el('div', {}, holder, left, actions);
        const { recorded } = suggestion;
        return el('div', {}, el('p', { className: 'email-payments-notice' }, 'A manual payment for this amount is already on ', el('strong', { textContent: recorded.name }), '.'),
            el('div', { className: 'email-payments-actions' }, button('Same payment, don’t add again', () => act(payment, 'link', { planId: recorded.planId, entryId: recorded.entryId }, 'Matching…', 'Matched. Nothing was added to the plan.'), 'btn-primary')),
            el('details', {}, el('summary', { textContent: 'It’s a different payment' }), holder, left, actions));
    }

    /** Ticket orders waiting for this amount. One with the payer's name, or the order's code, is chosen already. */
    function ticketControls(payment, ticket) {
        if (!ticket) return null;
        const parts = [];
        if (ticket.note) parts.push(el('p', { className: 'email-payments-notice', textContent: ticket.note }));
        if (ticket.options.length) {
            const select = el('select', { ariaLabel: 'Ticket order' }, el('option', { value: '', textContent: 'Choose a ticket order…' }),
                ...ticket.options.map((option, index) => el('option', { value: String(index), textContent: `${option.name}: ${option.tickets}, ${option.event} (${option.code})` })));
            const chosen = ticket.options.findIndex(({ orderId }) => orderId === ticket.best);
            if (chosen >= 0) select.value = String(chosen);
            const confirmButton = button('Confirm these tickets', () => {
                const { planId, orderId } = ticket.options[Number(select.value)];
                act(payment, 'confirm', { ticket: { planId, orderId } }, 'Confirming the tickets…', 'Tickets confirmed. The guest gets an email.');
            }, 'btn-primary');
            const refresh = () => { confirmButton.disabled = select.value === ''; };
            select.onchange = refresh;
            refresh();
            const by = ticket.options[chosen]?.by;
            parts.push(el('p', { className: 'email-payments-notice', textContent: by === 'code' ? 'This has a ticket order’s code.' : by === 'name' ? 'This looks like a ticket: the name and amount match.' : 'A ticket order for this amount is waiting for its payment.' }),
                el('div', { className: 'email-payments-allocation' }, select), el('div', { className: 'email-payments-actions' }, confirmButton));
        }
        return el('div', { className: 'email-payments-ticket' }, ...parts);
    }

    function badge(payment) {
        if (payment.status === 'recording') return ['Not finished', 'warn'];
        if (payment.status !== 'pending') return payment.allocations.some(row => row.voided) ? ['Voided on the plan', 'warn'] : null;
        if (!payment.verified) return ['Sender not verified', 'warn'];
        if (payment.problem) return ['Check the email', 'warn'];
        if (payment.suggestion?.recorded) return ['May already be recorded', 'warn'];
        if (payment.suggestion?.ticket?.best) return ['Likely a ticket', 'good'];
        if (payment.suggestion?.likely) return ['Likely match', 'good'];
        return payment.suggestion?.options.length ? ['Possible match', ''] : ['No match yet', ''];
    }

    function paymentCard(payment) {
        const mark = badge(payment);
        const mailbox = data.mailboxes.find(item => item.id === payment.mailbox_id);
        const facts = [day(payment.received_on), data.sources[payment.source] || payment.source, payment.destination && `to ${payment.destination}`, payment.fee_cents && `${money(payment.fee_cents)} fee`].filter(Boolean).join(' · ');
        const card = el('li', { className: 'email-payments-card' },
            el('div', { className: 'email-payments-heading' }, el('strong', { textContent: `${payment.amount_cents ? money(payment.amount_cents) : 'Amount unknown'} from ${payment.payer || 'unknown payer'}` }), mark && el('span', { className: `email-payments-badge ${mark[1]}`, textContent: mark[0] })),
            el('p', { className: 'email-payments-facts' }, facts, ' · ', el('a', { href: `https://mail.google.com/mail/?${new URLSearchParams(mailbox ? { authuser: mailbox.email } : {})}#all/${encodeURIComponent(payment.message_id)}`, target: '_blank', rel: 'noopener', textContent: 'Open email' })),
            payment.memo && el('p', { textContent: `“${payment.memo}”` }),
            payment.problem && payment.status === 'pending' && el('p', { className: 'is-error', textContent: `${payment.problem}${payment.payer ? '' : ` Subject: ${payment.subject}`}` }),
            !payment.verified && payment.status === 'pending' && el('p', { className: 'is-error', textContent: 'Gmail couldn’t confirm who sent this. Check your account for the money before adding it.' }));
        if (tabOf(payment) === 'review') card.append(reviewControls(payment));
        else if (payment.status === 'matched') {
            const added = payment.allocations.some(row => !row.entryId);
            card.append(el('ul', { className: 'email-payments-plans' }, ...payment.allocations.map(row => el('li', { textContent: `${money(row.amountCents)} on ${row.name}${row.ticket ? ` (${row.ticket}${row.automatic ? ', matched by its order code' : ''})` : ''}${row.entryId ? ' (recorded by hand)' : ''}${row.voided ? ' (voided on the plan)' : ''}${row.shares ? `, divided: ${sharesText(row.shares)}` : ''}` }))),
                el('div', { className: 'email-payments-actions' }, button('Undo', () => {
                    if (!added || confirm(`Undo this match? The payment is voided on the plan and returns to the review list.${payment.allocations.some(row => row.ticketOrderId) ? ' The ticket order waits for its payment again; the guest isn’t told.' : ''}`)) act(payment, 'reopen', {}, 'Undoing…', 'Back in the review list.');
                })));
        } else {
            card.append(el('p', { textContent: payment.ignored_reason || '' }), el('div', { className: 'email-payments-actions' }, button('Move to review', () => act(payment, 'reopen', {}, 'Moving…', 'Back in the review list.'))));
        }
        return card;
    }

    function confirmLikely(likely) {
        const total = money(likely.reduce((sum, payment) => sum + payment.amount_cents, 0));
        const lines = likely.slice(0, 15).map(payment => `${money(payment.amount_cents)} from ${payment.payer} → ${payment.suggestion.options[0].name}${data.parents?.includes(payment.suggestion.options[0].planId) ? ' and its linked plans' : ''}`);
        if (likely.length > 15) lines.push(`…and ${likely.length - 15} more`);
        if (!confirm(`Add ${likely.length} likely matches (${total}) to these plans?\n\n${lines.join('\n')}`)) return;
        run('Adding payments…', async () => {
            let count = 0;
            for (const payment of likely) {
                say(`Adding ${count + 1} of ${likely.length}…`);
                try {
                    await request({ action: 'confirm', paymentId: payment.id, allocations: [{ planId: payment.suggestion.options[0].planId, amountCents: payment.amount_cents, divide: Boolean(data.parents?.includes(payment.suggestion.options[0].planId)) }] });
                } catch (error) {
                    throw new Error(`${count} of ${likely.length} payments were recorded before a problem: ${error.message}`);
                }
                count += 1;
            }
            return count;
        }, count => `${count} payments recorded.`);
    }

    function render() {
        const parts = [setup()];
        if (data.payments.length) {
            const months = [...new Set(data.payments.map(payment => payment.received_on.slice(0, 7)))].sort().reverse();
            if (month && !months.includes(month)) month = '';
            const inMonth = data.payments.filter(payment => !month || payment.received_on.startsWith(month));
            const totals = summarize(inMonth);
            const picker = el('select', { onchange: () => { month = picker.value; shown = PAGE; render(); } }, el('option', { value: '', textContent: 'All dates' }), ...months.map(value => el('option', { value, textContent: monthName(value) })));
            picker.value = month;
            const stat = (label, cents, count) => el('div', {}, el('dt', { textContent: label }), el('dd', {}, el('strong', { textContent: money(cents) }), ` ${count} payment${count === 1 ? '' : 's'}`));
            const visible = inMonth.filter(payment => tabOf(payment) === tab);
            const likely = visible.filter(payment => payment.status === 'pending' && payment.suggestion?.likely).sort((first, second) => new Date(first.received_at) - new Date(second.received_at));
            parts.push(
                el('div', { className: 'email-payments-summary' }, el('label', {}, 'Show', picker),
                    el('dl', {}, stat('Found', totals.found, totals.foundCount), stat('Recorded', totals.recorded, totals.recordedCount), stat('To review', totals.review, totals.reviewCount))),
                el('div', { className: 'email-payments-tabs' }, ...tabs.map(([key, label]) => {
                    const item = button(`${label} (${inMonth.filter(payment => tabOf(payment) === key).length})`, () => { tab = key; shown = PAGE; render(); });
                    item.setAttribute('aria-pressed', String(tab === key));
                    return item;
                })));
            if (tab === 'review' && likely.length > 1) parts.push(el('div', {}, button(`Add all ${likely.length} likely matches`, () => confirmLikely(likely), 'btn-primary')));
            parts.push(visible.length ? el('ul', { className: 'email-payments-list' }, ...visible.slice(0, shown).map(paymentCard)) : el('p', { textContent: tab === 'review' ? 'Nothing to review.' : 'Nothing here yet.' }));
            if (visible.length > shown) parts.push(button(`Show more (${visible.length - shown} left)`, () => { shown += PAGE; render(); }));
        } else if (data.mailboxes.length) parts.push(el('p', { textContent: 'No payments found yet.' }));
        body.replaceChildren(...parts);
    }

    (async () => {
        const url = new URL(window.location.href);
        const result = url.searchParams.get('mailbox');
        const [message, failed] = connectResults[result] || [];
        if (result) {
            url.searchParams.delete('mailbox');
            window.history.replaceState(null, '', url);
            container.scrollIntoView?.();
        }
        say(message || 'Loading…', failed);
        try {
            await load();
            if (!failed) say('');
            if (result === 'connected' || (!failed && data.mailboxes.some(item => item.status === 'active' && item.unfinished))) await check(message || 'Reading the mailbox…');
        } catch (error) {
            say(error.message, true);
        }
    })();
}

import { formatPaymentDate } from '../utils/paymentHistory.mjs';

const endpoint = '/api/record-direct-payment';
const labels = { 'direct-cash': 'Cash', 'direct-check': 'Check', 'direct-etransfer': 'E-Transfer', 'direct-zelle': 'Zelle', 'direct-cashapp': 'Cash App', 'direct-ach': 'ACH', 'direct-other': 'Other' };
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const recordId = /^rec[A-Za-z0-9]{10,20}$/;

function localDate(value = new Date()) {
    if (!Number.isFinite(value.getTime())) return '';
    return [value.getFullYear(), value.getMonth() + 1, value.getDate()]
        .map(part => String(part).padStart(2, '0')).join('-');
}

export async function requestPayments(method, payload) {
    const token = localStorage.getItem('jwt');
    if (!token) throw new Error('Sign in as a store publisher to manage manual payments.');
    const requestId = crypto.randomUUID();
    const operation = method === 'GET' ? (payload.sessionId ? 'load-payments' : 'load-plans') : method;
    const headers = { Authorization: `Bearer ${token}`, 'X-Payment-Request-Id': requestId };
    const isGet = method === 'GET';
    if (!isGet) headers['Content-Type'] = 'application/json';
    let response;
    try {
        response = await fetch(isGet ? `${endpoint}?${new URLSearchParams(payload)}` : endpoint, {
            method, headers, body: isGet ? undefined : JSON.stringify(payload),
        });
    } catch {
        console.warn('[manual-payments] Request failed before receiving a response.', { requestId, operation });
        throw new Error(`Could not connect to manual payments. Reference: ${requestId}`);
    }
    const reachedHandler = response.headers.get('x-payment-request-id') === requestId;
    const data = await response.json().catch(() => null);
    const validData = operation === 'load-plans' ? Array.isArray(data?.sessions)
        : Array.isArray(data?.payments) && Number.isFinite(data?.newTotal);
    if (!response.ok || !validData) {
        console.warn('[manual-payments] Request failed.', { requestId, operation, status: response.status, reachedHandler });
        const message = reachedHandler && typeof data?.error === 'string'
            ? data.error : `The manual payment request failed (HTTP ${response.status}).`;
        throw new Error(`${message} Reference: ${requestId}`);
    }
    return data;
}

export function mountManualPayments(container, { sessionId, storeId, onChange, planWord = 'plan' } = {}) {
    container.innerHTML = `
        <div class="manual-payments">
            ${sessionId ? '' : `<form class="manual-payments-session"><label>Session / Booking ID
                <input type="text" list="manual-payment-sessions" placeholder="Paste a session ID (rec…)" autocomplete="off">
                <datalist id="manual-payment-sessions"></datalist>
                <small>Choose a recent plan or paste the session ID from its link.</small>
            </label><button type="submit">Load plan</button></form>`}
            <form class="manual-payments-form" hidden>
                <h4 data-form-title>Record a payment</h4>
                <div class="manual-payments-fields">
                    <label>Amount ($)<input name="amount" type="number" min="0.01" step="0.01" placeholder="0.00" required></label>
                    <label>Payment date<input name="paymentDate" type="date" required></label>
                    <label>Method<select name="method">${Object.entries(labels).map(([key, value]) => `<option value="${key}">${value}</option>`).join('')}</select></label>
                </div>
                <label>Note <span>(optional)</span><textarea name="note" rows="2" placeholder="e.g., Cash payment at pickup"></textarea></label>
                <div class="manual-payments-receipt">
                    <label class="manual-payments-check"><input name="sendReceipt" type="checkbox" ${sessionId ? '' : 'checked'}> Email a receipt to the customer</label>
                    <div class="manual-payments-fields">
                        <label>Customer name <span>(optional)</span><input name="customerName" type="text" autocomplete="off"></label>
                        <label>Customer email<input name="customerEmail" type="email" placeholder="name@example.com" autocomplete="off"></label>
                    </div>
                </div>
                <div class="manual-payments-actions">
                    <button type="submit" class="manual-payments-primary">Record payment</button>
                    <button type="button" data-cancel hidden>Cancel edit</button>
                </div>
            </form>
            <p class="manual-payments-status" role="status" aria-live="polite"></p>
            <div class="manual-payments-actions" data-reload hidden><button type="button">Reload payments</button></div>
            <section class="manual-payments-history" hidden>
                <div class="manual-payments-heading"><h4>Manual payment history</h4><output></output></div>
                <ul></ul>
                <p data-empty>No manual payments recorded yet.</p>
            </section>
        </div>`;

    const form = container.querySelector('.manual-payments-form');
    const fields = form.elements;
    const sessionInput = container.querySelector('.manual-payments-session input');
    const loadButton = container.querySelector('.manual-payments-session button');
    const suggestions = container.querySelector('datalist');
    const status = container.querySelector('[role="status"]');
    const reload = container.querySelector('[data-reload]');
    const history = container.querySelector('.manual-payments-history');
    const list = history.querySelector('ul');
    const formTitle = form.querySelector('[data-form-title]');
    const cancel = form.querySelector('[data-cancel]');
    const submit = form.querySelector('[type="submit"]');
    const receipt = form.querySelector('.manual-payments-receipt');
    const recent = new Map();
    let selected = null;
    let editing = null;
    let total = 0;
    let loading = 0;
    let saving = false;
    const currentSession = () => sessionId || sessionInput?.value.trim();
    const payload = id => ({ sessionId: id, ...(storeId ? { storeId } : {}) });

    function setStatus(message, error = false) {
        status.textContent = message;
        status.classList.toggle('is-error', error);
        reload.hidden = !error || !recordId.test(currentSession() || '');
    }

    function resetForm() {
        editing = null;
        form.reset();
        fields.paymentDate.value = localDate();
        fields.customerEmail.required = fields.sendReceipt.checked;
        receipt.hidden = false;
        cancel.hidden = true;
        formTitle.textContent = 'Record a payment';
        submit.textContent = 'Record payment';
    }

    function edit(payment) {
        editing = payment;
        fields.amount.value = payment.amount;
        fields.paymentDate.value = payment.paymentDate || localDate(new Date(payment.date));
        fields.method.value = payment.method;
        fields.note.value = payment.note || '';
        fields.customerEmail.required = false;
        receipt.hidden = true;
        cancel.hidden = false;
        formTitle.textContent = 'Edit payment';
        submit.textContent = 'Save changes';
        fields.amount.focus();
    }

    function render({ payments, newTotal }, id) {
        selected = id;
        total = newTotal;
        history.querySelector('output').textContent = `${money.format(total)} received`;
        history.querySelector('[data-empty]').hidden = payments.length > 0;
        list.replaceChildren();
        for (const payment of [...payments].sort((first, second) => new Date(second.date) - new Date(first.date))) {
            const row = document.createElement('li');
            const detail = document.createElement('div');
            const title = document.createElement('strong');
            const date = formatPaymentDate(payment, { year: 'numeric', month: 'short', day: 'numeric' });
            title.textContent = `${money.format(payment.amount)} · ${labels[payment.method]} · ${date}`;
            detail.append(title);
            if (payment.note) {
                const note = document.createElement('p');
                note.textContent = payment.note;
                detail.append(note);
            }
            row.append(detail);
            if (payment.status === 'voided') {
                const badge = document.createElement('span');
                badge.className = 'manual-payments-badge';
                badge.textContent = 'Voided';
                row.append(badge);
            } else {
                const actions = document.createElement('div');
                actions.className = 'manual-payments-actions';
                for (const [label, handler] of [['Edit', () => edit(payment)], ['Void', () => {
                    if (window.confirm(`Void this ${money.format(payment.amount)} payment? It stays in history but no longer counts toward the ${planWord} balance. This does not issue a refund.`)) {
                        save('DELETE', { paymentId: payment.id, version: payment.version });
                    }
                }]]) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.textContent = label;
                    button.setAttribute('aria-label', `${label} ${title.textContent} payment`);
                    button.addEventListener('click', handler);
                    actions.append(button);
                }
                row.append(actions);
            }
            list.append(row);
        }
        const option = recent.get(id);
        if (option) option.element.label = `${option.name} (${money.format(total)} received)`;
        form.hidden = history.hidden = false;
    }

    async function load() {
        if (saving) return;
        const id = currentSession();
        const requestId = ++loading;
        selected = null;
        form.hidden = history.hidden = true;
        if (!id) return setStatus('Choose a plan to manage its manual payments.');
        if (!recordId.test(id)) return setStatus('Enter a valid session ID.', true);
        setStatus('Loading payments…');
        try {
            const result = await requestPayments('GET', payload(id));
            if (requestId !== loading || id !== currentSession()) return;
            resetForm();
            render(result, id);
            setStatus('');
        } catch (error) {
            if (requestId === loading && id === currentSession()) setStatus(error.message, true);
        }
    }

    async function save(method, values) {
        if (!selected || selected !== currentSession() || saving) return;
        const id = selected;
        saving = true;
        for (const field of form.elements) field.disabled = true;
        for (const button of list.querySelectorAll('button')) button.disabled = true;
        if (sessionInput) sessionInput.disabled = true;
        if (loadButton) loadButton.disabled = true;
        setStatus('Saving payment…');
        try {
            const result = await requestPayments(method, { ...payload(id), ...values });
            resetForm();
            render(result, id);
            const message = method === 'POST' ? 'Payment recorded.' : method === 'PATCH' ? 'Payment updated.' : 'Payment voided.';
            setStatus(message);
            await onChange?.(id, result);
        } catch (error) {
            setStatus(error.message, true);
        } finally {
            saving = false;
            for (const field of form.elements) field.disabled = false;
            for (const button of list.querySelectorAll('button')) button.disabled = false;
            if (sessionInput) sessionInput.disabled = false;
            if (loadButton) loadButton.disabled = false;
        }
    }

    fields.sendReceipt.addEventListener('change', () => { fields.customerEmail.required = fields.sendReceipt.checked; });
    cancel.addEventListener('click', resetForm);
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!selected || saving) return;
        const amount = fields.amount.valueAsNumber;
        const values = { amount, method: fields.method.value, paymentDate: fields.paymentDate.value, note: fields.note.value };
        if (editing) {
            if (!editing.paymentDate && values.paymentDate === localDate(new Date(editing.date))) delete values.paymentDate;
            save('PATCH', { ...values, paymentId: editing.id, version: editing.version });
        } else if (window.confirm(`Record ${money.format(amount)} by ${labels[values.method]}? New ${planWord} total: ${money.format(total + amount)} received.`)) {
            save('POST', { ...values, sendReceipt: fields.sendReceipt.checked, customerEmail: fields.customerEmail.value.trim(), customerName: fields.customerName.value.trim() });
        }
    });
    sessionInput?.closest('form').addEventListener('submit', event => { event.preventDefault(); load(); });
    sessionInput?.addEventListener('change', () => { if (selected !== currentSession()) load(); });
    sessionInput?.addEventListener('input', () => {
        if (selected !== currentSession()) form.hidden = history.hidden = true;
    });
    reload.querySelector('button').addEventListener('click', load);
    if (sessionInput && storeId) {
        requestPayments('GET', { storeId }).then(({ sessions }) => {
            for (const session of sessions) {
                const element = document.createElement('option');
                element.value = session.id;
                element.label = `${session.name} (${money.format(session.amountReceived)} received)`;
                suggestions.append(element);
                recent.set(session.id, { name: session.name, element });
            }
        }).catch(error => { if (!currentSession()) setStatus(error.message, true); });
    }
    load();
    return { get saving() { return saving; } };
}

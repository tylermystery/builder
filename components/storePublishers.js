// Who publishes for a store: the list, adding and removing people, and requests to join.
// Used in the shop list (platform publishers, any shop) and on the store dashboard (its own publishers).
import { authHeader } from '../utils/signedIn.js';

const endpoint = '/api/store-publishers';

async function call(query, body) {
    const response = await fetch(`${endpoint}${query}`, {
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
        headers: { ...(body && { 'Content-Type': 'application/json' }), ...authHeader() },
    }).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (!response?.ok || !data) throw Object.assign(new Error(data?.error || 'Publishers are unavailable right now. Try again shortly.'), { noAccount: data?.noAccount === true });
    return data;
}

function element(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

function button(text, label, action) {
    const node = element('button', { type: 'button', className: 'store-publisher-btn', textContent: text });
    node.setAttribute('aria-label', label);
    node.addEventListener('click', () => action(node));
    return node;
}

function loadStyles() {
    if (document.querySelector('link[href="/css/store-publishers.css"]')) return;
    document.head.append(element('link', { rel: 'stylesheet', href: '/css/store-publishers.css' }));
}

const day = value => new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const nameOf = person => person.name || person.email || 'Account without an email';

function personRow(title, details, buttons) {
    const who = element('div', { className: 'store-publisher-who' }, title);
    if (details) who.append(element('small', { textContent: details }));
    return element('li', { className: 'store-publisher-row' }, who, ...buttons);
}

function requestRow(request, decide, showStore) {
    const name = nameOf(request);
    const details = [request.name && request.email, showStore && `Wants to publish for ${request.storeName || 'a shop'}`, `Asked ${day(request.at)}`].filter(Boolean).join(' · ');
    return personRow(name, details, [
        button('Approve', `Approve ${name}`, node => decide('approve', request, node)),
        button('Decline', `Decline ${name}`, node => decide('decline', request, node)),
    ]);
}

const approveQuestion = (request, storeName) => `Let ${request.email || nameOf(request)} publish for ${storeName || 'this shop'}? They can edit the shop, see its payments, and add or remove its publishers.`;

/** The publishers of one store. `onChange(ids)` gets the list's account ids after a change. */
export async function mountStorePublishers(container, { storeId, onChange = () => {} }) {
    loadStyles();
    const status = element('p', { className: 'store-publisher-status', textContent: 'Loading publishers…' });
    status.setAttribute('role', 'status');
    const body = element('div');
    container.classList.add('store-publishers');
    container.replaceChildren(status, body);
    const say = (text, warning = false) => { status.textContent = text; status.classList.toggle('store-publisher-error', warning); };
    let shop = '';

    async function change(data, done, control) {
        if (control) control.disabled = true;
        try {
            const result = await call('', { ...data, storeId });
            show(result);
            say(done);
            onChange(result.publisherIds);
            return true;
        } catch (error) {
            if (error.noAccount && confirm(`There is no account for ${data.email} yet. Check the spelling.\n\nSet one up? They get access the first time they sign in with this email.`)) {
                return await change({ ...data, createAccount: true }, done, control);
            }
            say(error.noAccount ? `${data.email} was not added.` : error.message, true);
            return false;
        } finally {
            if (control) control.disabled = false;
        }
    }

    function decide(action, request, control) {
        if (action === 'approve' && !confirm(approveQuestion(request, shop))) return;
        if (action === 'decline' && !confirm(`Decline ${nameOf(request)}? They can’t ask again, but you can still add them by email.`)) return;
        void change({ action, userId: request.userId }, action === 'approve' ? `${nameOf(request)} now publishes for ${shop}.` : 'Request declined.', control);
    }

    function remove(person, control) {
        const owner = person.isOwner ? '\n\nThis account is also linked as the shop’s owner. That link is separate and stays.' : '';
        if (!confirm(`Remove ${person.email || nameOf(person)} as a publisher of ${shop}?${owner}`)) return;
        void change({ action: 'remove', userId: person.userId }, `${nameOf(person)} no longer publishes for ${shop}.`, control);
    }

    function show({ name, canEdit, publishers, requests, changes }) {
        shop = name || 'this shop';
        const parts = [];
        if (requests.length) {
            parts.push(element('h4', { textContent: 'Asking for access' }),
                element('ul', {}, ...requests.map(request => requestRow(request, decide, false))),
                element('h4', { textContent: 'Publishers' }));
        }
        parts.push(publishers.length
            ? element('ul', {}, ...publishers.map(person => personRow(
                `${nameOf(person)}${person.isYou ? ' (you)' : ''}`,
                [person.name && person.email, person.isOwner && 'Shop owner'].filter(Boolean).join(' · '),
                canEdit && !person.isYou ? [button('Remove', `Remove ${nameOf(person)}`, node => remove(person, node))] : [],
            )))
            : element('p', { textContent: 'Nobody publishes for this shop yet.' }));
        if (canEdit) {
            const input = element('input', { type: 'email', required: true, maxLength: 254, placeholder: 'name@example.com', autocomplete: 'off' });
            input.setAttribute('aria-label', `Email of the publisher to add to ${shop}`);
            const add = element('button', { type: 'submit', className: 'store-publisher-btn', textContent: 'Add publisher' });
            const form = element('form', { className: 'store-publisher-form' }, input, add);
            form.addEventListener('submit', event => {
                event.preventDefault();
                const email = input.value.trim().toLowerCase();
                void change({ action: 'add', email }, `${email} now publishes for ${shop}. No email was sent, so let them know.`, add);
            });
            parts.push(form, element('small', { textContent: 'Publishers can edit the shop and its items, see its payments, and add or remove its publishers.' }));
        } else parts.push(element('small', { textContent: 'Publishers can only be changed on the live site.' }));
        if (changes.length) {
            parts.push(element('details', {}, element('summary', { textContent: 'Recent changes' }), element('ul', {}, ...changes.map(entry =>
                element('li', { textContent: `${day(entry.at)}: ${entry.who} ${entry.action} by ${entry.by}` })))));
        }
        body.replaceChildren(...parts);
    }

    try {
        show(await call(`?storeId=${encodeURIComponent(storeId)}`));
        say('');
    } catch (error) { say(error.message, true); }
}

/** Requests for every shop. The section stays empty when there are none. `onChange(storeId, ids)`. */
export async function mountAccessRequests(container, { onChange = () => {} } = {}) {
    loadStyles();
    let requests;
    try { ({ requests } = await call('?view=requests')); } catch { return; }
    if (!requests.length) return;
    const heading = element('h4', { className: 'shop-list-section-heading', textContent: 'Asking for access' });
    const status = element('p', { className: 'store-publisher-status' });
    status.setAttribute('role', 'status');
    const list = element('ul');
    container.classList.add('store-publishers');
    container.replaceChildren(heading, list, status);

    async function decide(action, request, control) {
        const question = action === 'approve' ? approveQuestion(request, request.storeName)
            : `Decline ${nameOf(request)}? They can’t ask again, but you can still add them by email.`;
        if (!confirm(question)) return;
        control.disabled = true;
        try {
            const result = await call('', { action, storeId: request.storeId, userId: request.userId });
            requests = requests.filter(other => other !== request);
            show();
            status.textContent = action === 'approve' ? `${nameOf(request)} now publishes for ${request.storeName}.` : 'Request declined.';
            status.classList.remove('store-publisher-error');
            onChange(request.storeId, result.publisherIds);
        } catch (error) {
            control.disabled = false;
            status.textContent = error.message;
            status.classList.add('store-publisher-error');
        }
    }
    const show = () => list.replaceChildren(...requests.map(request => requestRow(request, decide, true)));
    show();
}

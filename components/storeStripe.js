// "Stripe account" on the store dashboard: where this store's ticket sales are paid to. Keys are typed
// here once and never shown again.
const endpoint = '/api/store-stripe';

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
    return node;
}
const link = (href, text) => el('a', { href, target: '_blank', rel: 'noopener noreferrer', textContent: text });

export function mountStoreStripe(container, { storeId } = {}) {
    let busy = false;
    let data = null;
    const status = el('p', { className: 'store-stripe-status' });
    status.setAttribute('role', 'status');
    const body = el('div', { className: 'store-stripe' });
    container.replaceChildren(el('div', { className: 'store-stripe' }, status, body));
    const say = (text, error = false) => { status.textContent = text; status.classList.toggle('is-error', error); };

    async function request(payload) {
        const token = localStorage.getItem('jwt');
        if (!token) throw new Error('Sign in as a store publisher to connect Stripe.');
        const response = await fetch(payload ? endpoint : `${endpoint}?${new URLSearchParams({ storeId })}`, {
            method: payload ? 'POST' : 'GET',
            headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
            body: payload ? JSON.stringify({ ...payload, storeId }) : undefined,
        }).catch(() => { throw new Error('Could not connect. Check your connection and try again.'); });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) throw new Error(result?.error || 'Stripe settings are temporarily unavailable. Try again shortly.');
        return result;
    }

    async function run(message, payload, done) {
        if (busy) return;
        busy = true;
        body.inert = true;
        say(message);
        try {
            data = await request(payload);
            render();
            say(done);
        } catch (error) { say(error.message, true); }
        busy = false;
        body.inert = false;
    }

    const button = (label, onclick, className = 'btn-secondary') => el('button', { type: 'button', textContent: label, onclick, className });
    const field = (label, name, placeholder, hint, secret = false) => el('label', {}, label,
        el('input', { name, placeholder, required: true, autocomplete: 'off', spellcheck: false, type: secret ? 'password' : 'text' }), hint && el('small', { textContent: hint }));

    function keysForm() {
        const form = el('form', {},
            el('p', {}, 'Copy both from ', link('https://dashboard.stripe.com/apikeys', 'API keys in Stripe'), '.'),
            field('Publishable key', 'publishableKey', 'pk_live_…'),
            field('Secret key', 'secretKey', 'sk_live_… or rk_live_…', 'Kept encrypted and never shown again. A restricted key works too, with write access to PaymentIntents and read access to Charges.', true),
            el('div', { className: 'store-stripe-actions' }, el('button', { type: 'submit', className: 'btn-primary', textContent: 'Connect' })));
        form.addEventListener('submit', event => {
            event.preventDefault();
            const { publishableKey, secretKey } = Object.fromEntries(new FormData(form));
            void run('Checking the keys with Stripe…', { action: 'connect', publishableKey, secretKey }, 'Stripe is connected.');
        });
        return form;
    }

    function webhookPart({ webhook }) {
        const form = el('form', {},
            el('ol', {},
                el('li', {}, 'In Stripe, open ', link('https://dashboard.stripe.com/webhooks', 'Webhooks'), ' and add an endpoint with this address: ', el('code', { textContent: data.webhookUrl })),
                el('li', {}, 'Choose these events: ', el('code', { textContent: data.webhookEvents.join(', ') })),
                el('li', {}, 'Copy its signing secret here.')),
            field('Signing secret', 'webhookSecret', 'whsec_…', null, true),
            el('div', { className: 'store-stripe-actions' }, el('button', { type: 'submit', className: 'btn-secondary', textContent: 'Save signing secret' })));
        form.addEventListener('submit', event => {
            event.preventDefault();
            void run('Saving…', { action: 'webhook', webhookSecret: new FormData(form).get('webhookSecret') }, 'Signing secret saved.');
        });
        if (webhook) return el('details', {}, el('summary', { textContent: 'Replace the webhook secret' }), form);
        return el('div', { className: 'store-stripe-notice store-stripe' },
            el('p', {}, el('strong', { textContent: 'One more step: ' }), 'let Stripe tell this site when a payment arrives, fails or is refunded. Until then that is only noticed when someone opens the event.'),
            el('div', { className: 'store-stripe-actions' }, button('Set it up for me', () => run('Adding the webhook in Stripe…', { action: 'add-webhook' }, 'The webhook is set up.'), 'btn-primary')),
            el('details', {}, el('summary', { textContent: 'Do it myself' }), form));
    }

    function render() {
        const { account, uses, sharesSite } = data;
        const parts = [];
        if (account) {
            parts.push(el('p', {}, el('strong', { textContent: 'This store’s own Stripe account is connected' }), ` (key ending in ${account.publishableKey.slice(-4)}). Ticket money goes straight to it.`));
            if (!account.readable) parts.push(el('p', { className: 'store-stripe-notice', textContent: 'The saved key can’t be read any more. Connect the account again.' }));
            if (account.test) parts.push(el('p', { className: 'store-stripe-notice', textContent: 'These are test keys. Guests can place test orders, but no money is taken. Connect live keys before selling.' }));
            parts.push(webhookPart(account), el('details', {}, el('summary', { textContent: 'Use other keys' }), keysForm()));
            const remove = button('Disconnect', () => {
                if (remove.textContent === 'Disconnect') { remove.textContent = sharesSite ? 'Yes, go back to the shared account' : 'Yes, stop taking cards for tickets'; return; }
                void run('Disconnecting…', { action: 'disconnect' }, 'Disconnected. The keys were deleted from this site.');
            });
            parts.push(el('div', { className: 'store-stripe-actions' }, remove));
        } else if (uses === 'site') {
            parts.push(el('p', { textContent: 'This store uses the shared Tyler’s Mystery Tours Stripe account, so guests can already pay for tickets by card. You can connect the store’s own account instead.' }),
                el('details', {}, el('summary', { textContent: 'Connect this store’s own account' }), keysForm()));
        } else {
            parts.push(el('p', { textContent: 'Connect the store’s own Stripe account to sell event tickets by card or bank. Until then, guests can pay for tickets only with the store’s direct payment options.' }), keysForm());
        }
        parts.push(el('p', {}, el('small', { textContent: 'This is for event tickets. The regular checkout still uses the shared account for every store.' })));
        body.replaceChildren(...parts);
    }

    say('Loading…');
    request().then(result => { data = result; render(); say(''); }, error => say(error.message, true));
}

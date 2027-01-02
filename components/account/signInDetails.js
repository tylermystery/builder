// The sign-in rows of the account window: the email, and a mobile number that codes can be texted to.
// Loaded when Sign-in & security opens. See /api/sign-in-details.
import { applySignInDetails } from '../../auth.js';
import { state } from '../../state.js';
import { showToast } from '../../ui.js';
import { showCodeEntry } from '../signInCode.js';

const $ = id => document.getElementById(id);
let asked = 0; // only the newest answer is shown

async function ask(body) {
    const response = await fetch('/api/sign-in-details', { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('jwt')}` }, ...(body && { body: JSON.stringify(body) }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || 'That didn’t work. Please try again.'), { ended: data.ended });
    return data;
}

const say = (text, kind = 'info') => { const line = $('signin-details-said'); line.textContent = text; line.dataset.kind = kind; };

function showRows({ email, phone }) {
    $('security-email').textContent = email ? `${email} gets your sign-in codes` : 'None yet. Receipts, invites and getting back in need one.';
    $('security-email-add').hidden = Boolean(email);
    $('security-phone').textContent = phone ? `${phone} can get your sign-in codes` : 'Get sign-in codes as a text';
    $('security-phone-add').textContent = phone ? 'Change' : 'Add';
    $('security-phone-add').hidden = false;
    $('security-phone-remove').hidden = !phone || !email; // without an email it is the only way in
}

/** Ask for the address or number, then for the code sent to it. */
function startAdding(by) {
    const panel = $('signin-details-form');
    const isPhone = by === 'phone';
    const person = state.session.user.id;
    const still = () => state.session.user.id === person && !panel.hidden;
    say('');
    panel.hidden = false;
    panel.innerHTML = `<label for="signin-details-to">${isPhone ? 'Mobile number' : 'Email'}</label>
        <input id="signin-details-to" class="account-input" ${isPhone ? 'type="tel" autocomplete="tel" placeholder="(206) 555-0123"' : 'type="email" autocomplete="email" placeholder="you@example.com"'}>
        ${isPhone ? '<small>US and Canada. We text a code now, and each time you ask for one to sign in. Message and data rates may apply.</small>' : ''}
        <div class="signin-details-code"></div>
        <div class="signin-details-actions"><button type="submit" class="account-small-btn is-primary">${isPhone ? 'Text' : 'Email'} me a code</button><button type="button" class="account-small-btn">Cancel</button></div>`;
    const input = panel.querySelector('input'), code = panel.querySelector('.signin-details-code'), [send, cancel] = panel.querySelectorAll('button');
    const close = () => { panel.hidden = true; panel.replaceChildren(); say(''); $(`security-${by}-add`).focus(); };
    cancel.onclick = close;
    input.focus();

    panel.onsubmit = async event => {
        event.preventDefault();
        if (send.disabled) return;
        const to = input.value.trim();
        if (!to) { say(isPhone ? 'Enter your mobile number.' : 'Enter your email.', 'error'); input.focus(); return; }
        send.disabled = true;
        say('Sending your code…');
        try {
            const waiting = await ask({ action: 'send', [by]: to, emojis: localStorage.getItem('wtf.signInNumbers') !== '1', storeId: state.ui.activeShopId || undefined });
            if (!still()) return;
            const entry = await showCodeEntry(code, waiting, async entered => {
                entry.busy(true);
                say('Checking your code…');
                try {
                    const details = await ask({ action: 'confirm', channelId: waiting.channelId, pollKey: waiting.pollKey, code: entered });
                    if (state.session.user.id !== person) return;
                    applySignInDetails(details);
                    close();
                    showRows(details);
                    showToast(isPhone ? 'You can sign in with this number now.' : 'Your email was added.', 4000, 'success');
                } catch (error) {
                    if (!still()) return;
                    entry.busy(false);
                    say(error.message, 'error');
                    if (error.ended) code.replaceChildren();
                    else entry.wrong();
                }
            });
            say(`We sent a code to ${waiting.phone || to}.`);
            send.textContent = 'Send a new code';
            entry.focus();
        } catch (error) {
            if (still()) say(error.message, 'error');
        } finally {
            send.disabled = false;
        }
    };
}

export async function showSignInDetails() {
    const mine = ++asked;
    const panel = $('signin-details-form');
    panel.hidden = true;
    panel.replaceChildren();
    say('');
    $('security-email-add').onclick = () => startAdding('email');
    $('security-phone-add').onclick = () => startAdding('phone');
    $('security-phone-remove').onclick = async event => {
        const button = event.currentTarget;
        if (!confirm('Stop signing in with this number?')) return;
        button.disabled = true;
        try { showRows(await ask({ action: 'remove-number' })); say('Your number was removed.'); $('security-phone-add').focus(); } catch (error) { say(error.message, 'error'); } finally { button.disabled = false; }
    };
    try {
        const details = await ask();
        if (mine === asked) showRows(details);
    } catch {
        if (mine === asked) say('Your sign-in details didn’t load. Close this and try again.', 'error');
    }
}

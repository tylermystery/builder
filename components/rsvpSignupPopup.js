// Someone answered an RSVP without being signed in. Their answer waits on this device, and is sent when
// they confirm their email: with the code, right here, or the link (utils/pendingRsvps.js sends it).
import { cancelEmailSignIn, confirmEmailCode, pendingEmailSignIn, startEmailSignIn } from '../auth.js';
import { showToast } from '../ui.js';
import { getTempRsvps, setTempRsvps } from '../utils.js';

let rsvpSignupPopup = null;

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    }[char]));
}

const ANSWERS = { yes: 'You’re going', maybe: 'You might go', no: 'You can’t go' };

export function closeRsvpSignupPopup() {
    if (!rsvpSignupPopup) return;
    rsvpSignupPopup.remove();
    rsvpSignupPopup = null;
}

export function showRsvpSignupPopup({ eventId, rsvpType, eventRecord }) {
    closeRsvpSignupPopup();

    const eventName = eventRecord?.fields?.Name || eventRecord?.fields?.Title || 'this event';
    // Celebrated once it is sent.
    const waiting = getTempRsvps();
    if (waiting[eventId]) setTempRsvps({ ...waiting, [eventId]: { ...waiting[eventId], celebrate: true, name: eventName } });

    const before = document.activeElement;
    const overlay = document.createElement('div');
    overlay.className = 'rsvp-signup-overlay active';
    overlay.innerHTML = `
        <div class="rsvp-signup-modal" role="dialog" aria-modal="true" aria-labelledby="rsvp-signup-title">
            <button type="button" class="rsvp-signup-close" aria-label="Close">&times;</button>
            <div class="rsvp-signup-kicker">One more step</div>
            <h3 id="rsvp-signup-title">Confirm your email to send your RSVP</h3>
            <p class="rsvp-signup-copy"></p>
            <form class="rsvp-signup-form" data-step="email" novalidate>
                <label class="rsvp-signup-field">
                    <span>Email</span>
                    <input type="email" name="email" autocomplete="email" placeholder="you@example.com">
                </label>
                <div class="rsvp-signup-actions">
                    <button type="button" class="rsvp-signup-secondary" data-later>Not now</button>
                    <button type="submit" class="rsvp-signup-primary">Continue</button>
                </div>
            </form>
            <form class="rsvp-signup-form" data-step="code" novalidate hidden>
                <label class="rsvp-signup-field">
                    <span>6-digit code</span>
                    <input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="20" placeholder="123456">
                </label>
                <div class="rsvp-signup-actions">
                    <button type="button" class="rsvp-signup-secondary" data-change>Use a different email</button>
                    <button type="submit" class="rsvp-signup-primary">Send my RSVP</button>
                </div>
            </form>
            <div class="rsvp-signup-message" role="status"></div>
        </div>
    `;

    document.body.appendChild(overlay);
    rsvpSignupPopup = overlay;

    const $ = selector => overlay.querySelector(selector);
    const [emailForm, codeForm] = [$('[data-step="email"]'), $('[data-step="code"]')];
    const [emailInput, codeInput] = [emailForm.elements.email, codeForm.elements.code];
    const message = $('.rsvp-signup-message');
    const say = (text, kind = 'info') => {
        message.textContent = text;
        message.className = `rsvp-signup-message ${kind}`;
    };

    /** @param {{email: string}|null} sent the sign-in email that is waiting, for the code */
    function step(sent) {
        emailForm.hidden = !!sent;
        codeForm.hidden = !sent;
        $('.rsvp-signup-copy').innerHTML = sent
            ? `We emailed a code to <strong>${escapeHtml(sent.email)}</strong>. Enter it here, or open the link in that email.`
            : `${ANSWERS[rsvpType] || 'Your answer'}: <strong>${escapeHtml(eventName)}</strong>. We’ll email you a code, so the host knows it’s you.`;
        codeInput.value = '';
        setTimeout(() => (sent ? codeInput : emailInput).focus(), 0);
    }

    function close() {
        if (rsvpSignupPopup !== overlay) return;
        closeRsvpSignupPopup();
        if (getTempRsvps()[eventId]) showToast('Your RSVP isn’t sent yet. Sign in any time to send it.', 5000, 'info');
        if (before?.isConnected) before.focus({ preventScroll: true });
    }
    $('.rsvp-signup-close').addEventListener('click', close);
    $('[data-later]').addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
        e.stopPropagation();
        if (e.target === overlay) close();
    });
    overlay.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') close();
    });

    emailInput.value = localStorage.getItem('lastSignInEmail') || '';

    emailForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = emailInput.value.trim();
        if (!email || !emailInput.checkValidity()) {
            say(email ? 'Check the email address.' : 'Enter an email to continue.', 'error');
            emailInput.focus();
            return;
        }
        const submit = emailForm.querySelector('[type="submit"]');
        submit.disabled = true;
        try {
            await startEmailSignIn(email, {
                onStatus: (text, kind) => {
                    if (rsvpSignupPopup !== overlay) return;
                    if (kind === 'error') step(null); // it expired while they were waiting
                    if (kind === 'success' && !codeForm.hidden) return; // the step says it
                    say(text, kind);
                },
                onSent: () => { if (rsvpSignupPopup === overlay) { step({ email }); say(''); } }
            });
        } catch (error) {
            say(error.message || 'Unable to send the email. Please try again.', 'error');
        } finally {
            submit.disabled = false;
        }
    });

    async function confirm() {
        const submit = codeForm.querySelector('[type="submit"]');
        if (submit.disabled) return;
        submit.disabled = true;
        say('Sending your RSVP…');
        const { error, ended } = await confirmEmailCode(codeInput.value); // signing in sends it, and closes this
        submit.disabled = false;
        if (rsvpSignupPopup !== overlay || !error) return;
        if (ended) step(null);
        else { codeInput.select(); codeInput.focus(); }
        say(error, 'error');
    }
    codeForm.addEventListener('submit', (e) => { e.preventDefault(); void confirm(); });
    codeInput.addEventListener('input', () => {
        const digits = codeInput.value.replace(/\D/g, '').slice(0, 6);
        if (codeInput.value !== digits) codeInput.value = digits;
        if (digits.length === 6) void confirm();
    });
    $('[data-change]').addEventListener('click', () => { cancelEmailSignIn(); step(null); say(''); });

    step(pendingEmailSignIn());
}

document.addEventListener('userLoggedIn', closeRsvpSignupPopup);

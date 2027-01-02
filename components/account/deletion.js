// Two pages of the account window: asking for your account to be deleted, and, for platform publishers,
// deciding about the people who asked. Loaded when the account window opens. See /api/account-deletion.
import { state } from '../../state.js';
import { planText } from '../../utils/planWording.js';
import { isWtfPublisher, loadWtfDirectory } from '../../utils/wtfPlatform.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const dayText = at => new Date(at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
const count = (number, one, several) => `${number} ${number === 1 ? one : several}`;

async function ask(body, query = '') {
    const response = await fetch(`/api/account-deletion${query}`, {
        ...(body && { method: 'POST', body: JSON.stringify(body) }), signal: AbortSignal.timeout(25000),
        headers: { ...(body && { 'Content-Type': 'application/json' }), Authorization: `Bearer ${localStorage.getItem('jwt')}` }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'That didn’t work. Please try again shortly.');
    return data;
}

/** Runs one request from `place`; its buttons wait for it. What goes wrong is said there. */
async function run(place, work) {
    const buttons = [...place.querySelectorAll('button')];
    const said = place.querySelector('[role="status"]');
    buttons.forEach(button => { button.disabled = true; });
    if (said) said.textContent = 'One moment…';
    try {
        await work();
        if (!place.contains(document.activeElement)) { // the button that was pressed is gone
            const now = place.querySelector('[role="status"]');
            now?.setAttribute('tabindex', '-1');
            now?.focus();
        }
    } catch (error) {
        if (said) said.textContent = error.message;
        buttons.forEach(button => { button.disabled = false; });
    }
}

// --- Your own ---

function drawMine(place, request) {
    if (request?.status === 'waiting') {
        place.innerHTML = `<div class="account-delete"><p tabindex="-1"><strong>You asked for this on ${dayText(request.at)}.</strong> We’ll email you once it’s done. Until then your account works as always.</p>
            <button type="button" class="account-small-btn" data-do="cancel">Keep my account</button><p role="status"></p></div>`;
        return;
    }
    place.innerHTML = `<div class="account-delete">${request?.status === 'declined' ? `<p><strong>Your last request wasn’t approved.</strong> ${esc(request.note)}</p>` : ''}
        <p>We look at each request before anything is deleted. This can’t be undone.</p>
        <ul><li><strong>Deleted:</strong> your name, email, phone number, photo and passkeys.</li>
        <li><strong>Stays:</strong> ${planText('{plans}')}, messages and orders. Your name may still show on messages you sent. Delete any ${planText('{plans}')} you don’t want to leave first.</li></ul>
        <label for="account-delete-why">Why are you leaving? (optional)</label><textarea id="account-delete-why" class="account-input" maxlength="500"></textarea>
        <button type="button" class="account-danger-btn" data-do="ask">Ask to delete my account</button><p role="status"></p></div>`;
}

export async function showDeletePage() {
    const place = document.getElementById('account-delete');
    const { id } = state.session.user;
    const still = () => state.session.user.id === id; // not if they switched accounts meanwhile
    place.innerHTML = '<p>Loading…</p>';
    place.onclick = event => {
        const kind = event.target.closest('button')?.dataset.do;
        if (kind) void run(place, async () => {
            const { request } = await ask({ action: kind, ...(kind === 'ask' && { reason: document.getElementById('account-delete-why').value }) });
            if (!still()) return;
            drawMine(place, request);
            if (kind === 'ask') place.querySelector('p').focus();
            else place.querySelector('[role="status"]').textContent = 'Your request is cancelled. Nothing was deleted.';
        });
    };
    try { const { request } = await ask(); if (still()) drawMine(place, request); } catch (error) { if (still()) place.innerHTML = `<p>${esc(error.message)}</p>`; }
}

// --- For platform publishers ---

function showCount(waiting) {
    const badge = document.getElementById('account-requests-count');
    badge.hidden = !waiting.length;
    badge.textContent = waiting.length;
}

export async function showRequestsRow() {
    const row = document.getElementById('account-requests-row');
    row.hidden = true;
    await loadWtfDirectory();
    if (!isWtfPublisher()) return;
    row.hidden = false;
    showCount((await ask(null, '?view=waiting')).waiting);
}

function drawWaiting(place, { waiting, practice }) {
    showCount(waiting);
    place.innerHTML = `${practice ? '<p>This is a preview with practice requests. Accounts can only be deleted on the live site.</p>' : ''}<p role="status">${waiting.length ? '' : 'Nobody is waiting.'}</p>${waiting.map(person => `<div class="account-request" data-id="${esc(person.id)}">
        <p><strong>${esc(person.name)}</strong><br>${esc(person.email)}</p>
        <small>Asked on ${dayText(person.at)} · ${count(person.plans, 'plan', 'plans')}${person.shop ? ' · owns a shop, which someone else has to take over first' : ''}</small>
        ${person.reason ? `<p>“${esc(person.reason)}”</p>` : ''}
        <div><button type="button" class="account-danger-btn" data-do="approve"${person.shop || practice ? ' disabled' : ''}>Delete account</button><button type="button" class="account-small-btn" data-do="decline">Decline</button></div></div>`).join('')}`;
}

export async function showRequestsPage() {
    const place = document.getElementById('account-requests');
    place.innerHTML = '<p>Loading…</p>';
    place.onclick = event => {
        const button = event.target.closest('button[data-do]');
        if (!button) return;
        const row = button.closest('[data-id]'), name = row.querySelector('strong').textContent, approve = button.dataset.do === 'approve';
        let note = '';
        if (approve) { if (!confirm(`Delete ${name}’s account? Their name, email, phone number, photo and passkeys are removed for good.`)) return; } else {
            note = prompt(`Why can’t ${name}’s account be deleted yet? They get this by email.`);
            if (note === null) return;
        }
        void run(place, async () => {
            drawWaiting(place, await ask({ action: button.dataset.do, id: row.dataset.id, note }));
            place.querySelector('[role="status"]').textContent = approve ? 'The account is deleted.' : 'Declined. They’re told by email.';
        });
    };
    try { drawWaiting(place, await ask(null, '?view=waiting')); } catch (error) { place.innerHTML = `<p>${esc(error.message)}</p>`; }
}

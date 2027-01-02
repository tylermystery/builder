// Asks once how someone wants to hear back, right after they write in a plan. It doesn't block
// anything: until they answer, they keep the setting they have. /api/email-updates decides who is asked.
import { state } from '../state.js';
import { planText } from '../utils/planWording.js';

const CHOICES = [['Digest', 'Mentions right away, the rest daily', 'Also urgent and private messages'], ['Weekly', 'Mentions right away, the rest weekly', 'Also urgent and private messages'], ['Real-Time', 'Every message, right away', 'Answer right from your inbox'], ['None', 'In the app only', 'See what’s new under Updates']];
const askedFor = new Set();
let card = null;

function addStyles() {
    if (document.getElementById('email-updates-styles')) return;
    const style = document.createElement('style');
    style.id = 'email-updates-styles';
    style.textContent = `
        .email-updates-card { position: fixed; z-index: 100000; top: calc(env(safe-area-inset-top, 0px) + 12px); left: 50%; transform: translateX(-50%); box-sizing: border-box; width: min(430px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); overflow: auto; padding: 16px; border: 1px solid var(--dk-l-dddddd, #dddddd); border-radius: 14px; background: var(--dk-b-ffffff, #ffffff); color: var(--dk-t-333333, #333333); box-shadow: 0 10px 34px rgba(0, 0, 0, .22); }
        .email-updates-card h2 { margin: 0 36px 10px 0; font-size: 1rem; line-height: 1.35; color: inherit; }
        .email-updates-card .choices { display: grid; gap: 8px; }
        .email-updates-card .choices button { display: block; width: 100%; min-height: 44px; margin: 0; padding: 9px 12px; border: 1px solid var(--dk-l-dddddd, #dddddd); border-radius: 10px; background: var(--dk-b-ffffff, #ffffff); color: inherit; font: inherit; text-align: left; cursor: pointer; }
        .email-updates-card .choices button:hover { border-color: #667eea; }
        .email-updates-card .choices strong { display: block; font-size: .92rem; }
        .email-updates-card .choices span, .email-updates-card .note { font-size: .8rem; color: var(--dk-t-666666, #666666); }
        .email-updates-card .note { margin: 10px 0 0; }
        .email-updates-card .close { position: absolute; top: 6px; right: 6px; width: 40px; height: 40px; margin: 0; padding: 0; border: 0; background: none; color: inherit; font-size: 1.3rem; line-height: 1; cursor: pointer; }
        .email-updates-card button:focus-visible { outline: 2px solid #667eea; outline-offset: 2px; }`;
    document.head.append(style);
}

const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };

async function request(body) {
    const response = await fetch('/api/email-updates', { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('jwt')}` }, ...(body && { body: JSON.stringify(body) }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'That couldn’t be saved. Please try again.');
    return data;
}

function show(frequency) {
    addStyles();
    const note = el('p', { className: 'note' });
    note.setAttribute('role', 'status');
    const label = CHOICES.find(([value]) => value === frequency)?.[1] || '';
    note.textContent = `Now: ${label}. Change it under Notifications in your account, also for one plan or chat.`;
    const close = () => { card?.remove(); card = null; };
    const choices = el('div', { className: 'choices' }, ...CHOICES.map(([value, name, about]) => {
        const button = el('button', { type: 'button' }, el('strong', { textContent: name }), el('span', { textContent: about }));
        button.addEventListener('click', async () => {
            const buttons = card.querySelectorAll('button');
            buttons.forEach(each => { each.disabled = true; });
            note.textContent = 'Saving…';
            try {
                await request({ choice: value });
                choices.remove();
                note.textContent = `Saved: ${name}. Change it under Notifications in your account, also for one plan or chat.`;
                setTimeout(close, 3000);
            } catch (error) { note.textContent = error.message; }
            buttons.forEach(each => { each.disabled = false; });
        });
        return button;
    }));
    const dismiss = el('button', { type: 'button', className: 'close', textContent: '×' });
    dismiss.setAttribute('aria-label', 'Keep the current setting');
    dismiss.addEventListener('click', () => { if (choices.isConnected) request({ later: true }).catch(() => {}); close(); });
    card = el('section', { className: 'email-updates-card' }, dismiss, el('h2', { id: 'email-updates-title', textContent: planText('How should we email you about chats in your {plans}?') }), choices, note);
    card.setAttribute('aria-labelledby', 'email-updates-title');
    document.body.append(card);
}

/** Call after they wrote something in a plan. */
export async function askAboutEmailUpdates() {
    const user = state.session?.user;
    if (!user?.isAuthenticated || !user.id || card || askedFor.has(user.id) || !localStorage.getItem('jwt')) return;
    askedFor.add(user.id);
    try {
        const { ask, frequency } = await request();
        if (ask && state.session.user?.id === user.id && !card) show(frequency);
    } catch { /* asked another time */ }
}

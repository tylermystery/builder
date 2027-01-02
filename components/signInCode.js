// Entering a sign-in code: three emojis out of twenty, or six digits. Used by the sign-in window,
// the RSVP pop-up and the account's sign-in page. Loaded when a code is waited for.
//
// Each tap flashes what the emoji scores as a reaction (REACTION_SCORES), and the line above shows how
// the picks feel together. That is the same for right and wrong ones: only the server knows the code.
import { REACTION_SCORES, scoreToAdjective } from '../config.js';

const LENGTH = 3;
let styles = null;
const loadStyles = () => (styles ??= new Promise(resolve => {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/css/sign-in-code.css', onload: resolve, onerror: () => { styles = null; resolve(); } });
    document.head.append(link);
}));

const scoreOf = emoji => REACTION_SCORES[emoji] ?? 0;
const signed = score => `${score < 0 ? '−' : '+'}${Math.abs(score).toFixed(1)}`;
/** "+4.9 · Ecstatic" */
export const moodOf = emojis => { const score = emojis.reduce((sum, emoji) => sum + scoreOf(emoji), 0) / (emojis.length || 1); return `${signed(score)} · ${scoreToAdjective(score)}`; };

const make = (tag, className, text) => Object.assign(document.createElement(tag), { className, ...(text !== undefined && { textContent: text }) });

/**
 * @param {HTMLElement} host emptied and filled
 * @param {{ emoji: string, name: string }[]} emojis in the order to show them
 * @param {(code: string) => void} onCode called each time three are picked
 * @returns {{ wrong: () => void, busy: (on: boolean) => void, focus: () => void }}
 */
function emojiPicker(host, emojis, onCode) {
    const root = make('div', 'sign-emoji');
    const slots = make('div', 'sign-emoji-slots');
    slots.setAttribute('aria-hidden', 'true'); // the line below says it
    const mood = make('p', 'sign-emoji-mood');
    mood.setAttribute('role', 'status');
    const grid = make('div', 'sign-emoji-grid');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', 'Pick your three emojis, in order');
    const undo = make('button', 'sign-emoji-undo', 'Undo');
    undo.type = 'button';
    undo.setAttribute('aria-label', 'Undo the last emoji');
    let picked = [];
    let waiting = false;

    const buttons = emojis.map(({ emoji, name }) => {
        const button = make('button', 'sign-emoji-tile');
        button.type = 'button';
        const face = make('span', 'sign-emoji-face', emoji);
        face.setAttribute('aria-hidden', 'true'); // devices read emojis differently; the name is the same everywhere
        button.append(face, make('span', 'sign-emoji-name', name));
        button.addEventListener('click', () => tap(emoji, button));
        return button;
    });
    grid.append(...buttons);
    root.append(slots, mood, grid, undo);

    function draw(landed = false) {
        slots.replaceChildren(...Array.from({ length: LENGTH }, (_, at) => make('span', `sign-emoji-slot${picked[at] ? ' is-full' : ''}${landed && at === picked.length - 1 ? ' is-new' : ''}`, picked[at] || String(at + 1))));
        buttons.forEach((button, at) => {
            const order = picked.indexOf(emojis[at].emoji);
            button.setAttribute('aria-pressed', String(order >= 0));
            button.dataset.order = order >= 0 ? order + 1 : '';
        });
        undo.disabled = waiting || !picked.length;
        mood.replaceChildren();
        if (!picked.length) { mood.textContent = 'Tap the three we sent, in order.'; return; }
        const names = picked.map(emoji => emojis.find(each => each.emoji === emoji).name).join(', ');
        mood.append(make('span', 'visually-hidden', `${names}. `), make('span', 'sign-emoji-label', picked.length > 1 ? 'Together: ' : 'Mood so far: '), make('strong', '', moodOf(picked)));
    }

    function flash(emoji, button) {
        root.querySelector('.sign-emoji-flash')?.remove();
        const chip = make('span', `sign-emoji-flash ${scoreOf(emoji) < -1 ? 'is-low' : scoreOf(emoji) < 1 ? 'is-even' : ''}`, moodOf([emoji]));
        chip.setAttribute('aria-hidden', 'true');
        button.append(chip);
        setTimeout(() => chip.remove(), 1400);
    }

    function tap(emoji, button) {
        if (waiting) return;
        if (picked.includes(emoji)) { picked = picked.filter(each => each !== emoji); draw(); return; }
        if (picked.length === LENGTH) return;
        picked.push(emoji);
        flash(emoji, button);
        draw(true);
        if (picked.length === LENGTH) onCode(picked.join(''));
    }
    undo.addEventListener('click', () => { picked.pop(); draw(); });
    draw();
    host.replaceChildren(root);

    const focus = () => buttons[0].focus({ preventScroll: true });
    return {
        focus,
        busy(on) { waiting = on; root.classList.toggle('is-busy', on); draw(); },
        wrong() {
            picked = [];
            draw();
            slots.classList.remove('is-wrong');
            void slots.offsetWidth; // so it shakes again
            slots.classList.add('is-wrong');
            focus();
        }
    };
}

function digitsField(host, onCode) {
    const label = make('label', 'sign-digits');
    const input = Object.assign(make('input', 'account-input'), { type: 'text', inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 20, placeholder: '123456' });
    label.append(make('span', '', '6-digit code'), input);
    input.addEventListener('input', () => {
        const digits = input.value.replace(/\D/g, '').slice(0, 6);
        if (input.value !== digits) input.value = digits;
        if (digits.length === 6 && !input.readOnly) onCode(digits);
    });
    host.replaceChildren(label);
    return { focus: () => input.focus(), busy: on => { input.readOnly = on; }, wrong: () => { input.select(); input.focus(); } };
}

/** Shows the right way to enter this code: `waiting` is the answer of /api/auth-start. */
export async function showCodeEntry(host, waiting, onCode) {
    if (waiting.kind !== 'emoji') return digitsField(host, onCode);
    await loadStyles();
    return emojiPicker(host, waiting.emojis, onCode);
}

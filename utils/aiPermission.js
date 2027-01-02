// AI help waits for a yes. Nothing someone typed goes to an AI service until they turn
// AI help on, and they can turn it off again under Privacy (in the account window, or on the policy page).
//
//   aiFetch(url, init)                  asks the first time, then sends. For buttons.
//   aiFetch(url, init, { ask: false })  sends only after an earlier yes. For anything automatic.
// Without a yes it throws AiOffError and sends nothing. The server checks too (utils/privacy-choices.mjs).
//
// The choice is kept in this browser and, for people with an account, with the account.
// Used by pages of their own too (crm.html), so it brings its own look.
import { authHeader } from './signedIn.js';

const KEY = 'aiHelp';
const SAVED = '/api/privacy-choices';
export const AI_OFF = 'AI help is off. You can turn it on under Privacy.';

export class AiOffError extends Error {
    constructor() { super(AI_OFF); this.name = 'AiOffError'; }
}

function who() {
    try { return JSON.parse(atob(localStorage.getItem('jwt').split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).userId || 'guest'; } catch { return 'guest'; }
}
const choices = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
function keep(choice) {
    const all = choices();
    if (choice) all[who()] = choice; else delete all[who()];
    try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* private window: asked again next time */ }
    window.dispatchEvent(new CustomEvent('ai-help-changed', { detail: { choice } }));
}

/** 'yes', 'no', or null when they haven't said. */
export const aiChoice = () => choices()[who()] || null;

let loaded = null; // { person, done }
/** The choice saved with the account, from any device. `fresh` looks even when this browser has one. */
export function loadAiChoice({ fresh = false } = {}) {
    const person = who();
    if (person === 'guest' || (aiChoice() && !fresh)) return Promise.resolve(aiChoice());
    if (!fresh && loaded?.person === person) return loaded.done;
    const done = fetch(SAVED, { headers: authHeader() }).then(async response => {
        if (!response.ok) return aiChoice();
        const { ai } = await response.json();
        if (ai && who() === person && ai !== aiChoice()) keep(ai);
        return aiChoice();
    }).catch(() => aiChoice());
    loaded = { person, done };
    return done;
}

/** For what happens by itself: true only after a yes. */
export function aiAllowed() {
    if (!aiChoice()) loadAiChoice();
    return aiChoice() === 'yes';
}

/** Saves the choice. Rejects when an account's choice could not be saved, and then nothing changes. */
export async function setAiChoice(choice) {
    if (who() !== 'guest') {
        const response = await fetch(SAVED, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...authHeader() }, body: JSON.stringify({ ai: choice }) });
        if (!response.ok) throw new Error('Your choice could not be saved. Try again.');
    }
    keep(choice);
}

const STYLE = `
.ai-ask{box-sizing:border-box;width:min(430px,calc(100vw - 32px));margin:auto;padding:22px;border:1px solid #d9dde3;border-radius:16px;background:#fff;color:#1f2933;font:400 15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 20px 60px rgba(0,0,0,.28)}
.ai-ask::backdrop{background:rgba(15,20,28,.5)}
.ai-ask h2{margin:0 0 8px;font:700 19px/1.3 inherit;font-family:inherit;color:inherit}
.ai-ask h2:focus{outline:0}
.ai-ask p{margin:0 0 12px;color:inherit}
.ai-ask-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
.ai-ask button{min-height:44px;padding:0 16px;border:1px solid #c5ccd5;border-radius:10px;background:transparent;color:inherit;font:600 15px/1.2 inherit;font-family:inherit;cursor:pointer}
.ai-ask button.ai-ask-yes{background:#1f2933;border-color:#1f2933;color:#fff}
.ai-ask button:focus-visible{outline:3px solid #4c8bf5;outline-offset:2px}
.ai-ask-error{color:#b42318}
.ai-ask-error:empty{display:none}
div.ai-ask{width:auto;max-width:560px;margin:16px auto;padding:16px 18px;box-shadow:none;font-size:14px}
div.ai-ask h2{font-size:16px}
div.ai-ask.is-small{padding:8px 14px;border-style:dashed}
div.ai-ask.is-small p{margin:0}
.ai-ask.is-small button{min-height:32px;padding:0 4px;border:0;text-decoration:underline}
[data-theme="dark"] .ai-ask{background:#1b2027;color:#e8ecf1;border-color:#3b444f}
[data-theme="dark"] .ai-ask button{border-color:#56616e}
[data-theme="dark"] .ai-ask button.ai-ask-yes{background:#e8ecf1;border-color:#e8ecf1;color:#1b2027}
[data-theme="dark"] .ai-ask-error{color:#ff9b8f}`;
function addStyle() {
    if (document.getElementById('ai-ask-style')) return;
    const style = document.createElement('style');
    style.id = 'ai-ask-style';
    style.textContent = STYLE;
    document.head.append(style);
}

const BUTTONS = '<p class="ai-ask-error" role="alert"></p><div class="ai-ask-actions"><button type="button" class="ai-ask-yes">Turn on AI help</button><button type="button" class="ai-ask-no">No thanks</button></div>';
/** Saves what was pressed, then calls `done(choice)`. */
function wire(box, done) {
    const buttons = box.querySelectorAll('button');
    const press = async choice => {
        buttons.forEach(button => { button.disabled = true; });
        try { await setAiChoice(choice); } catch (error) {
            buttons.forEach(button => { button.disabled = false; });
            box.querySelector('.ai-ask-error').textContent = error.message;
            return;
        }
        done(choice);
    };
    box.querySelector('.ai-ask-yes').addEventListener('click', () => press('yes'));
    box.querySelector('.ai-ask-no')?.addEventListener('click', () => press('no'));
}

let asking = null;
/** Asks, unless they already said yes. Resolves to true or false. */
export async function askForAi() {
    if (await loadAiChoice() === 'yes') return true;
    asking ||= new Promise(resolve => {
        addStyle();
        const box = document.createElement('dialog');
        box.className = 'ai-ask';
        box.setAttribute('aria-labelledby', 'ai-ask-title');
        box.innerHTML = `<h2 id="ai-ask-title" tabindex="-1" autofocus>Turn on AI help?</h2>
            <p>This sends what you wrote here, like a name, description or goal, to an AI service (Google, OpenAI or Anthropic) to get you an answer. It is not used to train their AI.</p>
            <p>Until you say yes, nothing you write goes to AI. Everything else works without it, and you can change this under Privacy.</p>${BUTTONS}`;
        const back = document.activeElement;
        let answer = false;
        box.addEventListener('close', () => { box.remove(); asking = null; if (back?.isConnected) back.focus?.(); resolve(answer); });
        // Keys meant for this question must not reach the page's own shortcuts.
        box.addEventListener('keydown', event => event.stopPropagation());
        box.addEventListener('click', event => event.stopPropagation());
        wire(box, choice => { answer = choice === 'yes'; box.close(); });
        document.body.append(box);
        box.showModal();
    });
    return asking;
}

/** In search results, where AI results would be. `turnedOn` runs after a yes. */
export function aiSearchInvite(turnedOn) {
    addStyle();
    const box = document.createElement('div');
    box.className = 'ai-ask';
    const small = () => {
        box.classList.add('is-small');
        box.innerHTML = '<p>AI ideas are off, so your search stays here. <button type="button" class="ai-ask-yes-link">Turn them on</button></p>';
        box.querySelector('button').addEventListener('click', async () => { if (await askForAi()) turnedOn(); });
    };
    if (aiChoice() === 'no') { small(); return box; }
    box.innerHTML = `<h2>Want ideas from AI too?</h2><p>Your searches, and what you write when you use an AI button, would go to an AI service (Google, OpenAI or Anthropic). It is not used to train their AI. You can change this under Privacy.</p>${BUTTONS}`;
    wire(box, choice => { if (choice === 'yes') turnedOn(); else small(); });
    return box;
}

export async function aiFetch(url, init = {}, { ask = true } = {}) {
    if (!(ask ? await askForAi() : aiAllowed())) throw new AiOffError();
    const response = await fetch(url, { ...init, headers: { ...init.headers, ...authHeader(), 'X-AI-Permission': 'yes' } });
    if (response.status === 428 && (await response.clone().json().catch(() => ({}))).aiOff) {
        keep('no'); // turned off on another device
        throw new AiOffError();
    }
    return response;
}

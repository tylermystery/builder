// The 21+ check in the browser: what is left out until someone gives their date of birth, and the
// dialog that asks. Only that they passed is kept, in this browser, never the date. See ageGate.mjs.
import { state } from '../state.js';
import { hideAlcohol, isAlcoholItem, isOldEnough, namesAlcohol, readBirthDate } from './ageGate.mjs';

const KEY = 'age-21-passed', REFUSED = 'age-21-refused';
let passed = false, refused = false; // for browsers that block storage

const stored = (storage, key) => { try { return storage().getItem(key) === '1'; } catch { return false; } };
const store = (storage, key) => { try { storage().setItem(key, '1'); } catch { /* kept for this page only */ } };

export const ageOk = () => passed || stored(() => localStorage, KEY);
/** They gave a younger date, so they aren't asked again until the browser is closed. */
export const ageRefused = () => refused || stored(() => sessionStorage, REFUSED);

/** Checks a date of birth. Returns what is wrong with it, or '' when they are old enough. */
export function checkAge(input) {
    if (ageRefused()) return 'You need to be 21 or older.';
    const date = readBirthDate(input);
    if (!date) return 'Enter your full date of birth, like 04 / 23 / 1990.';
    if (!isOldEnough(date)) { refused = true; store(() => sessionStorage, REFUSED); return 'You need to be 21 or older.'; }
    passed = true;
    store(() => localStorage, KEY);
    return '';
}

/** Whether a store leaves this out for now. */
export const ageHidden = record => !ageOk() && isAlcoholItem(record);
/** Someone else's listing text, without what they can't see yet. */
export const ageText = text => ageOk() ? text : hideAlcohol(text);
/** A category's own options, which are the names of listings. */
export const ageOptions = (record, options) => ageOk() || record?.fields?.['Item Type'] !== 'Grouping' ? options
    : String(options || '').split('\n').filter(line => !namesAlcohol(line)).join('\n');
/** What is already in the plan they are on can be opened as before. */
export const needsAgeCheck = record => ageHidden(record) && !state.cart?.lockedItems?.has(record.id) && !state.cart?.items?.has(record.id);

const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };

function addStyles() {
    if (document.getElementById('age-check-styles')) return;
    document.head.append(el('style', { id: 'age-check-styles', textContent: `
        .age-check { box-sizing: border-box; width: min(400px, calc(100vw - 24px)); padding: 24px; border: 1px solid var(--dk-l-dddddd, #dddddd); border-radius: 16px; background: var(--dk-b-ffffff, #ffffff); color: var(--dk-t-333333, #333333); }
        .age-check [hidden] { display: none !important; }
        .age-check::backdrop { background: rgba(0, 0, 0, .6); }
        .age-check h2 { margin: 0 0 8px; font-size: 1.2rem; color: inherit; }
        .age-check p { margin: 0 0 14px; font-size: .92rem; line-height: 1.5; color: inherit; }
        .age-check .age-fields { display: grid; grid-template-columns: 1fr 1fr 1.4fr; gap: 10px; margin: 0; padding: 0; border: 0; }
        .age-check label { display: block; font-size: .82rem; font-weight: 600; color: inherit; }
        .age-check input { box-sizing: border-box; width: 100%; min-height: 46px; margin: 4px 0 0; padding: 8px 10px; border: 1px solid #767676; border-radius: 10px; background: var(--dk-b-ffffff, #ffffff); color: inherit; font: inherit; font-size: 1rem; }
        .age-check .age-message { min-height: 1.5em; margin: 10px 0; color: var(--dk-t-b91c1c, #b91c1c); }
        .age-check .age-actions { display: flex; flex-direction: row-reverse; gap: 10px; }
        .age-check button { flex: 1; min-height: 46px; margin: 0; padding: 8px 12px; border: 1px solid var(--dk-l-dddddd, #dddddd); border-radius: 10px; background: none; color: inherit; font: inherit; font-weight: 600; cursor: pointer; }
        .age-check button[type=submit] { border-color: #4f5fd0; background: #4f5fd0; color: #ffffff; }
        .age-check :is(input, button):focus-visible, .age-notice button:focus-visible { outline: 3px solid #a5b0f5; outline-offset: 2px; }
        .age-notice { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4px 12px; margin: 12px auto; padding: 4px 16px; border-radius: 12px; background: var(--dk-b-ffffff, #ffffff); font-size: .92rem; color: var(--dk-t-333333, #333333); text-align: center; }
        .age-notice[hidden] { display: none; }
        .age-notice button { min-height: 44px; margin: 0; padding: 6px 4px; border: 0; background: none; color: inherit; font: inherit; font-weight: 600; text-decoration: underline; cursor: pointer; }` }));
}

/** Month, day and year, in that order. */
export function birthDateFields() {
    const field = (label, name, length, placeholder) => el('label', { textContent: label }, el('input', { name, type: 'text', inputMode: 'numeric', maxLength: length, placeholder, autocomplete: `bday-${name}`, required: true }));
    const fields = el('fieldset', { className: 'age-fields' }, field('Month', 'month', 2, 'MM'), field('Day', 'day', 2, 'DD'), field('Year', 'year', 4, 'YYYY'));
    fields.setAttribute('aria-label', 'Date of birth');
    return { fields, read: () => Object.fromEntries([...fields.querySelectorAll('input')].map(input => [input.name, input.value.trim()])) };
}

let open = null;
/** Asks for a date of birth. Resolves to whether they may see 21+ listings. */
export function askAge() {
    if (ageOk()) return Promise.resolve(true);
    open ||= new Promise(resolve => {
        addStyles();
        const { fields, read } = birthDateFields();
        const message = el('p', { className: 'age-message' });
        message.setAttribute('role', 'alert');
        const submit = el('button', { type: 'submit', textContent: 'Continue' });
        const close = el('button', { type: 'button', textContent: 'Go back' });
        const form = el('form', { noValidate: true }, el('h2', { id: 'age-check-title', textContent: 'How old are you?' }),
            el('p', { textContent: 'Some listings are for guests 21 and over. Enter your date of birth to see them. We don’t keep the date.' }), fields, message, el('div', { className: 'age-actions' }, submit, close));
        const dialog = el('dialog', { className: 'age-check' }, form);
        dialog.setAttribute('aria-labelledby', 'age-check-title');
        const refuse = text => { fields.hidden = submit.hidden = true; message.textContent = text; };
        if (ageRefused()) refuse('You need to be 21 or older.');
        form.addEventListener('submit', event => {
            event.preventDefault();
            const wrong = checkAge(read());
            if (!wrong) return dialog.close();
            if (ageRefused()) refuse(wrong); else message.textContent = wrong;
        });
        close.addEventListener('click', () => dialog.close());
        dialog.addEventListener('close', () => {
            dialog.remove();
            open = null;
            if (ageOk()) window.dispatchEvent(new CustomEvent('age:passed'));
            resolve(ageOk());
        });
        document.body.append(dialog);
        dialog.showModal();
    });
    return open;
}

/** The line above the catalog that says some listings are left out. */
export function renderAgeNotice(catalog, count) {
    let notice = document.getElementById('age-notice');
    if (!catalog || !count) { if (notice) notice.hidden = true; return; }
    if (!notice) {
        addStyles();
        const button = el('button', { type: 'button', textContent: 'Enter your date of birth' });
        button.addEventListener('click', askAge);
        notice = el('div', { id: 'age-notice', className: 'age-notice' }, el('span', { textContent: 'Some listings are for guests 21 and over.' }), button);
        catalog.before(notice);
    }
    notice.hidden = false;
}

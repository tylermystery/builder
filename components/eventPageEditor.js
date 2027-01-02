// "Edit page", for the collaborators of a published event: its look and how its full-screen page is laid
// out, changed beside the page itself so every choice shows at once. Nothing is saved until Save.
// Choices are in utils/eventPageDesign.mjs and storeStyle.mjs; /api/event-page decides who may save.
import * as api from '../api.js';
import { state } from '../state.js';
import { LAYOUTS, SECTIONS, TEXT_LIMITS, TITLE_SIZES, completeDesign } from '../utils/eventPageDesign.mjs';
import { decodeStyle, encodeStyle } from '../utils/storeStyle.mjs';
import { decodeSway, encodeSway } from '../utils/backgroundSway.mjs';
import { hashToUnit } from './planAtmosphere.js';
import { showToast } from '../ui.js';
import { storeStyleCode } from './storeStyle.js';

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
}

async function call(planId, body) {
    const response = await fetch(body ? '/api/event-page' : `/api/event-page?planId=${planId}`, {
        method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${localStorage.getItem('jwt')}`, ...(body && { 'Content-Type': 'application/json' }) },
        ...(body && { body: JSON.stringify({ planId, operationId: crypto.randomUUID(), ...body }) })
    }).catch(() => { throw new Error('Could not connect. Check your connection and try again.'); });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || 'The page could not be saved. Try again.');
    return data;
}

/** Later views of the event in this tab, and the plan if it is open, have what was saved. */
function remember(planId, saved) {
    void api.fetchSessionById(planId).then(plan => {
        const data = JSON.parse(plan.fields['Items with Variations'] || '{}');
        const { style, sway, page, ...rest } = data.guestPage || { join: 'rsvp' };
        data.guestPage = { ...rest, ...(saved.style && { style: saved.style }), ...(saved.sway && { sway: saved.sway }), ...(saved.page && { page: saved.page }) };
        plan.fields['Items with Variations'] = JSON.stringify(data);
    }).catch(() => {});
    if (state.session.id === planId) void api.refreshSessionFromRemote({ reason: 'event-page' }).catch(() => {});
}

/** Put the button on the page for those who may use it. Resolves to { stop() }, or null for everyone else. */
export async function offerPageEditor({ overlay, event, showDesign }) {
    const { canEdit } = await call(event.planId);
    if (!canEdit || !document.querySelector('.fv-hero')) return null;
    let saved = { style: event.style, sway: event.sway, design: event.design };
    let panel = null;

    const open = el('button', { type: 'button', className: 'fv-edit', textContent: 'Edit page' });
    open.addEventListener('click', () => { void show(); });
    overlay.append(open);

    const close = () => {
        panel?.remove();
        panel = null;
        delete overlay.dataset.editing;
        open.hidden = false;
        open.focus({ preventScroll: true });
    };

    async function show() {
        if (panel) return;
        const now = structuredClone(saved);
        now.design = completeDesign(now.design);
        const before = JSON.stringify(now);
        const { design } = now;
        const changed = () => { showDesign(structuredClone(now)); status.textContent = ''; };

        const choices = (legend, name, list, key) => el('fieldset', { className: `fv-edit-choices${list[0].note ? '' : ' is-row'}` }, el('legend', { textContent: legend }),
            ...list.map(({ id, label, note }) => el('label', {}, el('input', { type: 'radio', name, value: id, checked: design[key] === id, onchange: () => { design[key] = id; changed(); } }),
                el('span', {}, el('strong', { textContent: label }), note && el('small', { textContent: note })))));
        const toggle = (label, note, checked, change) => el('label', { className: 'fv-edit-switch' }, el('input', { type: 'checkbox', checked, onchange: ({ target }) => change(target.checked) }),
            el('span', {}, el('strong', { textContent: label }), note && el('small', { textContent: note })));
        const text = (label, key, placeholder) => el('label', { className: 'fv-edit-text' }, el('strong', { textContent: label }),
            el('input', { type: 'text', value: design[key], maxLength: TEXT_LIMITS[key], placeholder, oninput: ({ target }) => { design[key] = target.value; changed(); } }));
        const setHidden = (id, hide) => { design.hide = hide ? [...design.hide, id] : design.hide.filter(entry => entry !== id); changed(); };

        // ---- Look ----
        const place = el('div', { className: 'fv-edit-look' });
        let look = null;
        const drawLook = async () => {
            place.hidden = !now.style;
            if (!now.style || look) return;
            if (!document.querySelector('link[href="/css/store-style-editor.css"]')) document.head.append(el('link', { rel: 'stylesheet', href: '/css/store-style-editor.css' }));
            const { buildStyleControl } = await import('./storeStyleEditor.js');
            if (look || !panel) return;
            look = buildStyleControl({ id: 'event-page-look', label: 'This event’s look', sways: true, seed: hashToUnit(event.planId) });
            look._setStyle(decodeStyle(now.style));
            look._setSway(decodeSway(now.sway));
            look.addEventListener('change', ({ target }) => {
                if (target !== look) return;
                now.style = encodeStyle(look._getStyle());
                now.sway = encodeSway(look._getSway());
                changed();
            });
            place.append(look);
        };
        const ownLook = toggle('Give this event its own look', 'Used here, on its plan and in ticket emails. Otherwise it looks like the store.', Boolean(now.style), on => {
            now.style = on ? (look ? encodeStyle(look._getStyle()) : saved.style || storeStyleCode()) : '';
            now.sway = on && look ? encodeSway(look._getSway()) : '';
            void drawLook();
            changed();
        });

        // ---- Parts ----
        const list = el('ol', { className: 'fv-edit-parts' });
        const drawParts = focus => {
            list.replaceChildren(...design.order.map((id, index) => {
                const { label } = SECTIONS.find(section => section.id === id);
                const move = (words, step, sign) => el('button', { type: 'button', textContent: sign, ariaLabel: `Move “${label}” ${words}`, disabled: !design.order[index + step], onclick: () => {
                    design.order.splice(index + step, 0, ...design.order.splice(index, 1));
                    drawParts([id, step]);
                    changed();
                } });
                const row = el('li', {}, toggle(label, '', !design.hide.includes(id), on => setHidden(id, !on)), move('up', -1, '↑'), move('down', 1, '↓'));
                row.dataset.part = id;
                return row;
            }));
            if (!focus) return;
            const buttons = [...list.querySelectorAll(`[data-part="${focus[0]}"] button`)];
            const wanted = buttons[focus[1] < 0 ? 0 : 1];
            (wanted.disabled ? buttons.find(button => !button.disabled) : wanted).focus();
        };
        drawParts();

        const status = el('p', { className: 'fv-edit-status' });
        status.setAttribute('role', 'status');
        const save = el('button', { type: 'submit', className: 'fv-edit-save', textContent: 'Save' });
        const cancel = el('button', { type: 'button', textContent: 'Cancel', onclick: () => {
            if (JSON.stringify(now) !== before && !confirm('Leave without saving your changes to this page?')) return;
            showDesign(structuredClone(saved));
            close();
        } });
        const heading = el('h2', { id: 'fv-edit-title', textContent: 'Edit page', tabIndex: -1 });
        const fields = el('fieldset', { className: 'fv-edit-fields' },
            el('section', {}, el('h3', { textContent: 'Opening' }), choices('Layout', 'fv-layout', LAYOUTS, 'layout'), choices('Size of the name', 'fv-title', TITLE_SIZES, 'title'),
                text('Line under the name', 'tagline', 'For example: dancing until late'),
                toggle('Show how many are going', 'Once 10 people are.', !design.hide.includes('going'), on => setHidden('going', !on))),
            el('section', {}, el('h3', { textContent: 'Look' }), ownLook, place, toggle('Show its background', 'Behind the opening and the end of the page. Off leaves one plain colour.', design.pattern, on => { design.pattern = on; changed(); })),
            el('section', {}, el('h3', { textContent: 'Parts of the page' }), el('p', { className: 'fv-edit-note', textContent: 'A part shows only when there is something in it.' }), list),
            el('section', {}, el('h3', { textContent: 'End of the page' }), text('Last line', 'closing', 'See you there?')));
        panel = el('form', { className: 'fv-edit-panel' }, el('header', {}, heading, el('p', { textContent: 'Changes show on the page as you make them. Visitors see them once you save.' })), fields, el('footer', {}, status, cancel, save));
        panel.setAttribute('role', 'region');
        panel.setAttribute('aria-labelledby', heading.id);
        panel.addEventListener('keydown', press => {
            if (press.key !== 'Escape') return;
            press.stopPropagation(); // it would close the event
            cancel.click();
        });
        panel.addEventListener('submit', async submitted => {
            submitted.preventDefault();
            fields.disabled = save.disabled = cancel.disabled = true;
            status.textContent = 'Saving…';
            try {
                const answer = await call(event.planId, { style: now.style, sway: now.sway, page: design });
                saved = { style: answer.style, sway: answer.sway, design: completeDesign(answer.page) };
                remember(event.planId, answer);
                showDesign(structuredClone(saved));
                close();
                showToast('The page is saved.', 3000, 'success');
            } catch (error) {
                fields.disabled = save.disabled = cancel.disabled = false;
                status.textContent = error.message;
            }
        });
        overlay.dataset.editing = '';
        open.hidden = true;
        overlay.append(panel);
        heading.focus({ preventScroll: true });
        await drawLook();
    }

    // The plan's own "Look" tab links here with ?edit=page.
    const url = new URL(location.href);
    if (url.searchParams.get('edit') === 'page') {
        url.searchParams.delete('edit');
        history.replaceState(history.state, '', url);
        void show();
    }
    return { stop() { panel?.remove(); open.remove(); delete overlay.dataset.editing; } };
}

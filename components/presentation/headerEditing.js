/**
 * Editing the description, and the date and time, right in the event header.
 *
 * For collaborators. The description is the plan's "Goals / Notes" text, stored as light rich text
 * (utils/richText.mjs); the schedule is the plan's own, with the same choices as the plan panel
 * (utils/planSchedule.js). A published event's listing only changes when someone who may publish
 * says so afterwards.
 */
import { state } from '../../state.js';
import { CONSTANTS } from '../../config.js';
import * as ui from '../../ui.js';
import { computeEndFromStartDuration, escapeHtml } from '../../utils.js';
import { changePlanDescription, triggerSave } from '../../events.js';
import { blockIfCannotEditPlan, cannotEditPlan } from '../../utils/planAccess.js';
import { DURATIONS, START_TIMES, applyScheduleToItems, durationLabel, getPlanSchedule, setPlanSchedule } from '../../utils/planSchedule.js';
import { syncPlanState } from '../../utils/planStateSync.js';
import { elementToRichText, linkAddress, renderRichText } from '../../utils/richText.mjs';
import { planText } from '../../utils/planWording.js';
import { findPublishedEvent, updatePublishedEvent } from '../../utils/publishedEvent.js';

const PLACES = { goals: 'summary-event-notes', date: 'summary-event-date' };
const CHANGED = 'Someone else changed this while you were editing. Save again to replace their version, or cancel to keep it.';

let redraw = () => {};
let redrawSummary = () => {};
const open = new Map(); // id → { planId, isChanged(), cancel() }

export function init(deps) {
    ({ redraw, redrawSummary } = deps);
    deps.container.addEventListener('click', event => {
        const row = event.target.closest('.event-detail-with-status');
        const edit = row?.querySelector('.event-edit-btn');
        if (!edit) return;
        const onText = event.target.closest('.detail-content') && !event.target.closest('a') && !String(window.getSelection() || '');
        if (onText || event.target.closest('.event-edit-btn')) startEditing(edit.dataset.edit);
    });
}

export function editButton(id) {
    const label = id === 'goals' ? 'Edit description' : 'Edit date and time';
    return `<button type="button" class="event-edit-btn" data-edit="${id}" aria-label="${label}" title="${label}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z"/><path d="M14.5 6.5l3 3"/></svg></button>`;
}

export const isEditing = id => open.has(id);

/** A draft that has been saved since is still the same plan. */
const isSamePlan = planId => planId === state.session.id || (!planId && state.session.startedHere === state.session.id);

/** Another plan was opened, or this person may no longer edit it: what was being typed has nowhere to go. */
export function stopEditingIfClosed() {
    for (const [id, editor] of open) if (!isSamePlan(editor.planId) || cannotEditPlan()) open.delete(id);
    const offer = document.querySelector('.event-publish-offer');
    if (offer && (offer.dataset.plan !== state.session.id || cannotEditPlan())) offer.remove();
}

function startEditing(id) {
    if (isEditing(id) || blockIfCannotEditPlan('edit the details')) return;
    const place = document.getElementById(PLACES[id]);
    if (place) (id === 'goals' ? editDescription : editSchedule)(place);
}

/**
 * What both editors share: Save and Cancel, their keys, and someone else's change in the meantime.
 * `read()` is what is stored now, `value()` what the editor holds, `apply(value)` stores it.
 */
function openEditor(id, place, form, { read, value, apply }) {
    const planId = state.session.id;
    let base = read();
    place.replaceChildren(form);
    const start = value();
    const message = form.querySelector('.event-editor-message');
    const isChanged = () => value() !== start;
    const close = () => {
        open.delete(id);
        redraw();
        place.querySelector('.event-edit-btn')?.focus({ preventScroll: true });
    };
    const cancel = () => {
        if (isChanged() && !window.confirm('Discard your changes?')) return;
        close();
    };
    open.set(id, { planId });

    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!isSamePlan(planId) || blockIfCannotEditPlan('edit the details')) return redraw();
        if (!form.reportValidity()) return;
        const changed = isChanged();
        if (changed && read() !== base) {
            base = read();
            message.textContent = CHANGED;
            return;
        }
        if (changed) apply(value());
        close();
        if (changed) void offerListingUpdate(planId);
    });
    form.querySelector('[data-cancel]').addEventListener('click', cancel);
    // The page's own shortcuts (Escape closes the plan) don't apply in here.
    form.addEventListener('keydown', event => {
        if (event.key !== 'Tab') event.stopPropagation();
        if (event.key === 'Escape') { event.preventDefault(); cancel(); }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); form.requestSubmit(); }
    });
}

const ACTIONS = `<p class="event-editor-message" role="alert"></p>
    <div class="event-editor-actions"><button type="submit" class="is-primary">Save</button><button type="button" data-cancel>Cancel</button></div>`;

function makeForm(label, html) {
    const form = document.createElement('form');
    form.className = 'event-editor';
    form.noValidate = false;
    form.setAttribute('aria-label', label);
    form.innerHTML = html + ACTIONS;
    return form;
}

// ---- Description ----

function editDescription(place) {
    const { GOALS } = CONSTANTS.DETAIL_TYPES;
    const read = () => String(state.eventDetails.combined.get(GOALS) || '');
    const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
    const key = letter => mac ? `⌘${letter}` : `Ctrl+${letter}`;
    const form = makeForm('Edit description', `
        <div class="event-editor-tools" role="group" aria-label="Formatting">
            <button type="button" data-format="bold" aria-pressed="false" aria-label="Bold" title="Bold (${key('B')})"><b>B</b></button>
            <button type="button" data-format="italic" aria-pressed="false" aria-label="Italic" title="Italic (${key('I')})"><i>I</i></button>
            <button type="button" data-format="insertUnorderedList" aria-pressed="false" aria-label="Bulleted list" title="Bulleted list"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/></svg></button>
            <button type="button" data-link aria-expanded="false" aria-label="Link" title="Link"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg></button>
        </div>
        <div class="event-editor-link" hidden>
            <label>Link address<input type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="example.com"></label>
            <button type="button" data-link-set>Add link</button><button type="button" data-link-remove hidden>Remove link</button>
        </div>
        <div class="event-editor-text rich-text-description" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Description"></div>`);
    const text = form.querySelector('.event-editor-text');
    text.innerHTML = renderRichText(read()) || '<p><br></p>';

    openEditor('goals', place, form, {
        read,
        value: () => elementToRichText(text),
        apply: value => {
            const panel = document.getElementById('header-goals');
            if (panel) panel.value = value; // the recommendations read it there
            changePlanDescription(value);
        }
    });
    wireFormatting(form, text);
    text.focus();
    window.getSelection().selectAllChildren(text);
    window.getSelection().collapseToEnd();
}

/** The toolbar, its keys, links and pasting. */
function wireFormatting(form, text) {
    const linkRow = form.querySelector('.event-editor-link');
    const linkButton = form.querySelector('[data-link]');
    const address = linkRow.querySelector('input');
    const message = form.querySelector('.event-editor-message');
    const format = (command, value) => { document.execCommand('styleWithCSS', false, false); document.execCommand(command, false, value); };
    let saved = null; // the selected words, while the address is typed

    const inText = () => {
        const selection = window.getSelection();
        return selection.rangeCount && text.contains(selection.getRangeAt(0).commonAncestorContainer) ? selection.getRangeAt(0) : null;
    };
    const linkAt = range => {
        const near = range?.commonAncestorContainer;
        return (near?.nodeType === 1 ? near : near?.parentElement)?.closest('.event-editor-text a') || null;
    };
    const showPressed = () => {
        if (!text.isConnected) { document.removeEventListener('selectionchange', showPressed); return; }
        if (!inText()) return;
        for (const button of form.querySelectorAll('[data-format]')) button.setAttribute('aria-pressed', String(document.queryCommandState(button.dataset.format)));
    };
    const reselect = () => {
        text.focus({ preventScroll: true });
        if (!saved) return;
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(saved);
    };
    const closeLink = () => {
        linkRow.hidden = true;
        linkButton.setAttribute('aria-expanded', 'false');
        message.textContent = '';
        reselect();
    };
    const setLink = () => {
        const url = linkAddress(address.value);
        if (!url) { message.textContent = 'That doesn’t look like a web address.'; address.focus(); return; }
        const words = saved && !saved.collapsed;
        closeLink();
        if (words) format('createLink', url);
        else format('insertHTML', `<a href="${escapeHtml(url).replace(/"/g, '&quot;')}">${escapeHtml(address.value.trim())}</a>&nbsp;`);
    };

    document.addEventListener('selectionchange', showPressed);
    // Pressing a button must not lose the selected words.
    form.querySelector('.event-editor-tools').addEventListener('mousedown', event => event.preventDefault());
    form.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (button?.dataset.format) {
            text.focus({ preventScroll: true });
            format(button.dataset.format);
            showPressed();
        } else if (button === linkButton) {
            if (!linkRow.hidden) return closeLink();
            saved = inText()?.cloneRange() || null;
            const link = linkAt(saved);
            if (link) { saved = document.createRange(); saved.selectNodeContents(link); }
            address.value = link?.getAttribute('href') || '';
            linkRow.querySelector('[data-link-set]').textContent = link ? 'Change link' : 'Add link';
            linkRow.querySelector('[data-link-remove]').hidden = !link;
            linkRow.hidden = false;
            linkButton.setAttribute('aria-expanded', 'true');
            address.focus();
        } else if (button?.matches('[data-link-set]')) setLink();
        else if (button?.matches('[data-link-remove]')) { closeLink(); format('unlink'); }
        else if (event.target.closest('.event-editor-text a')) event.preventDefault();
    });
    // Before the editor's own keys: here Enter adds the link and Escape only closes this row.
    linkRow.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') closeLink(); else if (event.target === address) setLink(); else event.target.click();
    });
    text.addEventListener('keydown', event => {
        const command = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && { b: 'bold', i: 'italic' }[event.key.toLowerCase()];
        if (!command) return;
        event.preventDefault();
        format(command);
        showPressed();
    });
    // Underlines, colours and dropped pictures can't be kept, so they don't appear in the first place.
    text.addEventListener('beforeinput', event => {
        if (event.inputType === 'insertFromDrop' || (event.inputType.startsWith('format') && !['formatBold', 'formatItalic'].includes(event.inputType))) event.preventDefault();
    });
    text.addEventListener('drop', event => { event.preventDefault(); event.stopPropagation(); });
    text.addEventListener('paste', event => {
        event.preventDefault();
        event.stopPropagation();
        const html = event.clipboardData.getData('text/html');
        const copied = html ? renderRichText(elementToRichText(new DOMParser().parseFromString(html, 'text/html').body)) : '';
        const plain = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n').trim();
        const clean = copied || plain.split(/\n{2,}/).map(part => `<p>${escapeHtml(part).replace(/\n/g, '<br>')}</p>`).join('');
        // A few words go into the sentence they are pasted in.
        const one = /^<p>((?:(?!<p>)[\s\S])*)<\/p>$/.exec(clean);
        if (clean) format('insertHTML', one ? one[1] : clean);
    });
}

// ---- Date and time ----

const pad = number => String(number).padStart(2, '0');

/** An ISO date as the day it is here, "2027-06-05". */
function dayOf(iso) {
    const date = iso ? new Date(iso) : null;
    return date && !Number.isNaN(date.getTime()) ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` : '';
}

/** Midnight here on "2027-06-05", which is how the plan panel's calendar stores a day too. */
function isoOf(day) {
    const [year, month, date] = day.split('-').map(Number);
    return day ? new Date(year, month - 1, date).toISOString() : '';
}

const optionsHtml = (values, chosen, label = value => value) => ['', ...values, ...(chosen && !values.includes(chosen) ? [chosen] : [])]
    .map(value => `<option value="${escapeHtml(value)}"${value === chosen ? ' selected' : ''}>${value === '' ? 'Not set' : escapeHtml(label(value))}</option>`).join('');

function editSchedule(place) {
    const now = getPlanSchedule();
    const items = state.cart.lockedItems.size;
    const form = makeForm('Edit date and time', `
        <div class="event-editor-fields">
            <label>Date<input type="date" name="day" min="2000-01-01" max="2099-12-31" value="${dayOf(now.date)}"></label>
            <label>Start time<select name="start">${optionsHtml(START_TIMES, now.startTime)}</select></label>
            <label>Duration<select name="duration">${optionsHtml(DURATIONS, now.duration || '', durationLabel)}</select></label>
        </div>
        <p class="event-editor-ends" role="status"></p>
        ${items ? `<label class="event-editor-check"><input type="checkbox" name="items">${escapeHtml(planText(`Also move ${items === 1 ? 'the item' : `all ${items} items`} in this {plan} to this date and time`))}</label>` : ''}`);
    const { day, start, duration, items: move } = form.elements;
    const chosen = () => ({
        date: day.value === dayOf(now.date) ? now.date : isoOf(day.value), // an unchanged day is stored as it was
        startTime: start.value,
        duration: Number(duration.value) || 0
    });
    const showEnd = () => {
        const { date, startTime, duration: minutes } = chosen();
        const { endTime, dateEnd } = computeEndFromStartDuration(startTime, minutes, date || null);
        form.querySelector('.event-editor-ends').textContent = endTime ? `Ends ${endTime}${dateEnd ? ', the next day' : ''}` : '';
        if (move) { move.disabled = !date; if (!date) move.checked = false; }
    };
    form.addEventListener('change', showEnd);
    showEnd();

    openEditor('date', place, form, {
        read: () => JSON.stringify(getPlanSchedule()),
        value: () => JSON.stringify([chosen(), !!move?.checked]),
        apply: () => {
            const schedule = chosen();
            setPlanSchedule(schedule);
            if (move?.checked) applyScheduleToItems(schedule);
            triggerSave();
            redrawSummary();
            void ui.updateEventPlanDateDisplay();
            void ui.updateMobileBarAvailability();
            if (move?.checked) void ui.updateEventPlanSection();
            else void ui.updateLockedItemStatusIcons();
            syncPlanState('eventHeader', move?.checked ? 'itemUpdated' : 'dateChanged', { date: schedule.date || null });
        }
    });
    day.focus();
}

// ---- The published event ----

/** Its public listing keeps what it said until someone who may publish updates it. */
async function offerListingUpdate(planId) {
    document.querySelector('.event-publish-offer')?.remove();
    const listing = await findPublishedEvent().catch(() => null);
    if (!listing || planId !== state.session.id || cannotEditPlan()) return;
    document.querySelector('.event-publish-offer')?.remove();
    const offer = document.createElement('div');
    offer.className = 'event-publish-offer';
    offer.dataset.plan = planId;
    offer.innerHTML = `<p role="status">Saved here. The public listing in the catalog still shows the old details.</p>
        <div class="event-editor-actions"><button type="button" class="is-primary" data-update>Update the public listing</button><button type="button" data-later>Not now</button></div>`;
    document.getElementById(PLACES.goals).after(offer);
    const status = offer.querySelector('p');
    const [update, later] = offer.querySelectorAll('button');
    later.addEventListener('click', () => offer.remove());
    update.addEventListener('click', async () => {
        update.disabled = later.disabled = true;
        status.textContent = 'Updating the public listing…';
        try {
            await updatePublishedEvent(listing.id);
            status.textContent = 'The public listing is up to date.';
            offer.querySelector('.event-editor-actions').remove();
            setTimeout(() => offer.remove(), 6000);
        } catch (error) {
            console.error('The public listing could not be updated:', error);
            status.textContent = 'The public listing could not be updated. Please try again.';
            update.disabled = later.disabled = false;
        }
    });
}

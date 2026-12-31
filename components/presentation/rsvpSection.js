/**
 * RSVP Section
 * RSVP buttons, attendee list, and calendar export for events.
 * Extracted from presentation.js — Phase 1 modularization.
 */

import { state, getRecordById } from '../../state.js';
import * as api from '../../api.js';
import { log } from '../../utils/debug.js';
import { showToast } from '../../ui.js';
import { getTempRsvps, setTempRsvps } from '../../utils.js';
import { retryPendingRsvps } from '../../utils/pendingRsvps.js';
import { rsvpLinkFor, takeTapped } from '../../utils/rsvpLink.js';
import { ticketsInHand } from '../../utils/ticketSales.js';
import { workDone } from '../../utils/workDone.js';
import { needsTicket } from '../../utils/guestPage.js';
import { isPlanGuest } from '../../utils/planAccess.js';
import { forgetRsvps, noteRsvps } from '../../utils/planRsvps.js';
import { allSetCard } from './guestMenu.js';
import { drawPeopleList, foldPeople } from './peopleList.js';
import { closeWhatsNext } from './whatsNext.js';
import { updateCompletionStatus } from './completionStatus.js';
import { closeRsvpSignupPopup, showRsvpSignupPopup } from '../rsvpSignupPopup.js';
import { createCalendarExportButtons, initializeCalendarExportListeners, resolvePlanVenueAddress } from '../../utils/calendarExport.js';

// Cache for the linked event record
let linkedEventRecord = null;
// RSVPs kept on the plan itself, for a plan that isn't published as an event (null when it
// is, or while they are unknown). Answers given before publishing stay listed afterwards.
let planRsvps = null;
let planAnswers = [];
let planEmails = {}; // hosts: the address each account was invited at
let linkAnswer = null; // on a published event: what someone who isn't signed in said from their invitation
let partySize = 1;
let renderId = 0;
let changing = false; // a host is changing their own answer

/** They can answer: signed in, or here from their invitation. */
const canSend = () => state.session.user.isAuthenticated || !!rsvpLinkFor(state.session.id);
const planKey = () => `plan:${state.session.id}`;
const LABELS = { no: "Marked as can't go." };
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// The same heading as the plan status above it: a title and a line.
const heading = (title, line) => `<div class="presentation-rsvp-heading"><div class="presentation-rsvp-label"><strong>${title}</strong> <span>${line}</span></div></div>`;
/** Under an answer that is still on this device. Nothing else says it was sent, because it wasn't. */
const notSent = () => `<div class="plan-rsvp-note plan-rsvp-waiting"><span>Not sent yet.</span> <button type="button" class="plan-rsvp-toggle" data-finish-rsvp>${state.session.user.isAuthenticated ? 'Try again' : 'Finish your RSVP'}</button></div>`;
/** With a ticket they are going, or will be once it is paid. Null without one. */
function ticketLine() {
    const orders = isPlanGuest() ? ticketsInHand() : [];
    return !orders.length ? null : orders.some(({ status }) => status !== 'pending') ? 'You’re going ✅' : 'Your spot is held until you’ve paid.';
}
/**
 * A guest who is going gets what they need next: their ticket, calendar, directions and sharing.
 * `answer` is what they said and was sent. With a ticket that is paid for, or on its way, they needn't say it.
 * Returns whether it shows.
 */
function drawAllSet(answer) {
    const buttons = document.getElementById('presentation-rsvp-buttons');
    if (!buttons) return false;
    const orders = isPlanGuest() && answer !== 'no' ? ticketsInHand().filter(({ status }) => status !== 'pending') : [];
    const shown = isPlanGuest() && (answer === 'yes' || orders.length > 0);
    const old = buttons.parentElement.querySelector('.all-set');
    if (!shown) { old?.remove(); return false; }
    // Drawn again while someone is using it: they keep their place.
    const focused = old?.contains(document.activeElement) ? [...old.querySelectorAll('.going-action')].indexOf(document.activeElement) : -1;
    const card = allSetCard(orders);
    if (old) old.replaceWith(card); else buttons.after(card);
    if (focused >= 0) card.querySelectorAll('.going-action')[focused]?.focus({ preventScroll: true });
    return true;
}
/** Whether guests are invited to answer: RSVPs are on, or the plan is a published event. */
export const isOpenToGuests = () => !!linkedEventRecord || !!planRsvps?.open;
/** For "Event & tickets", where RSVPs are turned on and off. `open` is null while it isn't known. */
export const rsvpSetting = () => ({ published: !!linkedEventRecord, open: linkedEventRecord ? true : planRsvps ? !!planRsvps.open : null, canManage: !!planRsvps?.canManage });
const announce = () => window.dispatchEvent(new CustomEvent('rsvp-setting-shown'));
// Useful to hosts; to a guest it only looks like nobody is coming.
const nobodyYet = () => (isPlanGuest() ? '' : '<div class="rsvp-empty-state">No responses yet</div>');
const isShowing = () => !!document.getElementById('presentation-modal-overlay')?.classList.contains('active');

// An RSVP made anywhere (the catalog, this view, another device) shows here right away.
window.addEventListener('event-rsvp-changed', ({ detail }) => {
    if (!linkedEventRecord || linkedEventRecord.id !== detail.eventId) return;
    for (const key of ['RSVPs', 'RSVPMaybe', 'RSVPNo']) linkedEventRecord.fields[key] = detail.record?.fields?.[key] || [];
    void drawEventRsvps();
});
window.addEventListener('plan-rsvp-changed', ({ detail }) => {
    if (detail.sessionId === state.session.id && linkedEventRecord) { noteEventAnswers(detail.data); void drawEventRsvps(); return; }
    if (detail.sessionId !== state.session.id || linkedEventRecord || !planRsvps) return;
    planRsvps = detail.data;
    drawPlanRsvps();
});
window.addEventListener('remote-plan-rsvp', async () => {
    if (!isShowing()) return;
    if (linkedEventRecord) {
        await api.fetchPlanRsvps().then(noteEventAnswers, () => {});
        const [fresh] = await api.fetchGhostItems([linkedEventRecord.id]).catch(() => []) || [];
        if (fresh?.id !== linkedEventRecord?.id) return;
        for (const key of ['RSVPs', 'RSVPMaybe', 'RSVPNo']) linkedEventRecord.fields[key] = fresh.fields?.[key] || [];
        void drawEventRsvps();
    } else void renderRsvpSection();
});
// Selling tickets changes which answers a guest is offered, and the host decides whether each person counts.
for (const name of ['plan-remote-applied', 'celebration-settings-changed']) window.addEventListener(name, () => { if (isShowing()) { if (linkedEventRecord) void drawEventRsvps(); else if (planRsvps) drawPlanRsvps(); } });
window.addEventListener('plan-access-changed', () => { if (isShowing()) void renderRsvpSection(); });
document.addEventListener('userLoggedIn', () => { if (isShowing()) void renderRsvpSection(); });

// A ticket was bought or confirmed, which says they are going: the server knows who.
window.addEventListener('ticket-holders-changed', async () => {
    if (isPlanGuest()) await forgetEarlierAnswer();
    if (isShowing()) void renderRsvpSection();
});
/** Buying a ticket replaces what they said before: an answer that wasn't sent, or a no on the published event. */
async function forgetEarlierAnswer() {
    const { user } = state.session;
    const waiting = getTempRsvps();
    delete waiting[planKey()];
    if (linkedEventRecord) delete waiting[linkedEventRecord.id];
    setTempRsvps(waiting);
    if (user.isAuthenticated && linkedEventRecord?.fields.RSVPNo?.includes(user.id)) await api.updateRsvpForEvent(linkedEventRecord.id, user.id, null, state.session.id);
}
// The visitor's own tickets are known, or an answer that was waiting went out.
const redrawAnswer = () => {
    if (!isShowing()) return;
    const buttons = document.getElementById('presentation-rsvp-buttons');
    if (linkedEventRecord && buttons) renderRsvpButtons(buttons, linkedEventRecord);
    else if (planRsvps) drawPlanRsvps();
    else if (drawAllSet(null)) document.getElementById('presentation-rsvp-section').style.display = 'block'; // their ticket is known before the answers are
};
for (const name of ['event-tickets-changed', 'pending-rsvps-changed']) window.addEventListener(name, redrawAnswer);

// Someone was invited, joined or left, or a host marked an answer.
const redrawPeople = () => { if (isShowing()) { drawPeople(); updateCompletionStatus(); } };
for (const name of ['plan-people-changed', 'rsvp-status-changed']) window.addEventListener(name, redrawPeople);
for (const name of ['planInviteRosterChanged', 'planStateChanged']) document.addEventListener(name, redrawPeople);

/** What the plan knows of a published event's answers: from before it was published, and from invitations. */
function noteEventAnswers(data) {
    planAnswers = data?.responses || [];
    planEmails = data?.emails || {};
    linkAnswer = state.session.user.isAuthenticated ? null : data?.mine?.response || null;
    // Who else answered isn't told without signing in, but they see that they are counted.
    if (linkAnswer && !data.counted) planAnswers = [...planAnswers, { userId: 'you', name: 'You', response: linkAnswer }];
}

function note(open, answers, going) {
    noteRsvps(state.session.id, open, answers, going);
    updateCompletionStatus();
}

/** For hosts, everyone and what they said is in the one list of people (peopleList.js). Returns false for guests. */
function drawPeople() {
    drawPeopleList();
    if (isPlanGuest()) return false;
    document.getElementById('presentation-rsvp-list')?.replaceChildren();
    return true;
}

const SAID = { yes: 'You’re going', maybe: 'You said maybe', no: 'You can’t go' };
/** A host's own answer is one line once it is given, with the buttons behind "Change". */
function foldOwnAnswer(buttons, answer, party = 1) {
    const fold = !isPlanGuest() && !!answer && !changing;
    buttons.classList.toggle('is-answered', fold);
    if (!fold) return;
    const others = answer === 'yes' && party > 1 ? ` with ${party - 1} other${party === 2 ? '' : 's'}` : '';
    buttons.insertAdjacentHTML('afterbegin', `<div class="own-answer"><span>${SAID[answer]}${others}</span> <button type="button" class="plan-rsvp-toggle" data-change-rsvp aria-label="Change your answer">Change</button></div>`);
}
function changeOwnAnswer() {
    changing = true;
    const buttons = document.getElementById('presentation-rsvp-buttons');
    buttons.classList.remove('is-answered');
    buttons.querySelector('.own-answer')?.remove();
    (buttons.querySelector('.rsvp-btn.active') || buttons.querySelector('.rsvp-btn'))?.focus();
}

async function drawEventRsvps() {
    const buttons = document.getElementById('presentation-rsvp-buttons');
    const list = document.getElementById('presentation-rsvp-list');
    if (buttons) renderRsvpButtons(buttons, linkedEventRecord);
    if (list) await renderRsvpList(list, linkedEventRecord);
}

/** Draw the plan's own RSVPs, once an owner has turned them on in "Event & tickets". */
function drawPlanRsvps() {
    const section = document.getElementById('presentation-rsvp-section');
    const buttons = document.getElementById('presentation-rsvp-buttons');
    const list = document.getElementById('presentation-rsvp-list');
    if (!section || !buttons || !list) return;
    const { open, counts, responses } = planRsvps || {};
    note(!!open, responses, counts?.yes);
    announce();
    document.getElementById('presentation-calendar-export')?.replaceChildren();
    const pending = getTempRsvps()[planKey()] || null; // not sent yet
    const allSet = drawAllSet(pending ? null : planRsvps?.mine?.response || null);
    section.style.display = open || allSet ? 'block' : 'none'; // a ticket is theirs even while RSVPs are off
    buttons.classList.remove('is-answered');
    if (!open) { buttons.replaceChildren(); list.replaceChildren(); return; }

    const ticket = needsTicket(); // going means having one
    const held = ticketLine();
    const mine = pending?.rsvpType || planRsvps.mine?.response || null;
    partySize = pending?.quantity || planRsvps.mine?.partySize || partySize;
    const button = (type, text, active) => `<button type="button" class="rsvp-btn rsvp-${type} ${mine === type ? 'active' : ''}" data-plan-rsvp="${type}" aria-pressed="${mine === type}">${mine === type && !pending ? active : text}</button>`;
    // Someone with a ticket needs no other answer, except that they can't make it after all.
    if (held) {
        const known = planRsvps.mine?.ticket;
        buttons.innerHTML = `${heading('RSVP', known && mine === 'no' ? 'You have a ticket, but can’t go.' : held)}${known ? `<div class="rsvp-button-group">${button('no', 'Can’t make it?', "Can't Go \u274c")}</div>` : ''}`;
    } else buttons.innerHTML = `${heading('RSVP', ticket ? 'Not getting a ticket?' : 'Are you going?')}
        <div class="rsvp-button-group">${ticket && mine !== 'yes' ? '' : button('yes', 'Yes', 'Going \u2705')}${button('maybe', 'Maybe', 'Maybe \u2753')}${button('no', 'No', "Can't Go \u274c")}</div>
        <label class="plan-rsvp-party"${ticket && !['yes', 'maybe'].includes(mine) ? ' hidden' : ''}>How many people, including you?
            <input type="number" id="plan-rsvp-party" min="1" max="99" step="1" value="${partySize}" inputmode="numeric"></label>
        ${pending ? notSent() : ''}`;
    if (!held) foldOwnAnswer(buttons, pending ? null : mine, partySize);

    if (drawPeople()) return;
    const groups = [['yes', 'Going'], ['maybe', 'Maybe'], ['no', "Can't Go"]].filter(([type]) => counts?.[type]);
    list.innerHTML = groups.length ? groups.map(([type, label]) => {
        const names = (responses || []).filter(r => r.response === type)
            .map(r => escapeHtml(r.name) + (r.partySize > 1 ? ` (+${r.partySize - 1})` : '')).join(', ');
        return `<div class="rsvp-list-group"><div class="rsvp-list-label">${label} (${counts[type]})</div>${names ? `<div class="rsvp-list-items">${names}</div>` : ''}</div>`;
    }).join('') : nobodyYet();
}

/** Someone pressed an answer in their email. It is sent now that the page is here, and they can change it below. */
async function answerTapped() {
    const tapped = takeTapped(state.session.id);
    if (!tapped) return;
    try {
        if (tapped.stop) { await api.stopEventReminders(tapped); showToast('You won’t get more reminders for this event.', 6000, 'success'); return; }
        await api.answerFromEmail(tapped);
        workDone({ kind: 'rsvp', how: 'completed', name: state.eventDetails.combined.get('eventName') || '', answer: tapped.answer, here: true });
    } catch (error) {
        showToast(tapped.stop ? error.message : `Your answer wasn’t saved. ${error.message}`, 7000, 'error');
    }
}

/** Send the answer that is waiting: by signing in, or again when it didn't get through. */
async function finishRsvp() {
    if (state.session.user.isAuthenticated) { await retryPendingRsvps(); return; }
    const eventId = linkedEventRecord?.id || planKey();
    const answer = getTempRsvps()[eventId];
    if (answer) showRsvpSignupPopup({ eventId, rsvpType: answer.rsvpType, eventRecord: linkedEventRecord || { fields: { Name: state.eventDetails.combined.get('eventName') } } });
}

async function handlePlanRsvpClick(target) {
    const answer = target.closest('[data-plan-rsvp]');
    const input = document.getElementById('plan-rsvp-party');
    partySize = Math.min(Math.max(parseInt(input?.value, 10) || 1, 1), 99);
    const type = answer.dataset.planRsvp;
    const remove = answer.classList.contains('active');

    const celebrateAnswer = () => workDone({ kind: 'rsvp', how: 'completed', name: state.eventDetails.combined.get('eventName') || '', answer: type, here: true });

    const celebrateRemoval = () => {
        if (type === 'yes' || type === 'maybe') workDone({ kind: 'rsvp', how: 'removed' });
    };

    // Signed out: held here, and sent when they sign in (see auth.js).
    if (!canSend()) {
        const temp = getTempRsvps();
        if (remove) delete temp[planKey()];
        else temp[planKey()] = { rsvpType: type, quantity: partySize };
        setTempRsvps(temp);
        drawPlanRsvps();
        if (remove) { closeRsvpSignupPopup(); showToast('RSVP removed.'); celebrateRemoval(); return; }
        showRsvpSignupPopup({ eventId: planKey(), rsvpType: type, eventRecord: { fields: { Name: state.eventDetails.combined.get('eventName') || 'this event' } } });
        return;
    }

    answer.disabled = true;
    try {
        await api.answerPlanRsvp(remove ? null : type, partySize);
        if (remove) {
            showToast('RSVP removed.');
            celebrateRemoval();
        } else {
            if (type === 'no') showToast(LABELS.no); // yes and maybe are confirmed with the email
            celebrateAnswer();
        }
    } catch (error) {
        showToast(error.message, 4000, 'error');
        answer.disabled = false;
    }
}

function handlePartyChange(event) {
    if (event.target.id !== 'plan-rsvp-party') return;
    const active = document.querySelector('#presentation-rsvp-buttons [data-plan-rsvp].active')?.dataset.planRsvp;
    partySize = Math.min(Math.max(parseInt(event.target.value, 10) || 1, 1), 99);
    event.target.value = partySize;
    if (!active) return;
    if (!canSend()) setTempRsvps({ ...getTempRsvps(), [planKey()]: { ...getTempRsvps()[planKey()], rsvpType: active, quantity: partySize } });
    else api.answerPlanRsvp(active, partySize).then(() => showToast('RSVP updated.')).catch(error => showToast(error.message, 4000, 'error'));
}

/**
 * Fetches and renders the RSVP section for events.
 * Called during presentation view initialization.
 */
export async function renderRsvpSection() {
    const rsvpSection = document.getElementById('presentation-rsvp-section');
    const rsvpButtonsContainer = document.getElementById('presentation-rsvp-buttons');
    const rsvpListContainer = document.getElementById('presentation-rsvp-list');

    if (!rsvpSection || !rsvpButtonsContainer || !rsvpListContainer) {
        console.log('[Presentation] RSVP section elements not found');
        return;
    }
    if (!rsvpSection._partyBound) {
        rsvpSection._partyBound = true;
        rsvpSection.addEventListener('change', handlePartyChange);
    }
    const run = ++renderId;
    const sessionId = state.session.id;
    const planRequest = sessionId ? api.fetchPlanRsvps().catch(() => null) : Promise.resolve(null);

    // Try to get eventId from URL first
    const urlParams = new URLSearchParams(window.location.search);
    const eventIdFromUrl = urlParams.get('eventId');

    let eventRecord = null;

    if (eventIdFromUrl) {
        eventRecord = getRecordById(eventIdFromUrl);
        if (!eventRecord) {
            try {
                const fetchedItems = await api.fetchGhostItems([eventIdFromUrl]);
                if (fetchedItems && fetchedItems.length > 0) {
                    eventRecord = fetchedItems[0];
                }
            } catch (err) {
                console.error('[Presentation] Error fetching event record:', err);
            }
        }
    }

    // If no eventId in URL, try to find it from session's LinkedItem
    if (!eventRecord && state.session.id) {
        try {
            const sessionData = await api.fetchSessionById(state.session.id);
            if (sessionData?.fields?.LinkedItem?.length > 0) {
                const linkedItemId = sessionData.fields.LinkedItem[0];
                eventRecord = getRecordById(linkedItemId);
                if (!eventRecord) {
                    const fetchedItems = await api.fetchGhostItems([linkedItemId]);
                    if (fetchedItems && fetchedItems.length > 0) {
                        eventRecord = fetchedItems[0];
                    }
                }
            }
        } catch (err) {
            console.error('[Presentation] Error fetching session LinkedItem:', err);
        }
    }

    if (!eventRecord || eventRecord.fields['Item Type'] !== 'Event') {
        const answers = await planRequest;
        if (run !== renderId || sessionId !== state.session.id) return;
        linkedEventRecord = null;
        planRsvps = answers;
        drawPlanRsvps();
        void answerTapped();
        return;
    }
    const answers = await planRequest;
    if (run !== renderId || sessionId !== state.session.id) return;

    linkedEventRecord = eventRecord;
    planRsvps = null;
    noteEventAnswers(answers);
    rsvpSection.style.display = 'block';
    announce();

    renderRsvpButtons(rsvpButtonsContainer, eventRecord);
    await renderRsvpList(rsvpListContainer, eventRecord);
    void answerTapped();

    // Render calendar export buttons
    const calendarExportContainer = document.getElementById('presentation-calendar-export');
    if (calendarExportContainer && eventRecord.fields.Date) {
        // Ensure the WTF link can be built: in plan view the current session is
        // always known, so backfill LinkedSession for legacy events that predate it.
        if ((!eventRecord.fields.LinkedSession || eventRecord.fields.LinkedSession.length === 0) && state.session.id) {
            eventRecord.fields.LinkedSession = [state.session.id];
        }
        // Backfill the venue address from the live plan when the record has no
        // synced location (e.g. an event published before venue syncing), so the
        // calendar export carries the address for the plan currently loaded.
        if (!eventRecord.fields['Location Details']) {
            const venueAddress = resolvePlanVenueAddress(state.records?.all, state.cart?.lockedItems);
            if (venueAddress) {
                eventRecord.fields['Location Details'] = venueAddress;
            }
        }
        calendarExportContainer.innerHTML = createCalendarExportButtons(eventRecord);
        initializeCalendarExportListeners(eventRecord, calendarExportContainer);
    }
}

/**
 * Renders the RSVP buttons (Yes, Maybe, No).
 */
function renderRsvpButtons(container, eventRecord) {
    const rsvpYes = eventRecord.fields.RSVPs || [];
    const rsvpMaybe = eventRecord.fields.RSVPMaybe || [];
    const rsvpNo = eventRecord.fields.RSVPNo || [];
    const userId = state.session.user.id;

    let hasRsvpdYes = rsvpYes.includes(userId);
    let hasRsvpdMaybe = rsvpMaybe.includes(userId);
    let hasRsvpdNo = rsvpNo.includes(userId);

    if (linkAnswer) [hasRsvpdYes, hasRsvpdMaybe, hasRsvpdNo] = ['yes', 'maybe', 'no'].map(type => type === linkAnswer);

    // An answer that wasn't sent yet is on this device only.
    const pending = getTempRsvps()[eventRecord.id];
    if (pending) {
        hasRsvpdYes = pending.rsvpType === 'yes';
        hasRsvpdMaybe = pending.rsvpType === 'maybe';
        hasRsvpdNo = pending.rsvpType === 'no';
    }

    const answer = pending ? null : hasRsvpdYes ? 'yes' : hasRsvpdNo ? 'no' : null;
    drawAllSet(answer);
    const held = ticketLine();
    if (held && !pending) {
        const known = canSend();
        container.classList.remove('is-answered');
        container.innerHTML = `${heading('RSVP', hasRsvpdNo ? 'You have a ticket, but can’t go.' : held)}${known ? `<div class="rsvp-button-group"><button class="rsvp-btn rsvp-no ${hasRsvpdNo ? 'active' : ''}" data-record-id="${eventRecord.id}" data-rsvp-type="no">${hasRsvpdNo ? "Can't Go \u274c" : 'Can’t make it?'}</button></div>` : ''}`;
        return;
    }

    container.innerHTML = `
        ${heading('RSVP', needsTicket() ? 'Not getting a ticket?' : 'Are you going?')}
        <div class="rsvp-button-group">
            ${needsTicket() && !hasRsvpdYes ? '' : `<button class="rsvp-btn rsvp-yes ${hasRsvpdYes ? 'active' : ''}"
                    data-record-id="${eventRecord.id}"
                    data-rsvp-type="yes">
                ${hasRsvpdYes && !pending ? "Going \u2705" : "Yes"}
            </button>`}
            <button class="rsvp-btn rsvp-maybe ${hasRsvpdMaybe ? 'active' : ''}"
                    data-record-id="${eventRecord.id}"
                    data-rsvp-type="maybe">
                ${hasRsvpdMaybe && !pending ? "Maybe \u2753" : "Maybe"}
            </button>
            <button class="rsvp-btn rsvp-no ${hasRsvpdNo ? 'active' : ''}"
                    data-record-id="${eventRecord.id}"
                    data-rsvp-type="no">
                ${hasRsvpdNo && !pending ? "Can't Go \u274c" : "No"}
            </button>
        </div>
        ${pending ? notSent() : ''}
    `;
    foldOwnAnswer(container, pending ? null : hasRsvpdMaybe ? 'maybe' : answer);
}

/**
 * Renders the RSVP list showing who has RSVPed.
 */
async function renderRsvpList(container, eventRecord) {
    const rsvpYes = eventRecord.fields.RSVPs || [];
    const rsvpMaybe = eventRecord.fields.RSVPMaybe || [];
    const rsvpNo = eventRecord.fields.RSVPNo || [];
    // People who answered before the plan was published and haven't answered the event since.
    // Someone with a ticket is going, unless they said on the event that they can't.
    const holders = new Set(planAnswers.filter(r => r.ticket && r.response === 'yes' && !rsvpNo.includes(r.userId)).map(r => r.userId));
    const lists = { yes: [...rsvpYes], maybe: rsvpMaybe.filter(id => !holders.has(id)), no: [...rsvpNo] };
    const answered = new Set(Object.values(lists).flat());
    const earlier = planAnswers.filter(r => !answered.has(r.userId));
    const emails = new Map([...planAnswers.map(r => [r.userId, r.email]), ...Object.entries(planEmails)]);
    for (const { userId, response } of earlier) lists[response]?.push(userId);
    const answers = names => Object.entries(lists).flatMap(([response, ids]) => ids.map(userId => ({ userId, response, email: emails.get(userId), name: names?.get(userId) || state.session.userProfiles?.get(userId) })));
    note(true, answers(), lists.yes.length);
    const listed = drawPeople();
    const run = container._run = (container._run || 0) + 1;

    if (lists.yes.length === 0 && lists.maybe.length === 0 && lists.no.length === 0) {
        if (!listed) container.innerHTML = nobodyYet();
        return;
    }

    let html = '';

    if (lists.yes.length > 0) {
        html += `
            <div class="rsvp-list-group">
                <div class="rsvp-list-label">Going (${lists.yes.length})</div>
                <div class="rsvp-list-items" data-rsvp-type="yes">Loading...</div>
            </div>
        `;
    }

    if (lists.maybe.length > 0) {
        html += `
            <div class="rsvp-list-group">
                <div class="rsvp-list-label">Maybe (${lists.maybe.length})</div>
                <div class="rsvp-list-items" data-rsvp-type="maybe">Loading...</div>
            </div>
        `;
    }

    if (lists.no.length > 0) {
        html += `
            <div class="rsvp-list-group">
                <div class="rsvp-list-label">Can't Go (${lists.no.length})</div>
                <div class="rsvp-list-items" data-rsvp-type="no">Loading...</div>
            </div>
        `;
    }

    if (!listed) container.innerHTML = html;

    // Fetch user names asynchronously
    const allUserIds = [...answered];
    try {
        const userNameMap = new Map(allUserIds.length ? await api.fetchUserNamesByIds(allUserIds) : []);
        if (run !== container._run) return; // drawn again since
        for (const { userId, name } of earlier) userNameMap.set(userId, name);
        note(true, answers(userNameMap), lists.yes.length);
        if (listed) { drawPeople(); return; }

        const formatNames = (userIds) => {
            if (userIds.length === 0) return '';
            const names = userIds.map(id => userNameMap.get(id) || 'Guest');
            return names.join(', ');
        };

        const yesEl = container.querySelector('[data-rsvp-type="yes"]');
        if (yesEl) yesEl.textContent = formatNames(lists.yes) || 'Guest';

        const maybeEl = container.querySelector('[data-rsvp-type="maybe"]');
        if (maybeEl) maybeEl.textContent = formatNames(lists.maybe) || 'Guest';

        const noEl = container.querySelector('[data-rsvp-type="no"]');
        if (noEl) noEl.textContent = formatNames(lists.no) || 'Guest';
    } catch (err) {
        console.error('[Presentation] Error fetching RSVP user names:', err);
        const items = container.querySelectorAll('.rsvp-list-items');
        items.forEach(el => el.textContent = 'Guests');
    }
}

/**
 * Handles RSVP button clicks in the presentation view.
 * @param {Event} e - Click event
 * @param {HTMLElement} modal - The presentation modal element
 */
export function handleRsvpClick(e, modal) {
    // The section and the header around it both listen, as does the page (events.js). One
    // click is one RSVP, and one email.
    if (e.rsvpHandled || !modal?.classList.contains('active')) return;
    if (e.target.closest('[data-finish-rsvp]')) {
        e.rsvpHandled = true;
        void finishRsvp();
        return;
    }
    if (e.target.closest('[data-change-rsvp]')) {
        e.rsvpHandled = true;
        changeOwnAnswer();
        return;
    }
    if (e.target.closest('[data-plan-rsvp]')) {
        e.rsvpHandled = true;
        changing = false;
        void handlePlanRsvpClick(e.target);
        return;
    }
    const rsvpBtn = e.target.closest('.rsvp-btn');
    if (!rsvpBtn) return;
    e.rsvpHandled = true;
    changing = false;

    if (!modal || !modal.classList.contains('active')) return;

    const recordId = rsvpBtn.dataset.recordId;
    const rsvpType = rsvpBtn.dataset.rsvpType;
    const userId = state.session.user.id;

    if (!recordId || !rsvpType || !linkedEventRecord) {
        console.error('[Presentation] Missing RSVP data');
        return;
    }

    const celebrateAnswer = () => workDone({ kind: 'rsvp', how: 'completed', name: linkedEventRecord?.fields?.Name, answer: rsvpType, here: true });
    const celebrateRemoval = () => {
        if (rsvpType === 'yes' || rsvpType === 'maybe') workDone({ kind: 'rsvp', how: 'removed' });
    };
    const currentlyActive = rsvpBtn.classList.contains('active');

    // From their invitation: the server knows who they are.
    if (!state.session.user.isAuthenticated && canSend()) {
        rsvpBtn.disabled = true;
        api.answerPlanRsvp(currentlyActive ? null : rsvpType).then(() => {
            if (currentlyActive) { showToast('RSVP removed.'); celebrateRemoval(); return; }
            if (rsvpType === 'no') showToast(LABELS.no);
            celebrateAnswer();
        }).catch(error => { showToast(error.message, 4000, 'error'); rsvpBtn.disabled = false; });
        return;
    }

    // Guest path: no sign-in wall. Hold the RSVP locally (committed to Airtable
    // when they sign in at checkout) and re-render the buttons to reflect it.
    if (!state.session.user.isAuthenticated) {
        const tempRsvps = getTempRsvps();
        if (currentlyActive) {
            delete tempRsvps[recordId];
            closeRsvpSignupPopup();
            showToast('RSVP removed.');
        } else {
            tempRsvps[recordId] = { ...(tempRsvps[recordId] || {}), rsvpType, quantity: tempRsvps[recordId]?.quantity || 1, planId: state.session.id };
        }
        setTempRsvps(tempRsvps);
        // Celebrated once it is sent, which takes signing in.
        if (!currentlyActive) showRsvpSignupPopup({ eventId: recordId, rsvpType, eventRecord: linkedEventRecord });
        const rsvpButtonsContainer = document.getElementById('presentation-rsvp-buttons');
        if (rsvpButtonsContainer) renderRsvpButtons(rsvpButtonsContainer, linkedEventRecord);
        if (currentlyActive) celebrateRemoval();
        return;
    }

    const originalText = rsvpBtn.innerHTML;
    rsvpBtn.disabled = true;
    rsvpBtn.innerHTML = '...';

    (async () => {
        try {
            const newRsvpType = currentlyActive ? null : rsvpType;

            const result = await api.updateRsvpForEvent(recordId, userId, newRsvpType, state.session.id);
            // The party size is asked for in the catalog; from here it is one person.
            if (result) await (newRsvpType ? api.saveEventRsvpQuantity(recordId, newRsvpType, 1) : api.clearEventRsvpQuantity(recordId));

            if (result) {
                // api.js has announced the change, which redraws the section (see the top).
                if (!newRsvpType) {
                    showToast('RSVP removed.');
                    celebrateRemoval();
                } else {
                    if (newRsvpType === 'no') showToast(LABELS.no);
                    celebrateAnswer();
                }

                log('Presentation', `RSVP updated: ${rsvpType} for event ${recordId}`);
            } else {
                throw new Error('RSVP update failed');
            }
        } catch (error) {
            console.error('[Presentation] RSVP Error:', error);
            showToast(`RSVP Error: ${error.message}`);
            rsvpBtn.innerHTML = originalText;
            rsvpBtn.disabled = false;
        }
    })();
}

export function cleanup() {
    renderId++;
    linkedEventRecord = null;
    planRsvps = null;
    planAnswers = [];
    planEmails = {};
    linkAnswer = null;
    changing = false;
    foldPeople();
    closeWhatsNext();
    forgetRsvps(); // answers given elsewhere aren't followed from here on
    closeRsvpSignupPopup();
}

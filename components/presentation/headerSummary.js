/**
 * Header Summary
 * Renders the presentation header (shop logo, event label, running total),
 * event details section (date, goals), plan metrics dashboard, and
 * accordion summaries.
 *
 * Extracted from presentation.js — Phase 6 modularization.
 */

import { isCostHidden } from '../../utils/guestPage.js';
import { state, getRecordById } from '../../state.js';
import { CONSTANTS } from '../../config.js';
import { formatEventTimeRange } from '../../utils.js';
import { getCurrentUser } from '../../chat.js';
import { log } from '../../utils/debug.js';
import { profileIconHTML } from '../../utils/profilePhotos.js';
import { triggerSave } from '../../events.js';
import { updateCompletionStatus } from './completionStatus.js';
import { cannotEditPlan, hasPlan, isPlanGuest } from '../../utils/planAccess.js';
import { rsvpsOpen } from '../../utils/planRsvps.js';
import { countPlanPeople } from '../../utils/planRole.js';
import { balanceText, getPlanLineTotal, remainingCents } from '../../utils/planPackageTotals.mjs';
import { getLinkedPlanBalance } from '../../utils/linkedPlanBalance.js';
import { renderRichText } from '../../utils/richText.mjs';
import { editButton, isEditing, stopEditingIfClosed } from './headerEditing.js';
import { openPlanDiscounts } from '../../utils/planPackageDiscounts.js';

// Dependencies injected via init()
let _deps = null;

/**
 * Initialize the header summary module.
 * @param {Object} deps
 * @param {Function} deps.renderTaskStatusButton
 * @param {Function} deps.escapeHtml
 * @param {Function} deps.getPresState — returns the presState module
 */
export function init(deps) {
    if (!_deps) {
        for (const event of ['plan-access-changed', 'plan-people-changed']) window.addEventListener(event, generateHeaderSummary);
        window.addEventListener('plan-access-changed', renderEventHeader); // guests' statuses open differently
    }
    _deps = deps;
}

export function cleanup() {
    // Dependencies are preserved across hide/show cycles
}

/** "Saturday, June 5, 2027 · 2:00 PM", or '' without a date. The same schedule as in the detail modal and calendars. */
export function eventWhen() {
    const dateValue = state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.DATE);
    if (!dateValue) return '';
    const date = new Date(Array.isArray(dateValue) ? dateValue[0] : dateValue);
    const time = formatEventTimeRange(state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.START_TIME), state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.END_TIME));
    return date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) + (time ? ` · ${time}` : '');
}

/**
 * Render the event header section (goals, date) with task status buttons.
 */
export function renderEventHeader() {
    const ps = _deps.getPresState();
    const goals = state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.GOALS) || '';

    // Each has its status button. Collaborators also get one for what isn't filled in yet, because it counts as TBD.
    // The pencil, or a click on the text, turns it into its editor right here (headerEditing.js).
    stopEditingIfClosed();
    const canEdit = !cannotEditPlan() && hasPlan();
    const draw = (element, id, html, missing) => {
        if (!element || isEditing(id)) return;
        const shown = html || (canEdit ? missing : '');
        element.innerHTML = shown ? `
            <div class="event-detail-with-status">
                ${_deps.renderTaskStatusButton('detail', id)}
                <div class="detail-content rich-text-description${canEdit ? ' is-editable' : ''}">${shown}</div>
                ${canEdit ? editButton(id) : ''}
            </div>` : '';
    };
    draw(ps.getSummaryEventNotesEl(), 'goals', renderRichText(goals), 'No description yet');
    draw(ps.getSummaryEventDateEl(), 'date', _deps.escapeHtml(eventWhen()), 'No date yet');
    updateCompletionStatus(); // the date and description count there too
}

/**
 * Render the presentation header bar (shop logo, title, event label).
 */
export function renderPresentationHeader() {
    const ps = _deps.getPresState();
    const presentationLogoContainer = ps.getPresentationLogoContainer();
    const presentationShopTitle = ps.getPresentationShopTitle();
    const presentationEventLabel = ps.getPresentationEventLabel();

    // Copy the shop logo from the main header
    const mainLogoContainer = document.getElementById('shop-logo-container');
    if (mainLogoContainer && presentationLogoContainer) {
        const mainLogo = mainLogoContainer.querySelector('img');
        if (mainLogo) {
            presentationLogoContainer.innerHTML = `<img src="${mainLogo.src}" alt="${mainLogo.alt || 'Logo'}">`;
        }
    }

    // Copy the shop title from the main header
    const mainShopTitle = document.getElementById('main-shop-title');
    if (mainShopTitle && presentationShopTitle) {
        presentationShopTitle.textContent = mainShopTitle.textContent;
    }

    // Set the event label in the center of the header
    const eventName = state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.EVENT_NAME) || 'Untitled Plan';
    if (presentationEventLabel) {
        presentationEventLabel.textContent = eventName;
        const isAutoGenerated = state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.TITLE_AUTO_GENERATED);
        if (isAutoGenerated) {
            presentationEventLabel.classList.add('auto-generated');
        } else {
            presentationEventLabel.classList.remove('auto-generated');
        }
    }
}

/**
 * Update the running total cost displayed in the presentation header.
 */
export function updatePresentationHeaderTotal() {
    const totalEl = document.getElementById('presentation-header-total');
    if (!totalEl) return;

    // Guests see what a ticket costs in its own section. The event's total is the hosts'.
    // Until it is known whether guests can answer, it isn't known whether this visitor sees it.
    if (isCostHidden() || (isPlanGuest() && rsvpsOpen() === null)) { totalEl.textContent = ''; return; }

    let subtotal = 0;
    let complete = true;
    const discountFor = openPlanDiscounts();
    state.cart.lockedItems.forEach((itemInfo, recordId) => {
        const record = getRecordById(recordId);
        if (!record) {
            complete = false;
            return;
        }

        const lineTotal = getPlanLineTotal(record, itemInfo, discountFor(itemInfo));
        if (Number.isFinite(lineTotal)) subtotal += lineTotal;
        else complete = false;
    });

    const amountReceived = state.session.user.amountReceived || 0;
    const linked = getLinkedPlanBalance();
    subtotal += linked.cents / 100;
    complete = complete && linked.known;
    const totalDue = subtotal - amountReceived;

    if (remainingCents(subtotal, amountReceived) < 0) {
        totalEl.textContent = complete ? balanceText(totalDue) : '';
    } else if (subtotal > 0) {
        if (amountReceived > 0) {
            totalEl.textContent = `${balanceText(totalDue)} due`;
        } else {
            totalEl.textContent = `$${subtotal.toFixed(2)}`;
        }
    } else {
        totalEl.textContent = '';
    }
}

/**
 * Update the presentation account button with current user info.
 */
export function updatePresentationAccountButton() {
    const ps = _deps.getPresState();
    const presentationAccountBtn = ps.getPresentationAccountBtn();
    if (!presentationAccountBtn) return;

    const currentUser = getCurrentUser();

    if (currentUser && currentUser.name) {
        presentationAccountBtn.innerHTML = `${profileIconHTML(currentUser.id, currentUser.name, 'collaborator-avatar')}<span class="collaborator-name-text">${currentUser.name}</span>`;
        presentationAccountBtn.title = state.session.user.isAuthenticated
            ? 'Account settings'
            : 'Sign in to save your plan';
    } else {
        presentationAccountBtn.innerHTML = '';
    }
}

/**
 * Handle user login in presentation view.
 * Removes the old temporary user identity from the collaborators list and
 * re-initializes the presence channel with the authenticated user.
 */
export async function handlePresentationUserLogin() {
    log('Presentation', 'User logged in - updating collaborators and presence');

    const oldTempUserId = localStorage.getItem('chatUserId');

    if (oldTempUserId && state.session.userProfiles.has(oldTempUserId)) {
        log('Presentation', `Removing old temporary user from collaborators: ${oldTempUserId}`);
        state.session.userProfiles.delete(oldTempUserId);
        triggerSave();
    }

    updatePresentationAccountButton();
    _deps.renderCollaborators();

    if (_deps.getPresentationChatPusher()) {
        await _deps.initializePresentationChat();
    }
}

/**
 * Generate summary for the event header accordion.
 */
export function generateHeaderSummary() {
    const ps = _deps.getPresState();
    const headerSummaryEl = ps.getHeaderSummaryEl();
    const dateValue = state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.DATE);
    const { hosts, guests } = countPlanPeople();

    let datePart = '';
    if (dateValue) {
        const date = Array.isArray(dateValue) ? new Date(dateValue[0]) : new Date(dateValue);
        datePart = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        // Include the plan's start/end time alongside the date in the summary
        const timeStr = formatEventTimeRange(
            state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.START_TIME),
            state.eventDetails.combined.get(CONSTANTS.DETAIL_TYPES.END_TIME)
        );
        if (timeStr) datePart += ` · ${timeStr}`;
    }

    let summaryParts = [];
    if (datePart) {
        summaryParts.push(datePart);
    }
    for (const [count, word] of [[hosts, 'host'], [guests, 'guest']]) {
        if (count) summaryParts.push(`<span class="summary-count">${count}</span> ${word}${count === 1 ? '' : 's'}`);
    }

    const summary = summaryParts.join(' &bull; ') || 'Event details';

    if (headerSummaryEl) {
        headerSummaryEl.innerHTML = summary;
    }
}

/**
 * Update plan metrics displayed across the UI (team count badge).
 */
export function updatePlanSummaryDashboard() {
    const teamCount = state.session.userProfiles?.size || 0;
    const teamCountNumber = document.getElementById('team-count-number');
    if (teamCountNumber) {
        teamCountNumber.textContent = teamCount || 1;
    }
}

/**
 * Generate summary for the items section accordion.
 */
export function generateItemsSummary() {
    const ps = _deps.getPresState();
    const itemsSummaryEl = ps.getItemsSummaryEl();
    const favoritesCount = state.cart.items.size;
    const lockedCount = state.cart.lockedItems.size;
    const totalCount = favoritesCount + lockedCount;

    if (totalCount === 0) {
        if (itemsSummaryEl) {
            itemsSummaryEl.textContent = 'No items added yet';
        }
        return;
    }

    const allItems = [...state.cart.lockedItems.keys(), ...state.cart.items.keys()];
    const itemNames = allItems.slice(0, 3).map(id => {
        const record = getRecordById(id);
        return record?.fields?.Name || 'Item';
    });

    let summary = `<span class="summary-count">${totalCount}</span> item${totalCount !== 1 ? 's' : ''}`;

    if (lockedCount > 0 && favoritesCount > 0) {
        summary += ` (<span class="summary-count">${lockedCount}</span> confirmed, <span class="summary-count">${favoritesCount}</span> idea${favoritesCount !== 1 ? 's' : ''})`;
    } else if (lockedCount > 0) {
        summary += ` (all confirmed)`;
    } else {
        summary += ` (all ideas)`;
    }

    if (itemNames.length > 0) {
        const namePreview = itemNames.join(', ');
        const moreCount = totalCount - itemNames.length;
        summary += ` &bull; <span class="item-preview">${namePreview}${moreCount > 0 ? ` +${moreCount} more` : ''}</span>`;
    }

    if (itemsSummaryEl) {
        itemsSummaryEl.innerHTML = summary;
    }
}

window.addEventListener('linked-plans-balance', () => updatePresentationHeaderTotal());
for (const event of ['plan-access-changed', 'plan-rsvps-known', 'plan-remote-applied']) window.addEventListener(event, () => updatePresentationHeaderTotal());

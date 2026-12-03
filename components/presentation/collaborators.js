/**
 * Collaborators
 * Collaborator display, invite modal, and collaborator management.
 * Extracted from presentation.js — Phase 1 modularization.
 */

import { state } from '../../state.js';
import { saveSessionToAirtable } from '../../api.js';
import { getCurrentUser } from '../../chat.js';
import { triggerSave } from '../../events.js';
import { log } from '../../utils/debug.js';
import { applyOnlineDots } from '../../utils/onlinePresence.js';
import { buildPlanShareUrl } from '../../utils/planShareLinks.js';
import { createPendingInviteChip, getPlanInviteRoster, refreshPlanInviteRoster, sendPlanInvite } from '../../utils/planInviteRoster.js';

// DOM element caches (set via init or lazy lookup)
let collaboratorsListEl = null;
let collaboratorsModal = null;
let collaboratorsModalClose = null;
let collaboratorsModalList = null;
let collaboratorsAddShareBtn = null;
let presentationAccountBtn = null;

// Dependencies
let _updateAccountButton = null;
let rosterListenerBound = false;

/**
 * Initialize the collaborators module.
 * @param {Object} deps
 * @param {Function} deps.updateAccountButton - Function to update the account button display
 * @param {Object} deps.elements - Pre-cached DOM elements
 * @param {HTMLElement} deps.elements.collaboratorsListEl
 * @param {HTMLElement} deps.elements.collaboratorsModal
 * @param {HTMLElement} deps.elements.collaboratorsModalClose
 * @param {HTMLElement} deps.elements.collaboratorsModalList
 * @param {HTMLElement} deps.elements.collaboratorsAddShareBtn
 * @param {HTMLElement} deps.elements.presentationAccountBtn
 */
export function init({ updateAccountButton, elements }) {
    _updateAccountButton = updateAccountButton;
    if (elements) {
        collaboratorsListEl = elements.collaboratorsListEl;
        collaboratorsModal = elements.collaboratorsModal;
        collaboratorsModalClose = elements.collaboratorsModalClose;
        collaboratorsModalList = elements.collaboratorsModalList;
        collaboratorsAddShareBtn = elements.collaboratorsAddShareBtn;
        presentationAccountBtn = elements.presentationAccountBtn;
    }
    if (!rosterListenerBound) {
        rosterListenerBound = true;
        document.addEventListener('planInviteRosterChanged', () => {
            renderCollaborators();
            if (collaboratorsModal?.classList.contains('active')) showCollaboratorsModal();
        });
    }
}

function getDisplayRoster() {
    const profiles = new Map(state.session.userProfiles);
    const inviteIds = new Map();
    const pending = [];
    for (const invitee of getPlanInviteRoster()) {
        if (invitee.status === 'joined') {
            inviteIds.set(invitee.userId, invitee.id);
            if (!profiles.has(invitee.userId)) profiles.set(invitee.userId, invitee.name || 'Collaborator');
        } else {
            pending.push(invitee);
        }
    }
    return { profiles, inviteIds, pending };
}

/**
 * Render the collaborator list in the presentation header.
 */
export function renderCollaborators() {
    // Update the account button with current user info
    if (_updateAccountButton) _updateAccountButton();
    if (!collaboratorsListEl) return;

    const { profiles, inviteIds, pending } = getDisplayRoster();
    const fragment = document.createDocumentFragment();
    for (const [userId, name] of profiles) {
        if (state.session.user.id === userId) continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'collaborator-name-btn';
        button.dataset.collaboratorId = userId;
        button.dataset.collaboratorName = name;
        if (inviteIds.has(userId)) button.dataset.planInviteId = inviteIds.get(userId);
        button.title = name;
        button.textContent = name;
        fragment.append(button);
    }
    fragment.append(...pending.map(createPendingInviteChip));
    collaboratorsListEl.replaceChildren(fragment);
    applyOnlineDots(collaboratorsListEl);
}

/**
 * Show the invite modal for sending email invitations.
 */
export function showInviteModal() {
    const overlay = document.getElementById('invite-modal-overlay');
    const emailInput = document.getElementById('invite-email-input');
    const statusEl = document.getElementById('invite-status');
    const sendBtn = document.getElementById('invite-send-btn');

    if (!overlay) return;

    if (emailInput) emailInput.value = '';
    if (statusEl) {
        statusEl.style.display = 'none';
        statusEl.textContent = '';
    }
    if (sendBtn) sendBtn.disabled = false;

    overlay.classList.add('active');

    if (!overlay._listenersSetup) {
        overlay._listenersSetup = true;

        const form = document.getElementById('invite-form');
        if (form) {
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                await handleSendInvite();
            });
        }

        const copyBtn = document.getElementById('invite-copy-link-btn');
        if (copyBtn) {
            copyBtn.addEventListener('click', () => {
                const shareURL = buildPlanShareUrl(window.location.origin, state.session.id, 'present');

                navigator.clipboard.writeText(shareURL).then(() => {
                    copyBtn.textContent = 'Copied!';
                    setTimeout(() => { copyBtn.textContent = 'Copy Link'; }, 1500);
                });
            });
        }

        const cancelBtn = document.getElementById('invite-cancel-btn');
        if (cancelBtn) {
            cancelBtn.addEventListener('click', hideInviteModal);
        }

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) hideInviteModal();
        });
    }

    if (emailInput) emailInput.focus();
}

/**
 * Hide the invite modal.
 */
export function hideInviteModal() {
    const overlay = document.getElementById('invite-modal-overlay');
    if (overlay) overlay.classList.remove('active');
}

/**
 * Handle sending an invite email.
 */
async function handleSendInvite() {
    const emailInput = document.getElementById('invite-email-input');
    const roleSelect = document.getElementById('invite-role-select');
    const statusEl = document.getElementById('invite-status');
    const sendBtn = document.getElementById('invite-send-btn');

    const email = emailInput?.value?.trim();
    const role = roleSelect?.value || 'Editor';

    if (!email) return;

    if (sendBtn) sendBtn.disabled = true;
    if (statusEl) {
        statusEl.style.display = 'block';
        statusEl.textContent = 'Sending invitation...';
        statusEl.className = 'invite-status';
    }

    try {
        if (!await saveSessionToAirtable()) throw new Error('Please save the plan before sharing it.');
        const currentUser = getCurrentUser();
        const eventName = state.eventDetails?.combined?.get?.('Event Name') || 'Event Plan';

        const response = await sendPlanInvite({
            email,
            sessionId: state.session.id,
            invitedBy: currentUser?.id,
            inviterName: currentUser?.name || 'Someone',
            role,
            sessionName: eventName,
            view: 'present',
            storeId: state.session.storeId || ''
        });

        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
            throw new Error(data.error || 'Failed to send invitation');
        }
        void refreshPlanInviteRoster();

        if (statusEl) {
            statusEl.textContent = data.rosterUpdated === false
                ? 'Invitation sent, but the collaborator list could not be updated.'
                : `Invitation sent to ${email}`;
            statusEl.className = 'invite-status success';
        }
        if (emailInput) emailInput.value = '';
        if (sendBtn) sendBtn.disabled = false;

        log('Presentation', `Invite sent to ${email} as ${role}`);

    } catch (error) {
        if (statusEl) {
            statusEl.textContent = error.message;
            statusEl.className = 'invite-status error';
        }
        if (sendBtn) sendBtn.disabled = false;
        log('Presentation', `Invite error: ${error.message}`);
    }
}

/**
 * Show the expanded collaborators modal with full list.
 */
export function showCollaboratorsModal() {
    if (!collaboratorsModal || !collaboratorsModalList) return;

    const { profiles, pending } = getDisplayRoster();
    const currentUserIsAuthenticated = state.session.user.isAuthenticated;

    const fragment = document.createDocumentFragment();
    for (const [userId, name] of profiles) {
        const isCurrentUser = state.session.user.id === userId;
        const isGuest = !userId.startsWith('rec');
        const item = document.createElement('div');
        item.className = `collaborator-item${isGuest ? ' unauthenticated' : ''}`;
        const avatar = document.createElement('span');
        avatar.className = 'collaborator-avatar';
        avatar.textContent = String(name || '?').charAt(0).toUpperCase();
        const label = document.createElement('span');
        label.className = 'collaborator-name';
        label.textContent = name;
        if (isCurrentUser) {
            const badge = document.createElement('span');
            badge.className = 'collaborator-badge';
            badge.textContent = 'You';
            label.append(badge);
        }
        item.append(avatar, label);
        if (currentUserIsAuthenticated && isGuest && !isCurrentUser) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'collaborator-remove-btn';
            button.title = 'Remove this collaborator';
            button.textContent = '✕';
            button.addEventListener('click', event => {
                event.stopPropagation();
                void removeUnauthenticatedCollaborator(userId);
            });
            item.append(button);
        }
        fragment.append(item);
    }
    fragment.append(...pending.map(createPendingInviteChip));
    collaboratorsModalList.replaceChildren(fragment);

    collaboratorsModal.classList.add('active');
}

/**
 * Remove an unauthenticated collaborator from the plan.
 * @param {string} collaboratorId
 */
async function removeUnauthenticatedCollaborator(collaboratorId) {
    if (!collaboratorId) return;

    if (collaboratorId.startsWith('rec')) {
        console.warn('Cannot remove authenticated collaborators via this function');
        return;
    }

    const collaboratorName = state.session.userProfiles.get(collaboratorId) || 'Unknown';

    if (!confirm(`Remove "${collaboratorName}" from this plan? Their reactions will remain but they won't appear in the team list.`)) {
        return;
    }

    state.session.userProfiles.delete(collaboratorId);

    await triggerSave();

    showCollaboratorsModal();
    renderCollaborators();

    log('Presentation', `Removed unauthenticated collaborator: ${collaboratorName} (${collaboratorId})`);
}

/**
 * Hide the expanded collaborators modal.
 */
export function hideCollaboratorsModal() {
    if (collaboratorsModal) {
        collaboratorsModal.classList.remove('active');
    }
}

export function cleanup() {
    collaboratorsListEl = null;
    collaboratorsModal = null;
    collaboratorsModalClose = null;
    collaboratorsModalList = null;
    collaboratorsAddShareBtn = null;
    presentationAccountBtn = null;
    _updateAccountButton = null;
}

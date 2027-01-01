/**
 * Collaborators
 * Collaborator display, invite modal, and collaborator management.
 * Extracted from presentation.js — Phase 1 modularization.
 */

import { state } from '../../state.js';
import {
    ensurePlan,
    saveSessionToAirtable,
    isCurrentPlanOwner,
    removeCollaboratorFromSession,
    addPlanOwner,
    removePlanOwner,
    leaveSession
} from '../../api.js';
import { countPlanPeople, isGuestMember, lookUpNewPeople, setPlanGuest } from '../../utils/planRole.js';
import { blockIfCannotEditPlan, cannotEditPlan, isPlanGuest, knownPlanAccess } from '../../utils/planAccess.js';
import { showToast } from '../../ui.js';
import { getCurrentUser } from '../../chat.js';
import { triggerSave } from '../../events.js';
import { log } from '../../utils/debug.js';
import { applyOnlineDots } from '../../utils/onlinePresence.js';
import { showProfileIcon } from '../../utils/profilePhotos.js';
import { buildPlanShareUrl } from '../../utils/planShareLinks.js';
import { drawPeopleList, getDisplayRoster, initPeopleList, isGuestInvite } from './peopleList.js';
import {
    createPendingInviteChip,
    getPlanInviteRoster,
    readAddresses,
    refreshPlanInviteRoster,
    sendPlanInvite,
    deletePlanInvite
} from '../../utils/planInviteRoster.js';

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

const MAX_HEADER_GUESTS = 8; // the rest are in the list that opens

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

    if (collaboratorsListEl && !collaboratorsListEl._clickBound) {
        collaboratorsListEl._clickBound = true;
        collaboratorsListEl.addEventListener('click', (e) => {
            // Open modal when clicking the list area if not handled by a specific button
            if (e.target === collaboratorsListEl) {
                showCollaboratorsModal();
            }
        });
    }

    const modalInviteBtn = document.getElementById('collaborators-modal-invite-btn');
    if (modalInviteBtn && !modalInviteBtn._clickBound) {
        modalInviteBtn._clickBound = true;
        modalInviteBtn.addEventListener('click', () => {
            hideCollaboratorsModal();
            showInviteModal();
        });
    }

    const inviteManageBtn = document.getElementById('invite-manage-team-btn');
    if (inviteManageBtn && !inviteManageBtn._clickBound) {
        inviteManageBtn._clickBound = true;
        inviteManageBtn.addEventListener('click', () => {
            hideInviteModal();
            showCollaboratorsModal();
        });
    }

    initPeopleList({ openPeople: showCollaboratorsModal, resend: resendInvite });

    if (!rosterListenerBound) {
        rosterListenerBound = true;
        const redraw = () => {
            renderCollaborators();
            if (collaboratorsModal?.classList.contains('active')) showCollaboratorsModal();
        };
        document.addEventListener('planInviteRosterChanged', redraw);
        window.addEventListener('plan-access-changed', redraw);
        window.addEventListener('plan-people-changed', redraw);
    }
}

// Hosts first, then guests, each under its own label. A plan without guests has no labels.
function showPeopleGroups(hosts, guests, openList) {
    const guestList = document.getElementById('itinerary-guests-list');
    if (!guestList) {
        collaboratorsListEl.replaceChildren(...hosts, ...guests);
        return;
    }
    const meGuest = isPlanGuest();
    const guestCount = guests.length + (meGuest ? 1 : 0);
    const shown = guests.length > MAX_HEADER_GUESTS + 1 ? guests.slice(0, MAX_HEADER_GUESTS) : guests;
    if (shown.length < guests.length) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'collaborator-name-btn people-more-btn';
        more.textContent = `+${guests.length - shown.length}`;
        more.title = `${guests.length - shown.length} more guests · View everyone`;
        more.setAttribute('aria-label', more.title);
        more.addEventListener('click', openList);
        shown.push(more);
    }
    collaboratorsListEl.replaceChildren(...hosts);
    guestList.replaceChildren(...shown);
    const hostGroup = collaboratorsListEl.closest('.people-group');
    const guestGroup = guestList.closest('.people-group');
    guestGroup.hidden = !guestCount;
    hostGroup.hidden = meGuest && !hosts.length;
    hostGroup.querySelector('.people-group-label').hidden = !guestCount;
    guestGroup.querySelector('.people-group-count').textContent = guestCount;
    // You are the first in the group you belong to.
    const me = document.getElementById('presentation-account-btn');
    const list = meGuest ? guestList : collaboratorsListEl;
    if (me && me.nextElementSibling !== list) list.before(me);
}

/**
 * Render the people on the plan in the presentation header.
 */
export function renderCollaborators() {
    // Update the account button with current user info
    if (_updateAccountButton) _updateAccountButton();
    if (!collaboratorsListEl) return;
    drawPeopleList(); // for hosts, instead of what is below

    const { profiles, inviteIds, pending } = getDisplayRoster();
    lookUpNewPeople([...profiles.keys()]);
    const hosts = [];
    const guests = [];
    const openList = (e) => {
        e.stopPropagation();
        showCollaboratorsModal();
    };
    for (const [userId, name] of profiles) {
        if (state.session.user.id === userId) continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'collaborator-name-btn';
        button.dataset.collaboratorId = userId;
        button.dataset.collaboratorName = name;
        if (inviteIds.has(userId)) button.dataset.planInviteId = inviteIds.get(userId);
        button.title = `${name} · View everyone`;
        const avatar = document.createElement('span');
        avatar.className = 'collaborator-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        showProfileIcon(avatar, userId, name || 'Collaborator');
        const label = document.createElement('span');
        label.className = 'collaborator-name-text';
        label.textContent = name;
        button.append(avatar, label);
        button.addEventListener('click', openList);
        (isGuestMember(userId) ? guests : hosts).push(button);
    }
    for (const invitee of pending) {
        const chip = createPendingInviteChip(invitee);
        chip.style.cursor = 'pointer';
        chip.title = `${invitee.email} · View everyone`;
        chip.addEventListener('click', openList);
        (isGuestInvite(invitee) ? guests : hosts).push(chip);
    }
    showPeopleGroups(hosts, guests, openList);
    applyOnlineDots(collaboratorsListEl.closest('.collaborators-inline-list') || collaboratorsListEl);
}

/**
 * Show the invite modal for sending email invitations.
 */
export function showInviteModal() {
    const overlay = document.getElementById('invite-modal-overlay');
    const emailInput = document.getElementById('invite-email-input');
    const statusEl = document.getElementById('invite-status');
    const sendBtn = document.getElementById('invite-send-btn');

    if (!overlay || blockIfCannotEditPlan('invite people')) return;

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
            copyBtn.addEventListener('click', async () => {
                const planId = await ensurePlan();
                if (!planId) return;
                const shareURL = buildPlanShareUrl(window.location.origin, planId, 'present');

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

        const manageBtn = document.getElementById('invite-manage-team-btn');
        if (manageBtn) {
            manageBtn.addEventListener('click', () => {
                hideInviteModal();
                showCollaboratorsModal();
            });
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

const MOST_INVITES = 30;

/** Email one invitation. Sending it again to the same address renews it. Throws when it wasn't sent. */
async function inviteOne(email, role) {
    const currentUser = getCurrentUser();
    const response = await sendPlanInvite({
        email,
        sessionId: state.session.id,
        invitedBy: currentUser?.id,
        inviterName: currentUser?.name || 'Someone',
        role,
        sessionName: state.eventDetails?.combined?.get?.('Event Name') || 'Event Plan',
        view: 'present',
        storeId: state.session.storeId || ''
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Failed to send invitation');
    log('Presentation', `Invite sent as ${role}`);
    return data;
}

async function saveBeforeInviting() {
    if (!await saveSessionToAirtable()) throw new Error('Please save the plan before sharing it.');
}

/** Send someone's invitation again, for as long as a new one lasts. */
async function resendInvite(inviteId, button) {
    const invitee = getPlanInviteRoster().find(each => String(each.id) === String(inviteId));
    if (!invitee || button.disabled || blockIfCannotEditPlan('invite people')) return;
    button.disabled = true;
    button.textContent = 'Sending…';
    try {
        await saveBeforeInviting();
        await inviteOne(invitee.email, isGuestInvite(invitee) ? 'Viewer' : 'Editor');
        button.textContent = 'Sent';
        showToast(`Invitation sent again to ${invitee.email}.`, 3000, 'success');
        void refreshPlanInviteRoster();
    } catch (error) {
        button.disabled = false;
        button.textContent = 'Resend';
        showToast(error.message, 4000, 'error');
    }
}

/**
 * Send the invitations: one, or to every address in the box. Those that didn't go out stay in it.
 */
async function handleSendInvite() {
    const emailInput = document.getElementById('invite-email-input');
    const statusEl = document.getElementById('invite-status');
    const sendBtn = document.getElementById('invite-send-btn');
    const role = document.querySelector('#invite-form [name="invite-role"]:checked')?.value || 'Viewer';
    const say = (text, kind = '') => {
        if (!statusEl) return;
        statusEl.style.display = 'block';
        statusEl.textContent = text;
        statusEl.className = `invite-status ${kind}`;
    };
    if (sendBtn?.disabled) return;

    const { emails, wrong } = readAddresses(emailInput?.value || '');
    if (wrong.length) { say(`Please check: ${wrong.slice(0, 3).join(', ')}`, 'error'); emailInput.focus(); return; }
    if (!emails.length) { say('Enter at least one email address.', 'error'); emailInput?.focus(); return; }
    if (emails.length > MOST_INVITES) { say(`That is ${emails.length} addresses. Send up to ${MOST_INVITES} at a time.`, 'error'); return; }

    if (sendBtn) sendBtn.disabled = true;
    if (emailInput) emailInput.readOnly = true;
    const failed = [];
    let reason = '';
    let unlisted = false;
    try {
        say(emails.length > 1 ? 'Sending invitations...' : 'Sending invitation...');
        await saveBeforeInviting();
        for (const [index, email] of emails.entries()) {
            if (emails.length > 1) say(`Sending ${index + 1} of ${emails.length}...`);
            try {
                if ((await inviteOne(email, role)).rosterUpdated === false) unlisted = true;
            } catch (error) {
                failed.push(email);
                reason = error.message;
            }
        }
        const sent = emails.length - failed.length;
        if (sent) void refreshPlanInviteRoster();
        if (emailInput) emailInput.value = failed.join('\n');
        if (failed.length) say(emails.length === 1 ? reason : `${sent} sent, ${failed.length} not sent: ${reason}`, 'error');
        else if (unlisted) say(`${sent > 1 ? 'Invitations' : 'Invitation'} sent, but the list of people could not be updated.`, 'success');
        else say(sent > 1 ? `${sent} invitations sent` : `Invitation sent to ${emails[0]}`, 'success');
    } catch (error) {
        say(error.message, 'error');
        log('Presentation', `Invite error: ${error.message}`);
    } finally {
        if (sendBtn) sendBtn.disabled = false;
        if (emailInput) emailInput.readOnly = false;
    }
}

/**
 * Show the expanded collaborators modal with full list, roles, and management actions.
 */
export function showCollaboratorsModal() {
    if (!collaboratorsModal || !collaboratorsModalList) return;

    const { profiles, pending } = getDisplayRoster();
    const currentUserId = state.session.user?.id;
    const currentUserIsOwner = isCurrentPlanOwner(currentUserId);

    // Update modal subtitle
    const subtitleEl = document.getElementById('collaborators-modal-subtitle');
    if (subtitleEl) {
        subtitleEl.textContent = currentUserIsOwner
            ? 'Plan Owner — manage members, roles, and invitations.'
            : 'Everyone on this plan, and who has been invited.';
    }

    // Modal footer count info
    const countInfoEl = document.getElementById('collaborators-count-info');
    if (countInfoEl) {
        const { hosts, guests } = countPlanPeople();
        const pendingCount = pending.length;
        const memberText = `${hosts} ${hosts === 1 ? 'host' : 'hosts'}${guests ? ` · ${guests} ${guests === 1 ? 'guest' : 'guests'}` : ''}`;
        const pendingText = pendingCount > 0 ? ` · ${pendingCount} pending` : '';
        countInfoEl.textContent = `${memberText}${pendingText}`;
    }

    // Determine plan creator and co-owners
    const creatorId = state.session.planActivity?.createdBy || (state.session.loadedCollaborators || [])[0] || null;
    const coOwners = new Set(Array.isArray(state.session.planActivity?.owners) ? state.session.planActivity.owners : []);
    const storeOwnerId = (state.session.user?.isOwner && state.session.user?.ownedStoreId && state.session.storeId === state.session.user.ownedStoreId)
        ? state.session.user.id
        : null;

    const fragment = document.createDocumentFragment();
    const addHeading = (text) => {
        const heading = document.createElement('h4');
        heading.className = 'people-list-heading';
        heading.textContent = text;
        fragment.append(heading);
    };

    // Render joined profiles: hosts, then guests
    const people = [...profiles].map(([userId, name]) => [userId, name, isGuestMember(userId)]);
    const hasGuests = people.some(([, , guest]) => guest);
    people.sort((a, b) => a[2] - b[2]);
    let group = null;
    for (const [userId, name, listedAsGuest] of people) {
        if (hasGuests && group !== listedAsGuest) addHeading(listedAsGuest ? 'Guests' : 'Hosts');
        group = listedAsGuest;
        const isCurrentUser = currentUserId === userId;
        const isGuest = !userId.startsWith('rec');
        const isCreator = Boolean(creatorId && creatorId === userId);
        const isCoOwner = coOwners.has(userId);
        const isOwner = isCreator || isCoOwner || (storeOwnerId === userId);
        // On the plan with an account, but only to comment, react and RSVP.
        const isPlanGuestMember = !isGuest && !isOwner && listedAsGuest;

        const item = document.createElement('div');
        item.className = `collaborator-item${isGuest ? ' unauthenticated' : ''}`;

        const avatar = document.createElement('span');
        avatar.className = 'collaborator-avatar';
        showProfileIcon(avatar, userId, name);

        const info = document.createElement('div');
        info.className = 'collaborator-info';

        const nameRow = document.createElement('div');
        nameRow.className = 'collaborator-name-row';

        const label = document.createElement('span');
        label.className = 'collaborator-name';
        label.textContent = name;
        nameRow.append(label);

        const roleBadge = document.createElement('span');
        roleBadge.className = `collaborator-role-pill ${isOwner ? 'role-owner' : isGuest || isPlanGuestMember ? 'role-guest' : 'role-editor'}`;
        roleBadge.textContent = isCreator ? 'Creator & Owner' : isOwner ? 'Co-Owner' : isGuest || isPlanGuestMember ? 'Guest' : 'Editor';
        nameRow.append(roleBadge);

        if (isCurrentUser) {
            const youBadge = document.createElement('span');
            youBadge.className = 'collaborator-badge';
            youBadge.textContent = 'You';
            nameRow.append(youBadge);
        }

        info.append(nameRow);
        item.append(avatar, info);

        const actions = document.createElement('div');
        actions.className = 'collaborator-actions';

        if (knownPlanAccess()?.canManage && !isCurrentUser && !isGuest && !isOwner) {
            const roleBtn = document.createElement('button');
            roleBtn.type = 'button';
            roleBtn.className = 'collaborator-owner-toggle-btn';
            roleBtn.textContent = isPlanGuestMember ? 'Make editor' : 'Make guest';
            roleBtn.title = isPlanGuestMember
                ? 'Let them change items, details and tasks, and see every chat'
                : 'They can still comment, react and RSVP, but not change the plan or see private chats';
            roleBtn.addEventListener('click', async (event) => {
                event.stopPropagation();
                roleBtn.disabled = true;
                try {
                    await setPlanGuest(userId, !isPlanGuestMember);
                    showToast(`${name} is now ${isPlanGuestMember ? 'an editor' : 'a guest'}.`, 3000, 'success');
                } catch (error) {
                    roleBtn.disabled = false;
                    showToast(error.message, 4000, 'error');
                }
            });
            actions.append(roleBtn);
        }

        // Actions for plan owners
        if (currentUserIsOwner) {
            // Ability to add / remove owner status for other authenticated collaborators
            if (!isCurrentUser && !isGuest && !isCreator && !isPlanGuestMember) {
                if (!isCoOwner) {
                    const promoteBtn = document.createElement('button');
                    promoteBtn.type = 'button';
                    promoteBtn.className = 'collaborator-owner-toggle-btn';
                    promoteBtn.title = 'Make this member a co-owner';
                    promoteBtn.textContent = '+ Owner';
                    promoteBtn.addEventListener('click', async (event) => {
                        event.stopPropagation();
                        if (confirm(`Make "${name}" a co-owner of this plan? They will have full ownership permissions.`)) {
                            promoteBtn.disabled = true;
                            promoteBtn.textContent = 'Updating...';
                            await addPlanOwner(state.session.id, userId);
                            showCollaboratorsModal();
                            renderCollaborators();
                        }
                    });
                    actions.append(promoteBtn);
                } else {
                    const demoteBtn = document.createElement('button');
                    demoteBtn.type = 'button';
                    demoteBtn.className = 'collaborator-demote-btn';
                    demoteBtn.title = 'Remove co-owner status (demote to editor)';
                    demoteBtn.textContent = 'Remove Owner';
                    demoteBtn.addEventListener('click', async (event) => {
                        event.stopPropagation();
                        if (confirm(`Remove co-owner permissions from "${name}"? They will remain an editor.`)) {
                            demoteBtn.disabled = true;
                            demoteBtn.textContent = 'Updating...';
                            await removePlanOwner(state.session.id, userId);
                            showCollaboratorsModal();
                            renderCollaborators();
                        }
                    });
                    actions.append(demoteBtn);
                }
            }

            // Remove button (for everyone except the current user)
            if (!isCurrentUser) {
                const removeBtn = document.createElement('button');
                removeBtn.type = 'button';
                removeBtn.className = 'collaborator-remove-btn';
                removeBtn.title = 'Remove this collaborator from plan';
                removeBtn.textContent = '✕ Remove';
                removeBtn.addEventListener('click', async (event) => {
                    event.stopPropagation();
                    const confirmMsg = isGuest
                        ? `Remove guest "${name}" from this plan?`
                        : `Remove "${name}" from this plan? They will lose access to this plan.`;
                    if (confirm(confirmMsg)) {
                        removeBtn.disabled = true;
                        removeBtn.textContent = 'Removing...';
                        await removeCollaboratorFromSession(state.session.id, userId);
                        showCollaboratorsModal();
                        renderCollaborators();
                    }
                });
                actions.append(removeBtn);
            }
        } else if (isCurrentUser && state.session.user.isAuthenticated && !isOwner) {
            // Non-owner member can leave the plan
            const leaveBtn = document.createElement('button');
            leaveBtn.type = 'button';
            leaveBtn.className = 'collaborator-leave-btn';
            leaveBtn.title = 'Leave this plan';
            leaveBtn.textContent = 'Leave Plan';
            leaveBtn.addEventListener('click', async (event) => {
                event.stopPropagation();
                if (confirm('Are you sure you want to leave this plan? It will no longer appear in your saved plans.')) {
                    leaveBtn.disabled = true;
                    leaveBtn.textContent = 'Leaving...';
                    await leaveSession(state.session.id, currentUserId);
                    window.location.reload();
                }
            });
            actions.append(leaveBtn);
        }

        if (actions.hasChildNodes()) {
            item.append(actions);
        }
        fragment.append(item);
    }

    // Render pending and expired email invitations
    if (hasGuests && pending.length) addHeading('Invited');
    for (const invitee of pending) {
        const inviteItem = document.createElement('div');
        inviteItem.className = 'collaborator-item pending-invite-item';

        const avatar = document.createElement('span');
        avatar.className = 'collaborator-avatar pending-avatar';
        avatar.textContent = '✉';

        const info = document.createElement('div');
        info.className = 'collaborator-info';

        const nameRow = document.createElement('div');
        nameRow.className = 'collaborator-name-row';

        const label = document.createElement('span');
        label.className = 'collaborator-name';
        label.textContent = invitee.email;
        nameRow.append(label);

        const roleBadge = document.createElement('span');
        roleBadge.className = 'collaborator-role-pill role-pending';
        roleBadge.textContent = invitee.status === 'expired' ? 'Invite Expired' : `Invited (${/^viewer$/i.test(invitee.role || '') ? 'Guest' : invitee.role || 'Editor'})`;
        nameRow.append(roleBadge);

        info.append(nameRow);
        inviteItem.append(avatar, info);

        const actions = document.createElement('div');
        actions.className = 'collaborator-actions';
        if (!cannotEditPlan()) {
            const resendBtn = document.createElement('button');
            resendBtn.type = 'button';
            resendBtn.className = 'collaborator-owner-toggle-btn';
            resendBtn.textContent = 'Resend';
            resendBtn.setAttribute('aria-label', `Resend the invitation to ${invitee.email}`);
            resendBtn.addEventListener('click', event => { event.stopPropagation(); void resendInvite(invitee.id, resendBtn); });
            actions.append(resendBtn);
        }
        // Plan owner (or the inviter) can revoke/cancel the invitation
        if (currentUserIsOwner || invitee.inviterId === currentUserId) {
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'collaborator-remove-btn invite-remove-btn';
            cancelBtn.title = 'Cancel and remove invitation';
            cancelBtn.textContent = '✕ Remove';
            cancelBtn.addEventListener('click', async (event) => {
                event.stopPropagation();
                if (confirm(`Cancel invitation to "${invitee.email}"?`)) {
                    cancelBtn.disabled = true;
                    cancelBtn.textContent = 'Canceling...';
                    await deletePlanInvite(invitee.id, state.session.id);
                }
            });
            actions.append(cancelBtn);
        }
        if (actions.hasChildNodes()) inviteItem.append(actions);

        fragment.append(inviteItem);
    }

    if (!fragment.hasChildNodes()) {
        const empty = document.createElement('div');
        empty.className = 'no-collaborators';
        empty.style.textAlign = 'center';
        empty.style.padding = '24px 16px';
        empty.style.color = 'var(--dk-t-6c757d, #6c757d)';
        empty.textContent = 'No collaborators yet. Use the Share button to invite people.';
        fragment.append(empty);
    }

    collaboratorsModalList.replaceChildren(fragment);
    // The plan header clips what is inside it, so a long list would lose its top and Close button.
    if (collaboratorsModal.parentElement !== document.body) document.body.append(collaboratorsModal);
    collaboratorsModal.classList.add('active');
}

/**
 * Remove an unauthenticated collaborator from the plan (legacy compatibility wrapper).
 * @param {string} collaboratorId
 */
export async function removeUnauthenticatedCollaborator(collaboratorId) {
    if (!collaboratorId) return;
    await removeCollaboratorFromSession(state.session.id, collaboratorId);
    showCollaboratorsModal();
    renderCollaborators();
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

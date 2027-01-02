// FILE: auth.js

import { state, setState } from './state.js';
import { log } from './utils/debug.js';
import { celebrateSent, sendPendingRsvps } from './utils/pendingRsvps.js';
import * as api from './api.js';
import { showToast } from './ui.js';
import * as backgroundEngine from './components/backgroundEngine.js';
import { planText } from './utils/planWording.js';
import { forgetCurrentPlan } from './utils/currentPlan.js';
import { firstNameOf, initialsOf, profilePhotoUrl, removeProfilePhoto, saveProfilePhoto, showProfileIcon } from './utils/profilePhotos.js';
import { contactOf, readAccounts, rememberAccount, rememberTokenAccount, signOutAccount, removeAccount } from './utils/signInAccounts.js';

import fractalEffect from './components/effects/fractal.js';
import fluidEffect from './components/effects/fluid.js';


// --- DOM Elements ---
const userModalOverlay = document.getElementById('user-modal-overlay');
const userModalCloseBtn = document.getElementById('user-modal-close-btn');
const signinView = document.getElementById('signin-view');
const profileView = document.getElementById('profile-view');
const signinForm = document.getElementById('signin-form');
const signinEmailInput = document.getElementById('signin-email');
const signinMessage = document.getElementById('signin-message');
const signoutBtn = document.getElementById('signout-btn');
const profileNameEl = document.getElementById('profile-name');
const profileEmailEl = document.getElementById('profile-email');
const userProfileButton = document.getElementById('user-profile-button');
const accountMessage = document.getElementById('account-message');

// --- List of available background effects ---
const effects = [
    { name: "Fluid Energy", plugin: fluidEffect },
    { name: "Fractal (Simple)", plugin: fractalEffect },
];

// Refactored function to handle a successful login from any method
async function _handleSuccessfulLogin(payload, { associateSession = true } = {}) {
    console.log(`[LOGIN-ASSOC] ========== _handleSuccessfulLogin START ==========`);
    console.log(`[LOGIN-ASSOC] User ID: ${payload.user?.id}`);
    console.log(`[LOGIN-ASSOC] Current state.session.id: ${state.session.id}`);
    log('Auth', 'Login successful');

    rememberAccount({ id: payload.user?.id, email: payload.user?.email, phone: payload.user?.signInPhone, name: payload.user?.name, token: payload.token });
    // Signing in to a second account while another is active switches to it.
    // Reload so nothing from the previous account (open plan, likes, cart) is
    // carried over or attached to the new one.
    if (state.session.user.isAuthenticated && state.session.user.id && payload.user?.id && state.session.user.id !== payload.user.id) {
        localStorage.setItem('jwt', payload.token);
        window.location.reload();
        return;
    }

    // Stored first: joining a plan is only accepted from someone who is signed in.
    localStorage.setItem('jwt', payload.token);

    // Associate the current session with the logged-in user (if a session exists)
    if (state.session.id && associateSession) {
        console.log(`[LOGIN-ASSOC] Session ${state.session.id} exists, associating with user ${payload.user.id}...`);
        await api.associateSessionWithUser(state.session.id, payload.user.id);
        console.log(`[LOGIN-ASSOC] Association complete for existing session.`);
    } else {
        console.log(`[LOGIN-ASSOC] No session ID yet. Checking if there's unsaved plan data...`);
        const hasUnsavedContent = state.cart.items.size > 0 || state.cart.lockedItems.size > 0 || state.eventDetails.combined.size > 0;
        console.log(`[LOGIN-ASSOC] Unsaved content: items=${state.cart.items.size}, locked=${state.cart.lockedItems.size}, details=${state.eventDetails.combined.size}`);
        if (hasUnsavedContent) {
            console.log(`[LOGIN-ASSOC] Unsaved plan data found. Will be associated on next save (triggerSave).`);
        } else {
            console.log(`[LOGIN-ASSOC] No unsaved plan data. No session association needed at this time.`);
        }
    }

    // Set user state
    const initialLikedItemIdsFromPayload = payload.user.likedItemIds || [];
    setState({
        session: {
            ...state.session,
            user: {
                ...state.session.user,
                ...payload.user,
                isAuthenticated: true,
                isOwner: payload.ownerData.isOwner,
                ownerDashboardId: payload.ownerData.ownerDashboardId,
                ownedStoreId: payload.ownerData.ownedStoreId,
                likedItemIds: new Set(initialLikedItemIdsFromPayload),
                manualFavoriteRecords: new Map()
            }
        }
    });

    await api.loadUserFavorites();
    if (localStorage.getItem('jwt') !== payload.token || state.session.user.id !== payload.user.id) return;

    // Sync temporary likes from localStorage
    const currentLikedItemIds = state.session.user.likedItemIds;
    let syncPromises = [];
    const tempLikesString = localStorage.getItem('tempLikes');

    if (tempLikesString) {
        try {
            const tempLikes = JSON.parse(tempLikesString);
            if (Array.isArray(tempLikes) && tempLikes.length > 0) {
                log('Auth', `Syncing ${tempLikes.length} temporary likes`);
                tempLikes.forEach(itemId => {
                    if (!currentLikedItemIds.has(itemId)) {
                        syncPromises.push(
                            api.setUserLike(itemId, true)
                                .catch(err => console.error(`[Auth] Error syncing like for item ${itemId}:`, err.message))
                        );
                    }
                });
            }
        } catch (e) {
            console.error('[Auth] Error parsing temporary likes:', e);
        } finally {
             localStorage.removeItem('tempLikes');
        }
    }

    await Promise.allSettled(syncPromises);

    // Send the RSVPs they gave before signing in. One that fails is kept and tried again, and doesn't
    // block signing in.
    const rsvps = await sendPendingRsvps().catch(e => { console.error('[Auth] Error sending pending guest RSVPs:', e); return { sent: [] }; });

    // Migrate guest user activity (userProfiles, itemReactions, chat messages) to the newly authenticated account
    const guestUserId = localStorage.getItem('chatUserId');
    const authUserId = payload.user?.id;
    const authUserName = payload.user?.name || 'User';

    if (guestUserId && authUserId && guestUserId !== authUserId) {
        log('Auth', `Reattributing guest activity from ${guestUserId} to ${authUserId} (${authUserName})`);

        // 1. Migrate userProfiles in session state
        if (state.session?.userProfiles instanceof Map) {
            state.session.userProfiles.delete(guestUserId);
            state.session.userProfiles.set(authUserId, authUserName);
        }

        // 2. Migrate item reactions in session state
        if (state.session?.reactions instanceof Map) {
            state.session.reactions.forEach((itemReactions) => {
                if (itemReactions instanceof Map && itemReactions.has(guestUserId)) {
                    const guestEmojis = itemReactions.get(guestUserId);
                    itemReactions.delete(guestUserId);
                    const existingUserEmojis = itemReactions.get(authUserId) || new Set();
                    if (guestEmojis instanceof Set || Array.isArray(guestEmojis)) {
                        guestEmojis.forEach(e => existingUserEmojis.add(e));
                    }
                    itemReactions.set(authUserId, existingUserEmojis);
                }
            });
        }

        // 3. Re-attribute chat messages in memory and broadcast migration
        try {
            window.dispatchEvent(new CustomEvent('guest-user-migrated', {
                detail: {
                    oldUserId: guestUserId,
                    newUserId: authUserId,
                    newUserName: authUserName,
                    sessionId: state.session?.id
                }
            }));
        } catch (_) {}

        // 4. Save the plan session with updated editors, userProfiles, and reactions
        if (state.session?.id) {
            try {
                if (typeof window.triggerSave === 'function') {
                    window.triggerSave();
                } else if (typeof api.triggerSave === 'function') {
                    api.triggerSave();
                } else if (typeof api.saveSessionToAirtable === 'function') {
                    api.saveSessionToAirtable();
                }
            } catch (saveErr) {
                console.warn('[Auth] Non-blocking error saving session during guest migration:', saveErr);
            }
        }

        // 5. Clear guest identity keys from localStorage
        localStorage.removeItem('chatUserId');
        localStorage.removeItem('guestNameConfirmed');
    }

    // Trigger events and update UI
    console.log(`[LOGIN-ASSOC] Dispatching 'userLoggedIn' event. Session: ${state.session.id}, User: ${state.session.user.id}`);
    document.dispatchEvent(new CustomEvent('userLoggedIn'));
    updateUserProfileIcon();

    // v3.8: Ensure a top-level plan exists for the user (non-blocking)
    // This creates a default workspace plan if the user doesn't have one yet
    const userId = state.session.user.id;
    const userName = state.session.user.name;
    const storeId = state.session.storeId;
    api.ensureTopLevelPlan(userId, userName, storeId).then(topLevelPlan => {
        if (topLevelPlan) {
            setState({
                topLevelPlan: {
                    id: topLevelPlan.id,
                    name: topLevelPlan.name,
                }
            });
            console.log(`[LOGIN-ASSOC] Top-level plan set: ${topLevelPlan.id} (${topLevelPlan.name})`);
        }
    }).catch(err => {
        console.warn('[LOGIN-ASSOC] Top-level plan creation failed (non-blocking):', err.message);
    });

    hideUserModal();
    celebrateSent(rsvps);
    console.log(`[LOGIN-ASSOC] ========== _handleSuccessfulLogin END ==========`);
}

/**
 * Show the user modal with optional specific view
 * @param {Object} options - Optional configuration
 * @param {string} options.section - 'phone' opens with signing in by text chosen
 */
export function showUserModal(options = {}) {
    const user = state.session.user;
    const ownerDashboardLink = document.getElementById('owner-dashboard-link');

    // Get Effect UI Elements
    const effectSelect = document.getElementById('effect-select');
    const effectControlsContainer = document.getElementById('effect-controls-container');

    renderAccountLists();
    userModalOverlay.setAttribute('aria-labelledby', user.isAuthenticated ? 'account-title' : 'user-modal-title');
    const backToAccount = document.getElementById('signin-back-to-account');
    if (backToAccount) backToAccount.hidden = true;

    if (user.isAuthenticated) {
        renderProfileHeader();
        showAccountPage('home', { focus: false });
        signinView.style.display = 'none';
        profileView.style.display = 'block';
        updateBiometricManagementUI();
        loadProfile();
        import('./components/account/deletion.js').then(({ showRequestsRow }) => showRequestsRow()).catch(error => console.warn('[Auth]', error?.message));

        // Surface the Store Dashboard link for the store the user is currently
        // viewing whenever they have publish permission for it — not only for the
        // single store recorded on their OwnedStore field. This means every
        // publisher on a store sees that store's dashboard, and the link follows
        // the active store as the user moves between shops they can publish to.
        // Falls back to the user's owned-store dashboard when the active store
        // isn't one they can publish to (preserving the prior behavior).
        // Stores without an OwnerDashboardID open by store id instead (checked
        // against the publisher's sign-in), so a publisher always lands on the
        // dashboard of the store they're viewing rather than their owned store.
        let dashboardHref = null;
        const activeStore = state.stores.all.find(s => s.id === state.ui.activeShopId);
        if (activeStore && api.userHasPublishPermission()) {
            dashboardHref = activeStore.fields.OwnerDashboardID
                ? `/store-dashboard.html?id=${encodeURIComponent(activeStore.fields.OwnerDashboardID)}`
                : `/store-dashboard.html?storeId=${encodeURIComponent(activeStore.id)}`;
        } else if (user.isOwner && user.ownerDashboardId) {
            dashboardHref = `/store-dashboard.html?id=${encodeURIComponent(user.ownerDashboardId)}`;
        }

        if (dashboardHref) {
            ownerDashboardLink.href = dashboardHref;
            ownerDashboardLink.style.display = 'flex';
        } else {
            ownerDashboardLink.style.display = 'none';
        }

    } else {
        signinEmailInput.value = localStorage.getItem('lastSignInEmail') || '';
        signinView.style.display = 'block';
        profileView.style.display = 'none';
        ownerDashboardLink.style.display = 'none';

        // Refresh biometric section visibility when showing signin view
        // This ensures passkey login option appears if user has created one
        refreshBiometricSectionVisibility();

        // An email sign-in in progress: offer the code entry straight away.
        const pendingEmail = readPendingEmailSignIn();
        chooseSignInBy(options.section === 'phone' ? 'phone' : localStorage.getItem(SIGN_IN_BY_KEY) || 'email', { remember: false });
        showCodeForm(pendingEmail);
        if (!pendingEmail && readConfirmedNumber()) showNumberForm();
        if (pendingEmail && !emailWait) waitForEmailSignIn(pendingEmail, showSigninMessage);
    }

    // Populate Background Effects dropdown (only once)
    if (effectSelect && effectControlsContainer && effectSelect.childElementCount === 0) {
        log('Auth', 'Populating background effect tweaks for the first time.');
        effects.forEach((effect, index) => {
            const option = document.createElement('option');
            option.value = index;
            option.textContent = effect.name;
            effectSelect.appendChild(option);
        });

        // Add listener to the dropdown
        effectSelect.addEventListener('change', (e) => {
            const selectedEffect = effects[e.target.value];
            if (selectedEffect) {
                log('Auth', `User selected effect: ${selectedEffect.name}`);
                backgroundEngine.loadEffect(selectedEffect.plugin, effectControlsContainer);
            }
        });

        // Load the default effect
        if (effects.length > 0 && effects[0].plugin) {
            backgroundEngine.loadEffect(effects[0].plugin, effectControlsContainer);
        }
    }

    userModalOverlay.classList.add('active');
    userModalOverlay.style.display = 'flex';
    userModalOverlay.querySelector('.account-modal')?.focus?.();
    document.body.classList.add('modal-open');
    if (options.page && user.isAuthenticated) showAccountPage(options.page);
}

/** One page of the account window: 'home', or one opened from it. */
export function showAccountPage(name, { focus = true } = {}) {
    const pages = [...profileView.querySelectorAll('[data-account-page]')];
    const next = pages.find(page => page.dataset.accountPage === name);
    if (!next) return;
    const from = pages.find(page => !page.hidden)?.dataset.accountPage;
    const box = userModalOverlay.querySelector('.account-modal');
    // The window keeps its height, so it doesn't jump between pages.
    if (name === 'home') box.style.minHeight = '';
    else if (from === 'home' && box.offsetHeight) box.style.minHeight = `${box.offsetHeight}px`;
    pages.forEach(page => { page.hidden = page !== next; });
    box.scrollTop = 0;
    showAccountMessage('');
    if (name === 'profile') document.getElementById('edit-name-input').value = state.session.user.name || '';
    if (name === 'security') {
        import('./components/account/signInDetails.js').then(({ showSignInDetails }) => showSignInDetails()).catch(error => console.error('[Auth] Page not opened:', error));
    }
    if (name === 'privacy') {
        import('./components/account/privacy.js').then(({ showPrivacyPage }) => showPrivacyPage()).catch(error => {
            console.error('[Auth] Page not opened:', error);
            showAccountMessage('Your choices didn’t load. Check your connection and try again.', 'error');
        });
    }
    if (name === 'delete' || name === 'requests') {
        import('./components/account/deletion.js').then(pages => pages[name === 'delete' ? 'showDeletePage' : 'showRequestsPage']()).catch(error => {
            console.error('[Auth] Page not opened:', error);
            showAccountMessage('That didn’t open. Check your connection and try again.', 'error');
        });
    }
    // Back from a page, the keyboard is where it was.
    if (focus) (profileView.querySelector(`[data-account-page="${name}"] [data-account-open="${from}"]:not(.account-back)`) || next.querySelector('h4') || box).focus();
}

function hideUserModal() {
    userModalOverlay.classList.remove('active');
    setTimeout(() => {
        if (!userModalOverlay.classList.contains('active')) userModalOverlay.style.display = 'none';
    }, 300);
    document.body.classList.remove('modal-open');
}

const signInBy = () => signinForm.querySelector('[name="signin-by"]:checked')?.value || 'email';

/** Codes by 'email' or to a 'phone'. The choice is kept on this device. */
function chooseSignInBy(by, { remember = true } = {}) {
    by = by === 'phone' ? 'phone' : 'email';
    if (remember) localStorage.setItem(SIGN_IN_BY_KEY, by);
    signinForm.querySelector(`[name="signin-by"][value="${by}"]`).checked = true;
    signinForm.querySelectorAll('[data-by]').forEach(part => { part.hidden = part.dataset.by !== by; });
    document.getElementById('signin-send').textContent = by === 'phone' ? 'Text me a sign-in code' : 'Email me a sign-in code';
}

async function handleSignIn(e) {
    e.preventDefault();
    const by = signInBy();
    const input = by === 'phone' ? document.getElementById('signin-phone') : signinEmailInput;
    const to = input.value.trim();
    if (!to || !input.checkValidity()) {
        showSigninMessage(by === 'phone' ? 'Enter your mobile number with its area code.' : to ? 'Check the email address.' : 'Enter your email.');
        input.focus();
        return;
    }
    const button = document.getElementById('signin-send');
    button.disabled = true;
    try {
        await startSignIn({ [by]: to }, { onStatus: showSigninMessage, onSent: () => { input.value = ''; }, emojis: true });
    } catch (error) {
        console.error('[Auth] Sign-in error:', error);
        showSigninMessage(error.message || 'Unable to sign in. Please try again.');
    } finally {
        button.disabled = false;
    }
}

// ---- Signing in with a code (three emojis or six digits), or the link -------
//
// auth-start emails or texts a code; emails also carry a link. This tab then waits
// for either:
//   - the link to be opened (on any device): a real-time Pusher message signs
//     this tab in, and polling /api/auth-email backs that up, so a message
//     missed while the tab was in the background (e.g. while reading email on
//     a phone) no longer leaves the sign-in hanging; or
//   - the code to be entered in the sign-in window.
// The pending request is kept in localStorage, so a reloaded tab still finishes.
// The server decides between emojis and digits (`kind`); "Use numbers instead" is
// kept on the device. A confirmed number without an account asks for an email first
// (showNumberForm), and is attached once that is signed in.
const SIGN_IN_BY_KEY = 'wtf.signInBy';
const NUMBERS_KEY = 'wtf.signInNumbers';
const CONFIRMED_NUMBER_KEY = 'wtf.confirmedNumber';
const PENDING_EMAIL_KEY = 'wtf.pendingEmailSignIn';
const POLL_INTERVAL_MS = 3000;
let emailWait = null;

function readPendingEmailSignIn() {
    try {
        const pending = JSON.parse(localStorage.getItem(PENDING_EMAIL_KEY) || 'null');
        if (!pending?.channelId || !pending.pollKey || !(Date.parse(pending.expiresAt) > Date.now())) return null;
        return pending;
    } catch {
        return null;
    }
}

/** A number this device just confirmed, that no account signs in with: { proof, phone }, or null. */
function readConfirmedNumber() {
    try {
        const number = JSON.parse(localStorage.getItem(CONFIRMED_NUMBER_KEY) || 'null');
        return number?.proof && number.expiresAt > Date.now() ? number : null;
    } catch {
        return null;
    }
}
const forgetConfirmedNumber = () => localStorage.removeItem(CONFIRMED_NUMBER_KEY);

/** The number signs in to the account of the email they just signed in with. */
async function attachNumber(proof, token) {
    forgetConfirmedNumber();
    try {
        const response = await fetch('/api/sign-in-details', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ action: 'attach', proof }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error);
        return 'Next time you can sign in with your number too.';
    } catch (error) {
        return `You’re signed in, but your number wasn’t added. ${error.message || 'Add it under Sign-in & security.'}`;
    }
}

function clearPendingEmailSignIn() {
    localStorage.removeItem(PENDING_EMAIL_KEY);
}

function stopEmailWait() {
    const wait = emailWait;
    if (!wait) return;
    emailWait = null;
    clearInterval(wait.interval);
    document.removeEventListener('visibilitychange', wait.check);
    window.removeEventListener('focus', wait.check);
    window.removeEventListener('online', wait.check);
    try { wait.pusher?.unsubscribe(wait.channelName); wait.pusher?.disconnect(); } catch { /* already closed */ }
}

async function finishEmailSignIn(wait, payload) {
    if (!wait || wait.done || !(payload?.token || payload?.newNumber)) return;
    wait.done = true;
    stopEmailWait();
    clearPendingEmailSignIn();
    showCodeForm(null);
    if (payload.newNumber) {
        localStorage.setItem(CONFIRMED_NUMBER_KEY, JSON.stringify({ ...payload.newNumber, expiresAt: Date.now() + 29 * 60 * 1000 }));
        showNumberForm();
        showSigninMessage('', 'info');
        return;
    }
    const added = wait.attach ? await attachNumber(wait.attach, payload.token) : null;
    await _handleSuccessfulLogin(payload);
    if (added) showToast(added, 6000, 'info');
    wait.onStatus?.('Signed in.', 'success');
}

function waitForEmailSignIn(pending, onStatus = () => {}) {
    stopEmailWait();
    const wait = { ...pending, done: false, onStatus, channelName: `private-auth-${pending.channelId}` };
    emailWait = wait;

    try {
        wait.pusher = new Pusher('236f480714e5001590b5', { cluster: 'us3', authEndpoint: '/api/pusher-auth' });
        const channel = wait.pusher.subscribe(wait.channelName);
        channel.bind('auth-success', payload => finishEmailSignIn(wait, payload));
    } catch (error) {
        console.warn('[Auth] Real-time sign-in listener unavailable; polling only.', error?.message);
    }

    let checking = false;
    wait.check = async () => {
        if (wait.done || emailWait !== wait || checking) return;
        if (!(Date.parse(wait.expiresAt) > Date.now())) {
            stopEmailWait();
            clearPendingEmailSignIn();
            showCodeForm(null);
            onStatus('That sign-in code has expired. Ask for a new one.', 'error');
            return;
        }
        if (document.visibilityState === 'hidden') return;
        checking = true;
        try {
            const response = await fetch('/api/auth-email', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'status', channelId: wait.channelId, pollKey: wait.pollKey }),
            });
            const data = await response.json().catch(() => null);
            if (data?.status === 'confirmed') await finishEmailSignIn(wait, data);
            else if (['used', 'unknown', 'expired'].includes(data?.status)) {
                // Finished elsewhere (e.g. another tab of this browser) or gone.
                stopEmailWait();
                clearPendingEmailSignIn();
                showCodeForm(null);
                if (data.status === 'expired') onStatus('That sign-in code has expired. Ask for a new one.', 'error');
            }
        } catch { /* offline: try again on the next tick */ } finally {
            checking = false;
        }
    };
    wait.interval = setInterval(wait.check, POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', wait.check);
    window.addEventListener('focus', wait.check);
    window.addEventListener('online', wait.check);
}

// Core email sign-in, decoupled from the sign-in form so other surfaces (the
// checkout "create an account / sign in" option, the RSVP popup) can reuse it.
// Works for both new accounts (created on confirm) and existing users.
// @param {string} email
// @param {{ onStatus?: (msg: string, kind?: 'info'|'success'|'error') => void, onSent?: (pending: object) => void, storeId?: string, emojis?: boolean }} [opts]
//   `emojis` when what asks can show the picker (components/signInCode.js); otherwise the code is six digits.
export async function startEmailSignIn(email, opts = {}) {
    if (!email) throw new Error('Email is required.');
    return startSignIn({ email }, opts);
}

/** @param {{ email: string } | { phone: string }} to */
async function startSignIn({ email, phone }, opts = {}) {
    const onStatus = opts.onStatus || (() => {});
    const storeId = opts.storeId || state.ui.activeShopId || state.session.storeId || null;

    log('Auth', `Sign-in code by ${phone ? 'text' : 'email'}`);
    if (email) localStorage.setItem('lastSignInEmail', email);
    onStatus(phone ? 'Sending your text...' : 'Sending your sign-in email...', 'info');

    const response = await fetch('/api/auth-start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(phone ? { phone } : { email }), emojis: Boolean(opts.emojis) && localStorage.getItem(NUMBERS_KEY) !== '1', siteUrl: window.location.origin, storeId }),
    });
    const data = await response.json().catch(() => ({}));
    log('Auth', `auth-start response status: ${response.status}`);
    if (!response.ok) {
        throw new Error(data.error || 'Failed to send the sign-in code.');
    }

    const sender = data.sender || 'info@whatthefun.wtf';
    const pending = {
        ...(phone ? { phone, shownPhone: data.phone || phone, linked: Boolean(data.linked) } : { email, sender }),
        channelId: data.channelId,
        pollKey: data.pollKey,
        expiresAt: data.expiresAt || new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        kind: data.kind || 'digits',
        ...(data.emojis && { emojis: data.emojis }),
        picker: Boolean(opts.emojis),
        ...(opts.attach && { attach: opts.attach }),
    };
    if (pending.pollKey) {
        try { localStorage.setItem(PENDING_EMAIL_KEY, JSON.stringify(pending)); } catch { /* storage blocked */ }
    }
    // A page with the picker says where the code went above it.
    onStatus(phone ? 'Sent. It can take a minute.' : pending.picker ? `Sent from ${sender}. If it isn’t there in a minute, check spam or promotions.`
        : `We emailed a sign-in code and link to ${email} from ${sender}. Enter the code here, or open the link. Check spam or promotions if it doesn’t arrive shortly.`, 'success');
    if (opts.onSent) opts.onSent(pending);
    if (pending.pollKey) showCodeForm(pending);
    waitForEmailSignIn(pending, onStatus);
}

/** Another code for the same address; `numbers` changes what kind this device gets from now on. */
export async function resendSignInCode({ numbers, onStatus, onSent } = {}) {
    const pending = readPendingEmailSignIn();
    const email = pending?.email || localStorage.getItem('lastSignInEmail');
    if (!pending?.phone && !email) { showCodeForm(null); return; }
    if (numbers === true) localStorage.setItem(NUMBERS_KEY, '1');
    if (numbers === false) localStorage.removeItem(NUMBERS_KEY);
    await startSignIn(pending?.phone ? { phone: pending.phone } : { email }, { onStatus, onSent, emojis: true, attach: pending?.attach });
}
/** What "Use numbers instead" says for this code, or null when there is nothing to choose. */
export const otherCodeKind = pending => (pending.kind === 'emoji' ? { text: 'Use numbers instead', numbers: true }
    : localStorage.getItem(NUMBERS_KEY) === '1' && pending.kind === 'digits' ? { text: 'Use emojis instead', numbers: false } : null);

/** The email sign-in this device is waiting for, or null: { email }. */
export const pendingEmailSignIn = () => readPendingEmailSignIn();

/** Stop waiting for it, to use another address. */
export function cancelEmailSignIn() {
    stopEmailWait();
    clearPendingEmailSignIn();
    showCodeForm(null);
}

/** Sign in with the code. Resolves to {} when signed in, { newNumber } when the number needs an account, or { error, ended }; `ended` when a new code is needed. */
export async function confirmEmailCode(code) {
    const pending = readPendingEmailSignIn();
    if (!pending) {
        showCodeForm(null);
        return { error: 'That sign-in code has expired. Ask for a new one.', ended: true };
    }
    const entered = pending.kind === 'emoji' ? String(code || '') : String(code || '').replace(/\D/g, '');
    if (pending.kind !== 'emoji' && entered.length !== 6) return { error: `Enter the 6-digit code from the ${pending.phone ? 'text' : 'email'}.` };
    try {
        const response = await fetch('/api/auth-email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'code', channelId: pending.channelId, pollKey: pending.pollKey, code: entered }),
        });
        const data = await response.json().catch(() => null);
        if (response.ok && data?.status === 'ok') {
            const wait = emailWait && emailWait.channelId === pending.channelId ? emailWait : { ...pending, done: false };
            await finishEmailSignIn(wait, data);
            return data.newNumber ? { newNumber: true } : {};
        }
        const ended = Boolean(data?.status && data.status !== 'wrong');
        if (ended) cancelEmailSignIn();
        return { error: data?.error || 'That code didn’t work. Please try again.', ended };
    } catch {
        return { error: 'Couldn’t check the code. Check your connection and try again.' };
    }
}

async function submitEmailCode(code) {
    const submitBtn = document.querySelector('#signin-code-form button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    showSigninMessage('Checking your code…', 'info');
    codeEntry?.busy(true);
    const { error, ended, newNumber } = await confirmEmailCode(code);
    if (submitBtn) submitBtn.disabled = false;
    codeEntry?.busy(false);
    if (newNumber) return;
    if (!error) { showSigninMessage('Signed in.', 'success'); return; }
    showSigninMessage(error);
    if (ended) {
        if (readConfirmedNumber()) showNumberForm();
        return;
    }
    if (codeEntry) { codeEntry.wrong(); return; }
    const input = document.getElementById('signin-code');
    if (input) { input.select(); input.focus(); }
}

let codeEntry = null; // the emoji picker, while it shows

// Shows the code entry for a pending sign-in (or the first form when null).
function showCodeForm(pending) {
    const codeForm = document.getElementById('signin-code-form');
    if (!codeForm || !signinForm) return;
    document.getElementById('signin-number-form').hidden = true;
    codeForm.hidden = !pending;
    signinForm.hidden = !!pending;
    signinView.classList.toggle('is-code-step', !!pending);
    const picker = document.getElementById('signin-emojis');
    codeEntry = null;
    picker.replaceChildren();
    if (!pending) return;
    const emoji = pending.kind === 'emoji';
    const where = pending.phone ? `texted to ${pending.shownPhone}` : `emailed to ${pending.email}`;
    const link = pending.phone ? (pending.linked ? ', or open the link in that text' : '') : ', or open the link in that email';
    document.getElementById('signin-code-intro').textContent = `${emoji ? 'Pick the 3 emojis' : 'Enter the 6-digit code'} we ${where}${link}.`;
    picker.hidden = !emoji;
    document.getElementById('signin-digits').hidden = emoji;
    const other = pending.picker ? otherCodeKind(pending) : null;
    const kindButton = document.getElementById('signin-code-kind');
    kindButton.hidden = !other;
    if (other) kindButton.textContent = other.text;
    document.getElementById('signin-code-change').textContent = pending.phone ? 'Use a different number' : 'Use a different email';
    const open = () => userModalOverlay.classList.contains('active');
    if (emoji) {
        import('./components/signInCode.js').then(({ showCodeEntry }) => showCodeEntry(picker, pending, submitEmailCode)).then(entry => {
            if (readPendingEmailSignIn()?.channelId !== pending.channelId) return;
            codeEntry = entry;
        }).catch(error => {
            console.error('[Auth] Emoji picker not loaded:', error);
            showSigninMessage('The emojis didn’t load. Use the link in your email, or choose “Use numbers instead”.');
        });
        return;
    }
    const input = document.getElementById('signin-code');
    input.value = '';
    if (open()) setTimeout(() => input.focus(), 50);
}

// A number was confirmed, and no account signs in with it: ask for an email, or a name without one.
function showNumberForm(step = 'email') {
    const form = document.getElementById('signin-number-form');
    const number = readConfirmedNumber();
    if (!number) { showCodeForm(null); return; }
    showCodeForm(null);
    signinForm.hidden = true;
    form.hidden = false;
    signinView.classList.add('is-code-step');
    document.getElementById('signin-number-title').textContent = `${number.phone} is confirmed. One more thing.`;
    form.querySelectorAll('[data-step]').forEach(part => { part.hidden = part.dataset.step !== step; });
    if (userModalOverlay.classList.contains('active')) setTimeout(() => form.querySelector(`[data-step="${step}"] input`).focus(), 50);
}

async function submitNumberForm(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const number = readConfirmedNumber();
    if (!number) { showCodeForm(null); showSigninMessage('That took a while, so we need to check your number again.'); return; }
    const part = form.querySelector('[data-step]:not([hidden])');
    const input = part.querySelector('input');
    const button = part.querySelector('[type="submit"]');
    const value = input.value.trim();
    const byEmail = part.dataset.step === 'email';
    if (!value || !input.checkValidity()) { showSigninMessage(byEmail ? 'Enter your email.' : 'Enter a name.'); input.focus(); return; }
    button.disabled = true;
    try {
        if (byEmail) {
            await startSignIn({ email: value }, { onStatus: showSigninMessage, emojis: true, attach: number.proof });
            return;
        }
        showSigninMessage('Making your account…', 'info');
        const response = await fetch('/api/auth-email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'new-account', proof: number.proof, name: value }) });
        const data = await response.json().catch(() => null);
        if (response.status === 410) { forgetConfirmedNumber(); showCodeForm(null); }
        if (!response.ok || !data?.token) throw new Error(data?.error || 'Your account wasn’t made. Please try again.');
        forgetConfirmedNumber();
        showCodeForm(null);
        showSigninMessage('', 'info');
        await _handleSuccessfulLogin(data);
    } catch (error) {
        showSigninMessage(error.message || 'That didn’t work. Please try again.');
    } finally {
        button.disabled = false;
    }
}

// ---- Accounts on this device ----------------------------------------------

function accountRow(account, { onPick, onRemove }) {
    const li = document.createElement('li');
    li.className = 'account-row';
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'account-choice';
    const avatar = document.createElement('span');
    avatar.className = 'account-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    showProfileIcon(avatar, account.id, account.name || contactOf(account));
    const text = document.createElement('span');
    text.className = 'account-text';
    const name = document.createElement('span');
    name.className = 'account-name';
    name.textContent = account.name || contactOf(account);
    const email = document.createElement('span');
    email.className = 'account-email';
    email.textContent = contactOf(account);
    text.append(name, email);
    const status = document.createElement('span');
    status.className = `account-state${account.token ? '' : ' is-signed-out'}`;
    status.textContent = account.token ? 'Signed in' : 'Signed out';
    pick.append(avatar, text, status);
    pick.setAttribute('aria-label', `${account.token ? 'Switch to' : 'Sign in as'} ${account.name || contactOf(account)} (${contactOf(account)})`);
    pick.addEventListener('click', () => onPick(account));
    li.append(pick);
    if (onRemove) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'account-remove';
        remove.textContent = '×';
        remove.title = 'Remove from this device';
        remove.setAttribute('aria-label', `Remove ${account.email || account.name} from this device`);
        remove.addEventListener('click', () => onRemove(account));
        li.append(remove);
    }
    return li;
}

function switchToAccount(account) {
    if (!account?.token) return;
    log('Auth', 'Switching account');
    localStorage.setItem('jwt', account.token);
    if (account.email) localStorage.setItem('lastSignInEmail', account.email);
    window.location.reload();
}

function pickSignedOutAccount(account) {
    chooseSignInBy(account.email ? 'email' : 'phone', { remember: false });
    if (!account.email) { // only the last digits of the number are kept here
        showCodeForm(null);
        document.getElementById('signin-phone').focus();
        showSigninMessage(`Enter the number you sign in with${account.phone ? `, ${account.phone}` : ''}.`, 'info');
        return;
    }
    signinEmailInput.value = account.email;
    localStorage.setItem('lastSignInEmail', account.email);
    showCodeForm(null);
    signinForm.hidden = false;
    signinEmailInput.focus();
    const biometricVisible = document.getElementById('biometric-auth-section')?.style.display === 'block';
    showSigninMessage(`Send a sign-in code to ${account.email}${biometricVisible ? ', or use the passkey button' : ''}.`, 'info');
}

function renderAccountLists() {
    const currentId = state.session.user.isAuthenticated ? state.session.user.id : null;
    const accounts = readAccounts();
    const forget = account => {
        if (!confirm(`Remove ${account.email || account.name} from this device? You can sign in again any time.`)) return;
        removeAccount(account.id);
        renderAccountLists();
    };

    const picker = document.getElementById('account-picker');
    const pickerList = document.getElementById('account-picker-list');
    if (picker && pickerList) {
        const others = accounts.filter(a => a.id !== currentId);
        pickerList.replaceChildren(...others.map(account => accountRow(account, {
            onPick: account.token ? switchToAccount : pickSignedOutAccount,
            onRemove: forget,
        })));
        picker.hidden = others.length === 0;
        if (!currentId) document.getElementById('user-modal-title').textContent = others.length ? 'Welcome back' : 'Sign in or sign up';
    }

    const switcherList = document.getElementById('account-switcher-list');
    if (switcherList) {
        switcherList.replaceChildren(...accounts.filter(a => a.id !== currentId).map(account => accountRow(account, {
            onPick: account.token ? switchToAccount : startAddAccount,
            onRemove: forget,
        })));
    }
}

// Shows the sign-in view while staying signed in; a successful sign-in to a
// different account then switches to it (see _handleSuccessfulLogin).
function startAddAccount(account = null) {
    userModalOverlay.setAttribute('aria-labelledby', 'user-modal-title');
    signinView.style.display = 'block';
    profileView.style.display = 'none';
    const back = document.getElementById('signin-back-to-account');
    if (back) back.hidden = false;
    renderAccountLists();
    refreshBiometricSectionVisibility();
    const pending = readPendingEmailSignIn();
    showCodeForm(pending);
    chooseSignInBy(localStorage.getItem(SIGN_IN_BY_KEY), { remember: false });
    if (account?.id) pickSignedOutAccount(account);
    else if (!pending) {
        signinEmailInput.value = '';
        showSigninMessage('Sign in with another account. You’ll stay signed in to this one too.', 'info');
        (signInBy() === 'phone' ? document.getElementById('signin-phone') : signinEmailInput).focus();
    }
}

// Generate a client-side channel id for a magic-link sign-in attempt. Matches
// the 24-hex-char format auth-start uses server-side, so the same Magic Links /
// auth-confirm / Pusher flow applies. Used when the sign-in link is delivered
// inside another email (e.g. the checkout confirmation) rather than by auth-start.
export function generateAuthChannelId() {
    const bytes = new Uint8Array(12);
    (window.crypto || window.msCrypto).getRandomValues(bytes);
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

// Subscribe THIS tab to a magic-link sign-in channel and complete login here when
// the emailed confirmation link is clicked. Mirrors startEmailSignIn's listener
// but sends no email of its own — the caller has arranged for the sign-in link to
// be delivered inside another email (the checkout confirmation / receipt). The
// 15-minute window matches the token's server-side expiry.
export function listenForEmailSignIn(channelId, opts = {}) {
    if (!channelId) return;
    const onStatus = opts.onStatus || (() => {});
    const pusher = new Pusher('236f480714e5001590b5', {
        cluster: 'us3',
        authEndpoint: '/api/pusher-auth'
    });
    const channelName = `private-auth-${channelId}`;
    const channel = pusher.subscribe(channelName);
    const loginTimeout = setTimeout(() => {
        channel.unbind('auth-success');
        pusher.unsubscribe(channelName);
    }, 15 * 60 * 1000);
    channel.bind('pusher:subscription_succeeded', () => {
        log('Auth', `Listening for emailed sign-in on channel: ${channelName}`);
        channel.bind('auth-success', async (payload) => {
            clearTimeout(loginTimeout);
            pusher.unsubscribe(channelName);
            await _handleSuccessfulLogin(payload);
            onStatus('Signed in.', 'success');
        });
    });
}

// ---- My account: name and email updates ------------------------------------

function showAccountMessage(text, kind = 'success') {
    accountMessage.textContent = text;
    accountMessage.style.color = kind === 'error' ? 'var(--store-bad-ink, var(--store-bad, var(--dk-t-b02a37, #b02a37)))' : 'var(--dk-t-1e7e34, #1e7e34)';
}

/** An email or number was added (components/account/signInDetails.js). A new email comes with a new token. */
export function applySignInDetails({ email, phone, token }) {
    const current = state.session.user;
    setState({ session: { ...state.session, user: { ...current, email: email || current.email, signInPhone: phone || undefined } } });
    if (token) localStorage.setItem('jwt', token);
    rememberAccount({ id: current.id, email: email || current.email, phone, name: current.name, token: localStorage.getItem('jwt') });
    renderProfileHeader();
    updateBiometricManagementUI();
}

function renderProfileHeader() {
    const { id, name, email, signInPhone } = state.session.user;
    const shownName = name || email || '';
    profileNameEl.textContent = shownName;
    profileEmailEl.textContent = email || signInPhone || readAccounts().find(account => account.id === id)?.phone || '';
    for (const id of ['profile-avatar', 'profile-avatar-large']) showProfileIcon(document.getElementById(id), state.session.user.id, shownName);
    renderPhotoButtons();
}

function renderPhotoButtons() {
    const hasPhoto = Boolean(profilePhotoUrl(state.session.user.id));
    document.getElementById('profile-photo-btn').textContent = hasPhoto ? 'Change photo' : 'Add photo';
    document.getElementById('profile-photo-remove').hidden = !hasPhoto;
}

// `run` gets the account and its token, so an answer that arrives after switching
// accounts still belongs to the account that asked.
async function updatePhoto(run, doneText) {
    const buttons = [document.getElementById('profile-photo-btn'), document.getElementById('profile-photo-remove')];
    const { id } = state.session.user;
    buttons.forEach(button => { button.disabled = true; });
    showAccountMessage('Saving…');
    try {
        await run(id, localStorage.getItem('jwt'));
        if (state.session.user.id === id) showAccountMessage(doneText);
    } catch (error) {
        if (state.session.user.id === id) showAccountMessage(error.message, 'error');
    } finally {
        buttons.forEach(button => { button.disabled = false; });
        buttons[0].focus();
    }
}

// `frequency` is null for someone who has never chosen: they get the daily summary,
// and the row asks them to pick.
async function requestProfile(changes) {
    const userId = state.session.user.id;
    const response = await fetch(`/api/update-user-prefs${changes ? '' : '?action=get-profile'}`, {
        method: changes ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('jwt')}` },
        ...(changes && { body: JSON.stringify({ action: 'update-prefs', ...changes }) })
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) throw new Error('Please sign out and sign in again.');
    if (!response.ok || !data.user) throw new Error(data.error || 'Something went wrong. Please try again.');
    // Signed out or switched accounts while waiting: this answer is not for them.
    if (state.session.user.id !== userId) return null;
    if (data.user.deleted) {
        handleSignOut();
        removeAccount(userId);
        showToast('This account was deleted, so you’re signed out.', 6000, 'info');
        return null;
    }
    applyProfile(data);
    return data.user;
}

function applyProfile({ user, token }) {
    const current = state.session.user;
    const renamed = user.name && user.name !== current.name;
    setState({ session: { ...state.session, user: { ...current, ...user } } });
    // The sign-in token carries the name, so it is replaced along with it.
    if (token) {
        localStorage.setItem('jwt', token);
        rememberAccount({ id: current.id, email: current.email, phone: current.signInPhone, name: user.name, token });
    }
    if (!renamed) return;
    if (state.session.userProfiles?.has?.(current.id)) state.session.userProfiles.set(current.id, user.name);
    renderProfileHeader();
    updateUserProfileIcon();
    document.dispatchEvent(new CustomEvent('userProfileChanged'));
}

// The name may have been changed on another device.
const loadProfile = () => requestProfile().catch(error => console.error('[Auth] Could not load the account settings:', error.message));

async function saveName(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('[type="submit"]');
    const name = document.getElementById('edit-name-input').value.trim();
    if (!name) { showAccountMessage('Please enter a name.', 'error'); return; }
    if (name !== state.session.user.name) {
        button.disabled = true;
        showAccountMessage('Saving…');
        try {
            if (!await requestProfile({ name })) return;
            showAccountMessage('Name saved.');
        } catch (error) {
            showAccountMessage(error.message, 'error');
            return;
        } finally {
            button.disabled = false;
            if (document.activeElement === document.body) button.focus(); // disabled, it lost the keyboard
        }
    }
}

export function handleSignOut() {
    log('Auth', 'User signed out.');
    if (state.session.user.id) signOutAccount(state.session.user.id);
    localStorage.removeItem('jwt');
    forgetCurrentPlan(); // The next person on this device shouldn't land in this plan
    localStorage.removeItem('tempLikes'); // Clear any temporary likes on sign out
    localStorage.removeItem('tempRsvps'); // Clear any pending guest RSVPs on sign out
    // Forget the Google (Netlify Identity) session as well, so the next sign-in starts clean.
    localStorage.removeItem('gotrue.user');
    try { if (typeof netlifyIdentity !== 'undefined' && netlifyIdentity.currentUser()) netlifyIdentity.logout(); } catch (e) { /* not loaded */ }

    // Reset user state, including clearing likedItemIds
    setState({
        session: {
            ...state.session,
            user: {
                isAuthenticated: false,
                id: null,
                name: '',
                email: '',
                amountReceived: 0,
                paymentHistory: [],
                rsvps: new Set(),
                isOwner: false,
                ownerDashboardId: null,
                likedItemIds: new Set(),
                manualFavoriteRecords: new Map()
            }
        }
    });

    updateUserProfileIcon();

    // Switch modal to signin view so biometric option can be refreshed
    signinView.style.display = 'block';
    profileView.style.display = 'none';
    signinEmailInput.value = localStorage.getItem('lastSignInEmail') || '';

    // Refresh biometric section visibility so passkey login remains available after sign-out
    refreshBiometricSectionVisibility();

    hideUserModal();

    // Dispatch event so main.js can update plans dropdown and re-filter
    document.dispatchEvent(new CustomEvent('userLoggedOut'));
}

const MAX_ICON_NAME = 9; // letters of a first name that fit in the header

export function updateUserProfileIcon() {
    if (state.session.user.isAuthenticated && state.session.user.name) {
        userProfileButton.classList.add('signed-in');
        const { id, name } = state.session.user;
        const firstName = firstNameOf(name);
        const photo = profilePhotoUrl(id);
        const part = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text });
        // Their picture, or their first name where it fits, or their initials.
        const showsName = !photo && [...firstName].length <= MAX_ICON_NAME;
        userProfileButton.classList.toggle('shows-name', showsName);
        userProfileButton.classList.toggle('shows-photo', Boolean(photo));
        if (photo) userProfileButton.replaceChildren(Object.assign(part('img', 'profile-photo', ''), { src: photo, alt: '' }));
        else userProfileButton.replaceChildren(...(showsName ? [part('span', 'user-icon-name', firstName)] : []), part('span', 'user-icon-initials', initialsOf(name)));
        userProfileButton.title = `Logged in as ${state.session.user.name}`;
    } else {
        userProfileButton.classList.remove('signed-in', 'shows-name', 'shows-photo');
        userProfileButton.innerHTML = '&#128100;';
        userProfileButton.title = 'Sign In / My Account';
    }

    const mySessionsHeaderBtn = document.getElementById('menu-sessions-btn');

    if (mySessionsHeaderBtn) {
        mySessionsHeaderBtn.style.display = state.session.user.isAuthenticated ? 'flex' : 'none';
    }
}

export function setupAuthEventListeners() {
    userProfileButton.addEventListener('click', showUserModal);

    // Track the account already signed in (from before accounts were listed).
    const currentToken = localStorage.getItem('jwt');
    if (currentToken) rememberTokenAccount(currentToken);

    const codeForm = document.getElementById('signin-code-form');
    const codeInput = document.getElementById('signin-code');
    codeForm?.addEventListener('submit', event => { event.preventDefault(); submitEmailCode(codeInput?.value); });
    codeInput?.addEventListener('input', () => {
        const digits = codeInput.value.replace(/\D/g, '').slice(0, 6);
        if (codeInput.value !== digits) codeInput.value = digits;
        if (digits.length === 6) submitEmailCode(digits);
    });
    const resend = numbers => resendSignInCode({ numbers, onStatus: showSigninMessage }).catch(error => showSigninMessage(error.message || 'Unable to send a new code. Please try again.'));
    document.getElementById('signin-code-resend')?.addEventListener('click', () => resend());
    document.getElementById('signin-code-kind')?.addEventListener('click', () => {
        const other = otherCodeKind(readPendingEmailSignIn() || { kind: 'emoji' });
        resend(other ? other.numbers : undefined);
    });
    document.getElementById('signin-code-change')?.addEventListener('click', () => {
        const pending = readPendingEmailSignIn();
        cancelEmailSignIn();
        showSigninMessage('', 'info');
        if (pending?.attach && readConfirmedNumber()) { showNumberForm(); return; }
        chooseSignInBy(pending?.phone ? 'phone' : 'email', { remember: false });
        (pending?.phone ? document.getElementById('signin-phone') : signinEmailInput).focus();
    });
    signinForm.querySelectorAll('[name="signin-by"]').forEach(choice => choice.addEventListener('change', () => { chooseSignInBy(choice.value); showSigninMessage('', 'info'); }));
    const numberForm = document.getElementById('signin-number-form');
    numberForm.addEventListener('submit', submitNumberForm);
    numberForm.addEventListener('click', event => {
        const go = event.target.closest('[data-go]')?.dataset.go;
        if (!go) return;
        showSigninMessage('', 'info');
        if (go !== 'back') { showNumberForm(go); return; }
        forgetConfirmedNumber();
        showCodeForm(null);
        chooseSignInBy('phone', { remember: false });
        document.getElementById('signin-phone').focus();
    });
    document.getElementById('add-account-btn')?.addEventListener('click', () => startAddAccount());
    document.getElementById('signin-back-to-account')?.addEventListener('click', () => showUserModal());

    // A tab reloaded while waiting for a sign-in email still finishes signing in.
    const resumePending = readPendingEmailSignIn();
    if (resumePending) waitForEmailSignIn(resumePending, showSigninMessage);

    userModalCloseBtn.addEventListener('click', hideUserModal);
    signinForm.addEventListener('submit', handleSignIn);
    signoutBtn.addEventListener('click', handleSignOut);
    const photoInput = document.getElementById('profile-photo-input');
    ['profile-photo-btn', 'profile-avatar-large'].forEach(id => document.getElementById(id)?.addEventListener('click', () => {
        if (!document.getElementById('profile-photo-btn').disabled) photoInput.click();
    }));
    photoInput?.addEventListener('change', () => {
        const [file] = photoInput.files;
        photoInput.value = ''; // so the same picture can be chosen again
        if (file) updatePhoto((id, token) => saveProfilePhoto(id, token, file), 'Photo saved.');
    });
    document.getElementById('profile-photo-remove')?.addEventListener('click', () => updatePhoto(removeProfilePhoto, 'Photo removed.'));
    document.addEventListener('profile-photo-changed', ({ detail }) => {
        if (!state.session.user.isAuthenticated || detail.id !== state.session.user.id) return;
        updateUserProfileIcon();
        renderPhotoButtons();
    });
    document.getElementById('edit-name-form')?.addEventListener('submit', saveName);
    profileView.addEventListener('click', event => {
        const opener = event.target.closest('[data-account-open]');
        if (opener) showAccountPage(opener.dataset.accountOpen);
    });
    document.getElementById('account-plans-btn')?.addEventListener('click', () => {
        hideUserModal();
        import('./components/wtfPlansPanel.js').then(({ showWtfPlansPanel }) => showWtfPlansPanel()).catch(error => console.error('Could not open My Plans:', error));
    });
    // The background panel opens beside the page, so get out of its way.
    document.getElementById('bg-settings-trigger')?.addEventListener('click', hideUserModal);
    userModalOverlay.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        // Back a page first, then out of the window.
        const back = state.session.user.isAuthenticated && profileView.style.display !== 'none' && profileView.querySelector('[data-account-page]:not([hidden]) > .account-back');
        if (back) showAccountPage(back.dataset.accountOpen);
        else hideUserModal();
    });
    userModalOverlay.addEventListener('click', (e) => {
        if (e.target === userModalOverlay) {
            hideUserModal();
        }
    });

    // Copy Console Log button (subtle global button, available to all users)
    const copyConsoleBtn = document.getElementById('copy-console-btn');
    const copyConsoleMsg = document.getElementById('copy-console-message');
    if (copyConsoleBtn) {
        copyConsoleBtn.addEventListener('click', async () => {
            const buffer = window.__consoleBuffer || [];
            if (buffer.length === 0) {
                if (copyConsoleMsg) {
                    copyConsoleMsg.textContent = 'No output yet';
                    copyConsoleMsg.classList.add('visible');
                    setTimeout(() => copyConsoleMsg.classList.remove('visible'), 2000);
                }
                return;
            }
            const text = buffer.join('\n');
            try {
                await navigator.clipboard.writeText(text);
                if (copyConsoleMsg) {
                    copyConsoleMsg.textContent = `Copied ${buffer.length} lines`;
                    copyConsoleMsg.style.color = 'var(--dk-t-28a745, #28a745)';
                    copyConsoleMsg.classList.add('visible');
                    setTimeout(() => copyConsoleMsg.classList.remove('visible'), 2000);
                }
                log('Auth', `Console log copied: ${buffer.length} lines`);
            } catch (err) {
                // Fallback for browsers/contexts where clipboard API fails
                try {
                    const textarea = document.createElement('textarea');
                    textarea.value = text;
                    textarea.style.position = 'fixed';
                    textarea.style.opacity = '0';
                    document.body.appendChild(textarea);
                    textarea.select();
                    document.execCommand('copy');
                    document.body.removeChild(textarea);
                    if (copyConsoleMsg) {
                        copyConsoleMsg.textContent = `Copied ${buffer.length} lines`;
                        copyConsoleMsg.style.color = 'var(--dk-t-28a745, #28a745)';
                        copyConsoleMsg.classList.add('visible');
                        setTimeout(() => copyConsoleMsg.classList.remove('visible'), 2000);
                    }
                } catch (fallbackErr) {
                    if (copyConsoleMsg) {
                        copyConsoleMsg.textContent = 'Copy failed';
                        copyConsoleMsg.style.color = 'var(--dk-t-dc3545, #dc3545)';
                        copyConsoleMsg.classList.add('visible');
                        setTimeout(() => copyConsoleMsg.classList.remove('visible'), 2000);
                    }
                }
            }
        });
    }

    // Listen for sign-in requests from other components (e.g., forum panel, invite system)
    document.addEventListener('requestSignIn', () => {
        showUserModal();
    });

    // Google sign-in (Netlify Identity)
    setupGoogleSignIn();
}


// ============================================
// GOOGLE SIGN-IN (Netlify Identity)
// ============================================
//
// Flow: the button sends the browser to this site's own /.netlify/identity/authorize
// endpoint → Google → back to this site with #access_token. The Identity widget reads
// that token, and /api/auth-social exchanges it for the app's own sign-in token (same
// account as email sign-in, matched by email). Afterwards the visitor returns to the
// page they started from.
//
// Every site address (custom domain, netlify.app, deploy previews) uses its own
// Identity endpoint, so Google always hands the visitor back to the address they
// started on and the sign-in is stored there.

const SSO_RETURN_KEY = 'wtf.ssoReturn';
const SSO_RETURN_MAX_AGE_MS = 30 * 60 * 1000;
let googleLoginHandled = false;

function showSigninMessage(text, kind = 'error') {
    if (!signinMessage) return;
    signinMessage.textContent = text;
    signinMessage.style.color = kind === 'error' ? 'var(--dk-t-dc3545, #dc3545)' : (kind === 'success' ? 'var(--dk-t-28a745, #28a745)' : 'var(--dk-t-555555, #555)');
}

function readSsoReturn() {
    try {
        const saved = JSON.parse(localStorage.getItem(SSO_RETURN_KEY) || 'null');
        if (!saved || Date.now() - saved.at > SSO_RETURN_MAX_AGE_MS) return null;
        const url = new URL(saved.url);
        return url.origin === window.location.origin ? saved : null;
    } catch {
        return null;
    }
}

function friendlySsoError(description = '') {
    const text = String(description).toLowerCase();
    if (text.includes('access_denied') || text.includes('denied') || text.includes('cancel')) {
        return 'Google sign-in was cancelled. You can try again or use your email instead.';
    }
    if (text.includes('webhook')) return 'Google sign-in hit a temporary server issue. Please try again.';
    if (text.includes('signup') && text.includes('disabled')) return 'New accounts can’t be created with Google right now. Please use your email instead.';
    return 'Google sign-in didn’t finish. Please try again, or use your email instead.';
}

function setGoogleButtonBusy(busy) {
    const btn = document.getElementById('google-sso-btn');
    if (!btn) return;
    btn.disabled = busy;
    btn.setAttribute('aria-busy', String(busy));
    const label = btn.querySelector('.sso-btn-label');
    if (label) label.textContent = busy ? 'Connecting to Google…' : 'Continue with Google';
}

// "or" separates the one-tap options from the email form when any are showing.
function updateSigninDivider() {
    const divider = document.getElementById('signin-divider');
    const email = document.getElementById('email-auth-section');
    if (!divider || !email) return;
    const google = document.getElementById('google-sso-btn');
    const passkey = document.getElementById('biometric-auth-section');
    const passkeyFirst = passkey?.style.display === 'block' && Boolean(passkey.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING);
    divider.hidden = !(passkeyFirst || (google && google.style.display !== 'none'));
}

function setupGoogleSignIn() {
    const btn = document.getElementById('google-sso-btn');

    // Google sign-in is paused until the site has its own Google app (the popup
    // currently names Netlify instead of whatthefun.wtf). Flip to true to show it again.
    const GOOGLE_SIGN_IN_ENABLED = false;
    if (!GOOGLE_SIGN_IN_ENABLED) {
        if (btn) btn.style.display = 'none';
    }

    // Show the button only when Google is switched on in Identity for this site.
    if (GOOGLE_SIGN_IN_ENABLED) fetch('/.netlify/identity/settings', { cache: 'no-store' })
        .then(res => (res.ok ? res.json() : null))
        .then(settings => {
            const enabled = !!settings?.external?.google;
            if (btn) btn.style.display = enabled ? '' : 'none';
            updateSigninDivider();
        })
        .catch(() => { /* Identity unreachable: keep Google hidden; email sign-in still works */ });

    if (btn && !btn.dataset.ssoBound) {
        btn.dataset.ssoBound = 'true';
        btn.addEventListener('click', () => {
            log('Auth', 'Google sign-in started');
            setGoogleButtonBusy(true);
            showSigninMessage('', 'info');
            try {
                localStorage.setItem(SSO_RETURN_KEY, JSON.stringify({
                    url: window.location.href.split('#')[0],
                    sessionId: state.session?.id || null,
                    at: Date.now()
                }));
            } catch { /* storage full or blocked: the visitor just lands on the home page */ }
            window.location.href = `${window.location.origin}/.netlify/identity/authorize?provider=google`;
        });
    }

    // Returning from Google with an error (e.g. the visitor cancelled).
    if (window._oauthError) {
        console.warn('[Google-SSO] Sign-in returned an error:', window._oauthError.type);
        showSigninMessage(friendlySsoError(`${window._oauthError.type} ${window._oauthError.description}`));
        localStorage.removeItem(SSO_RETURN_KEY);
        delete window._oauthError;
        showUserModal();
    }

    // Returning from Google with a token: let the Identity widget read it.
    if (window.location.hash.includes('access_token=')) {
        const start = () => {
            if (typeof netlifyIdentity !== 'undefined') initializeNetlifyIdentity();
            else showSigninMessage('Google sign-in couldn’t finish loading. Please try again.');
        };
        if (typeof netlifyIdentity !== 'undefined') start();
        else if (typeof window.loadNetlifyIdentity === 'function') window.loadNetlifyIdentity().then(start).catch(start);
        else start();
    }
}

function initializeNetlifyIdentity() {
    if (window._wtfIdentityInitialized) return;
    window._wtfIdentityInitialized = true;
    log('Auth', 'Initializing Netlify Identity for the Google sign-in callback');

    // Register handlers before init, so the callback's login event is never missed.
    netlifyIdentity.on('login', (user) => completeGoogleSignIn(user));
    netlifyIdentity.on('error', (error) => {
        console.error('[Google-SSO] Identity error:', error?.message || error);
        localStorage.removeItem(SSO_RETURN_KEY);
        showSigninMessage(friendlySsoError(error?.message || ''));
        showUserModal();
    });

    const cameBackWithToken = window.location.hash.includes('access_token=');
    try {
        // Same-origin Identity endpoint (the widget's default).
        netlifyIdentity.init({ locale: 'en' });
        // We use our own sign-in UI; never show the widget's modal.
        netlifyIdentity.close();
        // If the widget processed the token before our listener was attached, finish here.
        if (cameBackWithToken) {
            setTimeout(() => {
                const current = netlifyIdentity.currentUser();
                if (current && !googleLoginHandled) completeGoogleSignIn(current);
            }, 4000);
        }
    } catch (initError) {
        console.error('[Google-SSO] Could not start Identity:', initError);
        showSigninMessage('Google sign-in couldn’t finish. Please try again.');
    }
}

async function completeGoogleSignIn(user) {
    if (googleLoginHandled) return;
    googleLoginHandled = true;
    const clearHash = () => {
        if (window.location.hash.includes('access_token=')) {
            window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
        }
    };
    try {
        const identityToken = user?.token?.access_token;
        if (!identityToken) throw new Error('missing token');

        const response = await fetch('/api/auth-social', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${identityToken}` }
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload?.token) {
            console.error('[Google-SSO] auth-social failed:', response.status, payload?.error);
            throw new Error(payload?.error || `auth-social ${response.status}`);
        }

        clearHash();
        const ret = readSsoReturn();
        localStorage.removeItem(SSO_RETURN_KEY);
        // Signing in shouldn't adopt whatever empty plan the landing page opened;
        // the plan the visitor came from is joined when we take them back to it.
        const returningElsewhere = ret && ret.url !== window.location.href.split('#')[0];
        await _handleSuccessfulLogin(payload, { associateSession: !returningElsewhere });
        try { netlifyIdentity.close(); } catch { /* widget already closed */ }
        log('Auth', 'Google sign-in complete');

        if (returningElsewhere) {
            if (ret.sessionId) {
                try { await api.associateSessionWithUser(ret.sessionId, payload.user.id); } catch { /* joined on load anyway */ }
            }
            window.location.replace(ret.url);
            return;
        }
        showToast(`Signed in as ${payload.user?.name || payload.user?.email || 'you'}`, 2500, 'success');
    } catch (error) {
        console.error('[Google-SSO] Sign-in could not be completed:', error.message);
        googleLoginHandled = false;
        clearHash();
        localStorage.removeItem(SSO_RETURN_KEY);
        try { netlifyIdentity.logout(); } catch { /* nothing to clear */ }
        showSigninMessage('We couldn’t finish signing you in with Google. Please try again, or use your email instead.');
        showUserModal();
    } finally {
        setGoogleButtonBusy(false);
    }
}

// ============================================
// WEBAUTHN / BIOMETRIC AUTHENTICATION
// ============================================

// Check if WebAuthn is available on this device
function isWebAuthnAvailable() {
    return window.PublicKeyCredential !== undefined &&
           typeof window.PublicKeyCredential === 'function';
}

// Check if platform authenticator (Face ID, Touch ID, etc.) is available
async function isPlatformAuthenticatorAvailable() {
    if (!isWebAuthnAvailable()) return false;
    try {
        return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    } catch (e) {
        console.warn('[WebAuthn] Platform authenticator check failed:', e);
        return false;
    }
}

// Check if this user has a passkey stored (by checking localStorage marker)
function hasStoredPasskey(email) {
    const passkeys = JSON.parse(localStorage.getItem('passkeyEmails') || '[]');
    return passkeys.includes(email);
}

// Passkeys belong to one site address. On the live site (whatthefun.wtf) every
// passkey made there works across releases, so the option is always offered when
// the device supports it — no per-browser marker needed. Preview and release
// addresses are separate sites to the browser; there the option only shows once
// a passkey has been set up on that address.
function isLiveSite() {
    return window.location.hostname === 'whatthefun.wtf';
}

async function shouldOfferPasskeySignIn() {
    if (!isWebAuthnAvailable() || !(await isPlatformAuthenticatorAvailable())) return false;
    return isLiveSite() || hasAnyStoredPasskey();
}

// Check if ANY passkey is stored locally (for showing biometric option at app load)
function hasAnyStoredPasskey() {
    const passkeys = JSON.parse(localStorage.getItem('passkeyEmails') || '[]');
    return passkeys.length > 0;
}

// Mark that a user has set up a passkey
function markPasskeySetup(email) {
    const passkeys = JSON.parse(localStorage.getItem('passkeyEmails') || '[]');
    if (!passkeys.includes(email)) {
        passkeys.push(email);
        localStorage.setItem('passkeyEmails', JSON.stringify(passkeys));
    }
}

// Convert base64url string to ArrayBuffer
function base64urlToArrayBuffer(base64url) {
    const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
    const padding = '='.repeat((4 - base64.length % 4) % 4);
    const binary = atob(base64 + padding);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
}

// Convert ArrayBuffer to base64url string
function arrayBufferToBase64url(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    const base64 = btoa(binary);
    return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

// Register a new passkey (biometric credential)
async function registerPasskey(email) {
    console.log('[WebAuthn] ========== PASSKEY REGISTRATION START ==========');
    console.log('[WebAuthn] Registering passkey for email:', email);
    console.log('[WebAuthn] Browser/Platform:', navigator.userAgent);

    const messageEl = accountMessage;

    try {
        // Get registration options from server
        if (messageEl) {
            messageEl.textContent = 'Setting up…';
            messageEl.style.color = 'var(--dk-t-333333, #333)';
        }

        console.log('[WebAuthn] Requesting registration options from server...');
        const optionsRes = await fetch('/api/auth-webauthn-register-options', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('jwt')}` },
            body: '{}'
        });

        console.log('[WebAuthn] Server response status:', optionsRes.status);

        if (!optionsRes.ok) {
            const errorData = await optionsRes.json();
            console.error('[WebAuthn] Server error response:', errorData);
            throw new Error(errorData.error || 'Failed to get registration options');
        }

        const { options, userId } = await optionsRes.json();
        console.log('[WebAuthn] Received registration options for user:', userId);
        console.log('[WebAuthn] RP ID:', options.rp?.id);
        console.log('[WebAuthn] Challenge received:', options.challenge ? 'Yes' : 'No');

        // Convert challenge and user.id from base64url to ArrayBuffer
        options.challenge = base64urlToArrayBuffer(options.challenge);
        options.user.id = base64urlToArrayBuffer(options.user.id);

        // Convert excludeCredentials if present
        if (options.excludeCredentials) {
            options.excludeCredentials = options.excludeCredentials.map(cred => ({
                ...cred,
                id: base64urlToArrayBuffer(cred.id)
            }));
            console.log('[WebAuthn] Excluding', options.excludeCredentials.length, 'existing credentials');
        }

        if (messageEl) {
            messageEl.textContent = 'Please authenticate with your device...';
        }

        // Create the credential
        console.log('[WebAuthn] Invoking navigator.credentials.create()...');
        const credential = await navigator.credentials.create({
            publicKey: options
        });

        console.log('[WebAuthn] Credential created successfully');
        console.log('[WebAuthn] Credential ID:', credential.id);
        console.log('[WebAuthn] Credential type:', credential.type);

        // Prepare the credential for sending to server
        const credentialForServer = {
            id: credential.id,
            rawId: arrayBufferToBase64url(credential.rawId),
            type: credential.type,
            response: {
                clientDataJSON: arrayBufferToBase64url(credential.response.clientDataJSON),
                attestationObject: arrayBufferToBase64url(credential.response.attestationObject)
            },
            transports: credential.response.getTransports ? credential.response.getTransports() : ['internal'],
            deviceName: getDeviceName()
        };

        console.log('[WebAuthn] Transports:', credentialForServer.transports);
        console.log('[WebAuthn] Device name:', credentialForServer.deviceName);

        // Verify and store the credential
        if (messageEl) {
            messageEl.textContent = 'Verifying...';
        }

        console.log('[WebAuthn] Sending credential to server for verification...');
        const verifyRes = await fetch('/api/auth-webauthn-register-verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('jwt')}` },
            body: JSON.stringify({ credential: credentialForServer, userId })
        });

        console.log('[WebAuthn] Verify response status:', verifyRes.status);

        if (!verifyRes.ok) {
            const errorData = await verifyRes.json();
            console.error('[WebAuthn] Verification error response:', errorData);
            throw new Error(errorData.error || 'Failed to verify registration');
        }

        const result = await verifyRes.json();
        console.log('[WebAuthn] Registration verified successfully!');

        // Mark that this email has a passkey
        markPasskeySetup(email);

        showToast(`${passkeyName()} is set up. Use it next time you sign in.`);

        // Log the user in with the returned credentials
        await _handleSuccessfulLogin(result);

        console.log('[WebAuthn] ========== PASSKEY REGISTRATION COMPLETE ==========');
        return true;

    } catch (error) {
        console.error('[WebAuthn] ========== REGISTRATION ERROR ==========');
        console.error('[WebAuthn] Error name:', error.name);
        console.error('[WebAuthn] Error message:', error.message);
        console.error('[WebAuthn] Error stack:', error.stack);

        if (messageEl) {
            if (error.name === 'NotAllowedError') {
                messageEl.textContent = 'Setup was cancelled. You can try again any time.';
            } else if (error.name === 'InvalidStateError') {
                // This device already has a passkey for this account.
                markPasskeySetup(email);
                messageEl.textContent = `${passkeyName()} is already set up on this device.`;
                messageEl.style.color = 'var(--dk-t-28a745, #28a745)';
                return true;
            } else {
                messageEl.textContent = error.message || 'We couldn’t set that up. Please try again.';
            }
            messageEl.style.color = 'var(--dk-t-dc3545, #dc3545)';
        }

        return false;
    }
}

// Authenticate using a passkey
async function authenticateWithPasskey(email = null) {
    console.log('[WebAuthn] ========== PASSKEY AUTHENTICATION START ==========');
    console.log('[WebAuthn] Authenticating' + (email ? ` for email: ${email}` : ' (discoverable)'));
    console.log('[WebAuthn] Browser/Platform:', navigator.userAgent);

    const biometricMessage = document.getElementById('biometric-message');
    const signinMessage = document.getElementById('signin-message');
    const messageEl = biometricMessage || signinMessage;

    try {
        if (messageEl) {
            messageEl.textContent = 'Preparing biometric login...';
            messageEl.style.color = 'var(--dk-t-333333, #333)';
        }

        // Get authentication options from server
        console.log('[WebAuthn] Requesting authentication options from server...');
        const optionsRes = await fetch('/api/auth-webauthn-auth-options', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email })
        });

        console.log('[WebAuthn] Server response status:', optionsRes.status);

        if (!optionsRes.ok) {
            const errorData = await optionsRes.json();
            console.error('[WebAuthn] Server error response:', errorData);
            if (errorData.code === 'NO_PASSKEY') {
                // User doesn't have a passkey set up
                throw new Error('NO_PASSKEY');
            }
            throw new Error(errorData.error || 'Failed to get authentication options');
        }

        const { options, userId } = await optionsRes.json();
        console.log('[WebAuthn] Received authentication options');
        console.log('[WebAuthn] RP ID:', options.rpId);
        console.log('[WebAuthn] Allow credentials count:', options.allowCredentials?.length || 0);

        // Convert challenge from base64url to ArrayBuffer
        options.challenge = base64urlToArrayBuffer(options.challenge);

        // Convert allowCredentials if present
        if (options.allowCredentials) {
            options.allowCredentials = options.allowCredentials.map(cred => ({
                ...cred,
                id: base64urlToArrayBuffer(cred.id)
            }));
        }

        if (messageEl) {
            messageEl.textContent = 'Please authenticate with your device...';
        }

        // Get the credential
        console.log('[WebAuthn] Invoking navigator.credentials.get()...');
        const credential = await navigator.credentials.get({
            publicKey: options
        });

        console.log('[WebAuthn] Credential retrieved successfully');
        console.log('[WebAuthn] Credential ID:', credential.id);

        // Prepare the credential for sending to server
        const credentialForServer = {
            id: credential.id,
            rawId: arrayBufferToBase64url(credential.rawId),
            type: credential.type,
            response: {
                clientDataJSON: arrayBufferToBase64url(credential.response.clientDataJSON),
                authenticatorData: arrayBufferToBase64url(credential.response.authenticatorData),
                signature: arrayBufferToBase64url(credential.response.signature),
                userHandle: credential.response.userHandle ? arrayBufferToBase64url(credential.response.userHandle) : null
            }
        };

        // Verify the credential
        if (messageEl) {
            messageEl.textContent = 'Verifying...';
        }

        console.log('[WebAuthn] Sending credential to server for verification...');
        const verifyRes = await fetch('/api/auth-webauthn-auth-verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ credential: credentialForServer })
        });

        console.log('[WebAuthn] Verify response status:', verifyRes.status);

        if (!verifyRes.ok) {
            const errorData = await verifyRes.json();
            console.error('[WebAuthn] Verification error response:', errorData);
            throw new Error(errorData.error || 'Authentication failed');
        }

        const result = await verifyRes.json();
        console.log('[WebAuthn] Authentication verified successfully!');

        if (messageEl) {
            messageEl.textContent = 'Success! Signing you in...';
            messageEl.style.color = 'var(--dk-t-28a745, #28a745)';
        }

        if (result.user?.email) markPasskeySetup(result.user.email);

        // Log the user in
        await _handleSuccessfulLogin(result);

        console.log('[WebAuthn] ========== PASSKEY AUTHENTICATION COMPLETE ==========');
        return true;

    } catch (error) {
        console.error('[WebAuthn] ========== AUTHENTICATION ERROR ==========');
        console.error('[WebAuthn] Error name:', error.name);
        console.error('[WebAuthn] Error message:', error.message);
        console.error('[WebAuthn] Error stack:', error.stack);

        if (messageEl) {
            if (error.message === 'NO_PASSKEY') {
                messageEl.textContent = `${passkeyName()} isn’t set up yet. Sign in with your email, then turn it on in your account.`;
            } else if (error.name === 'NotAllowedError') {
                messageEl.textContent = `${passkeyName()} wasn’t used. If you haven’t set it up yet, sign in with your email, then turn it on in your account.`;
            } else {
                messageEl.textContent = error.message || 'That didn’t work. Please try again or use your email.';
            }
            messageEl.style.color = 'var(--dk-t-dc3545, #dc3545)';
        }

        return false;
    }
}

// Get a friendly device name
function getDeviceName() {
    const ua = navigator.userAgent;
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua)) return 'iPad';
    if (/Android/.test(ua)) return 'Android Device';
    if (/Mac/.test(ua)) return 'Mac';
    if (/Windows/.test(ua)) return 'Windows PC';
    if (/Linux/.test(ua)) return 'Linux';
    return 'Unknown Device';
}

// Refresh biometric section visibility - called when opening the signin modal
// This ensures the passkey login option appears after a user has created a passkey
async function refreshBiometricSectionVisibility() {
    const section = document.getElementById('biometric-auth-section');
    const divider = document.getElementById('signin-divider');
    const email = document.getElementById('email-auth-section');
    if (!section || !divider || !email) return;

    const offer = await shouldOfferPasskeySignIn();
    // First choice where a passkey was set up in this browser. Elsewhere it may still
    // exist (synced from another device), so it stays available below the email form.
    const known = hasAnyStoredPasskey();
    if (known) document.getElementById('google-sso-btn').before(section);
    else email.after(section);
    const label = document.getElementById('biometric-btn-text');
    if (label) label.textContent = known ? `Sign in with ${passkeyName({ inSentence: true })}` : `Already set up ${passkeyName({ inSentence: true })}? Use it`;
    section.style.display = offer ? 'block' : 'none';
    updateSigninDivider();
}

// What this device calls its passkey unlock.
function passkeyName({ inSentence = false } = {}) {
    const ua = navigator.userAgent;
    if (/iPhone|iPad/.test(ua)) return 'Face ID or Touch ID';
    if (/Android/.test(ua)) return inSentence ? 'your fingerprint' : 'Fingerprint sign-in';
    if (/Mac/.test(ua)) return 'Touch ID';
    if (/Windows/.test(ua)) return 'Windows Hello';
    return inSentence ? 'a passkey' : 'Passkey sign-in';
}

// Initialize biometric UI elements
async function initializeBiometricAuth() {
    if (!isWebAuthnAvailable() || !await isPlatformAuthenticatorAvailable()) return;

    document.getElementById('biometric-login-btn')?.addEventListener('click', async () => {
        // Use the last email's passkey if it has one, otherwise let the device offer its own.
        const email = localStorage.getItem('lastSignInEmail');
        await authenticateWithPasskey(email && hasStoredPasskey(email) ? email : null);
    });

    const addPasskeyBtn = document.getElementById('add-passkey-btn');
    addPasskeyBtn?.addEventListener('click', async () => {
        const { email } = state.session.user;
        if (!email) return;
        addPasskeyBtn.disabled = true;
        await registerPasskey(email);
        addPasskeyBtn.disabled = false;
        updateBiometricManagementUI();
    });

    refreshBiometricSectionVisibility();
    updateBiometricManagementUI();
}

// Update biometric management UI when user is authenticated
function updateBiometricManagementUI() {
    const row = document.getElementById('biometric-management-section');
    if (!row) return;
    isPlatformAuthenticatorAvailable().then(available => {
        row.style.display = available && state.session.user.email ? 'flex' : 'none'; // passkeys are kept by email
        const hasPasskey = hasStoredPasskey(state.session.user.email || '');
        document.getElementById('biometric-row-label').textContent = passkeyName();
        document.getElementById('biometric-status-text').textContent = hasPasskey ? 'On for this device' : 'Sign in without a code';
        document.getElementById('add-passkey-btn').hidden = hasPasskey;
    });
}

// Expose functions for external use
export {
    initializeBiometricAuth,
    registerPasskey,
    authenticateWithPasskey,
    updateBiometricManagementUI,
    isPlatformAuthenticatorAvailable
};

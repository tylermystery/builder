// Progressive guest name confirmation micro-modal (Decision 2: Option 2A)
// Prompts unauthenticated collaborators on their first write action (chat or item add/remove)
// while allowing zero-barrier viewing with auto-generated names.

import { state } from '../state.js';
import { planHtml } from '../utils/planWording.js';

let activePromptPromise = null;

const FUN_ADJECTIVES = [
    'Clever', 'Curious', 'Brave', 'Sunny', 'Merry', 'Swift', 'Jolly', 'Bright',
    'Lucky', 'Witty', 'Calm', 'Eager', 'Kind', 'Bold', 'Zesty', 'Lively'
];

const FUN_NOUNS = [
    'Explorer', 'Planner', 'Adventurer', 'Navigator', 'Scout', 'Voyager',
    'Pioneer', 'Guide', 'Traveler', 'Seeker', 'Crafter', 'Curator'
];

export function generateFallbackName() {
    const adj = FUN_ADJECTIVES[Math.floor(Math.random() * FUN_ADJECTIVES.length)];
    const noun = FUN_NOUNS[Math.floor(Math.random() * FUN_NOUNS.length)];
    return `${adj} ${noun}`;
}

export function getGuestIdentity() {
    let userId = localStorage.getItem('chatUserId');
    if (!userId) {
        userId = `user-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        localStorage.setItem('chatUserId', userId);
    }
    let userName = localStorage.getItem('chatUserName');
    if (!userName) {
        userName = generateFallbackName();
        localStorage.setItem('chatUserName', userName);
    }
    return { id: userId, name: userName };
}

export function isGuestNameConfirmed() {
    if (state.session?.user?.isAuthenticated) return true;
    return localStorage.getItem('guestNameConfirmed') === 'true';
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text ?? '';
    return div.innerHTML;
}

function injectStyles() {
    if (document.getElementById('guest-name-prompt-styles')) return;
    const style = document.createElement('style');
    style.id = 'guest-name-prompt-styles';
    style.textContent = `
        .guest-name-prompt-dialog {
            border: none;
            border-radius: 16px;
            padding: 0;
            background: var(--store-panel, var(--dk-b-ffffff, #ffffff));
            color: var(--store-ink, var(--dk-t-1a1a1a, #1a1a1a));
            box-shadow: 0 20px 40px rgba(0, 0, 0, 0.2), 0 1px 3px rgba(0, 0, 0, 0.1);
            max-width: 420px;
            width: calc(100% - 32px);
            margin: auto;
            overflow: hidden;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            animation: guestPromptFadeIn 0.2s cubic-bezier(0.16, 1, 0.3, 1);
            z-index: 100000;
        }

        .guest-name-prompt-dialog::backdrop {
            background: rgba(0, 0, 0, 0.45);
            backdrop-filter: blur(3px);
            animation: guestPromptBackdrop 0.2s ease;
        }

        @keyframes guestPromptFadeIn {
            from { opacity: 0; transform: translateY(8px) scale(0.98); }
            to { opacity: 1; transform: translateY(0) scale(1); }
        }

        @keyframes guestPromptBackdrop {
            from { opacity: 0; }
            to { opacity: 1; }
        }

        .guest-name-content {
            padding: 24px;
            display: flex;
            flex-direction: column;
            gap: 16px;
        }

        .guest-name-header {
            display: flex;
            align-items: center;
            gap: 12px;
        }

        .guest-name-avatar {
            font-size: 28px;
            line-height: 1;
            background: var(--store-panel-2, var(--dk-b-f0f4ff, #f0f4ff));
            width: 48px;
            height: 48px;
            display: flex;
            align-items: center;
            justify-content: center;
            border-radius: 12px;
        }

        .guest-name-title {
            margin: 0;
            font-size: 1.2rem;
            font-weight: 700;
            color: var(--store-ink, var(--dk-t-111827, #111827));
        }

        .guest-name-subtitle {
            margin: 0;
            font-size: 0.95rem;
            line-height: 1.45;
            color: var(--store-ink, var(--dk-t-4b5563, #4b5563));
        }

        .guest-name-subtitle strong {
            color: var(--store-ink, var(--dk-t-1f2937, #1f2937));
        }

        .guest-name-form {
            display: flex;
            flex-direction: column;
            gap: 16px;
            margin: 0;
        }

        .guest-name-input {
            width: 100%;
            box-sizing: border-box;
            padding: 12px 14px;
            font-size: 1rem;
            border: 1.5px solid var(--store-line, var(--dk-l-d1d5db, #d1d5db));
            border-radius: 10px;
            outline: none;
            transition: border-color 0.15s, box-shadow 0.15s;
            background: var(--store-panel-2, var(--dk-b-f9fafb, #f9fafb));
            color: var(--store-ink, var(--dk-t-111827, #111827));
        }

        .guest-name-input:focus {
            background: var(--store-panel, var(--dk-b-ffffff, #ffffff));
            border-color: #2563eb;
            box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
        }

        .guest-name-actions {
            display: flex;
            gap: 10px;
            justify-content: flex-end;
            flex-wrap: wrap;
        }

        .guest-name-keep-btn {
            background: transparent;
            border: 1px solid var(--store-line, var(--dk-l-d1d5db, #d1d5db));
            color: var(--store-ink, var(--dk-t-4b5563, #4b5563));
            padding: 10px 16px;
            border-radius: 8px;
            font-size: 0.9rem;
            font-weight: 600;
            cursor: pointer;
            transition: background 0.15s, color 0.15s;
            flex: 1 1 auto;
        }

        .guest-name-keep-btn:hover {
            background: var(--store-panel-2, var(--dk-b-f3f4f6, #f3f4f6));
            color: var(--store-ink, var(--dk-t-111827, #111827));
        }

        .guest-name-save-btn {
            background: #2563eb;
            border: none;
            color: #ffffff;
            padding: 10px 18px;
            border-radius: 8px;
            font-size: 0.9rem;
            font-weight: 600;
            cursor: pointer;
            transition: background 0.15s;
            flex: 1 1 auto;
        }

        .guest-name-save-btn:hover {
            background: #1d4ed8;
        }
    `;
    document.head.appendChild(style);
}

/**
 * Ensures a guest has confirmed their collaborator display name before performing an action.
 * Shows an inline micro-modal on first action, or resolves immediately if already confirmed.
 *
 * @param {{ action?: string }} options
 * @returns {Promise<string>} The confirmed collaborator name
 */
export function ensureGuestNameConfirmed(options = {}) {
    if (state.session?.user?.isAuthenticated) {
        return Promise.resolve(state.session.user.name || 'Collaborator');
    }

    const currentIdentity = getGuestIdentity();

    if (isGuestNameConfirmed()) {
        return Promise.resolve(currentIdentity.name);
    }

    if (activePromptPromise) {
        return activePromptPromise;
    }

    injectStyles();

    activePromptPromise = new Promise((resolve) => {
        const dialog = document.createElement('dialog');
        dialog.className = 'guest-name-prompt-dialog';
        dialog.id = 'guest-name-prompt-dialog';

        const fallbackName = currentIdentity.name;

        dialog.innerHTML = `
            <div class="guest-name-content">
                <div class="guest-name-header">
                    <span class="guest-name-avatar">👋</span>
                    <h3 class="guest-name-title">${planHtml('Join the {plan}')}</h3>
                </div>
                <p class="guest-name-subtitle">
                    You're collaborating as <strong>${escapeHtml(fallbackName)}</strong>. What's your name?
                </p>
                <form class="guest-name-form" method="dialog">
                    <input
                        type="text"
                        class="guest-name-input"
                        placeholder="Your name"
                        value=""
                        maxlength="40"
                        autocomplete="name"
                    />
                    <div class="guest-name-actions">
                        <button type="button" class="guest-name-keep-btn" data-action="keep">
                            Keep "${escapeHtml(fallbackName)}"
                        </button>
                        <button type="submit" class="guest-name-save-btn" data-action="save">
                            Save Name
                        </button>
                    </div>
                </form>
            </div>
        `;

        const form = dialog.querySelector('form');
        const input = dialog.querySelector('.guest-name-input');
        const keepBtn = dialog.querySelector('[data-action="keep"]');

        const finish = (confirmedName) => {
            const finalName = (confirmedName && confirmedName.trim()) ? confirmedName.trim() : fallbackName;
            localStorage.setItem('chatUserName', finalName);
            localStorage.setItem('guestNameConfirmed', 'true');

            // Update userProfiles map in active session
            if (state.session?.userProfiles) {
                state.session.userProfiles.set(currentIdentity.id, finalName);
            }

            // Update chat input display if present
            const chatNameInput = document.getElementById('chat-user-name');
            if (chatNameInput) chatNameInput.value = finalName;

            try {
                window.dispatchEvent(new CustomEvent('guest-name-updated', { detail: { id: currentIdentity.id, name: finalName } }));
            } catch (_) {}

            activePromptPromise = null;
            try { dialog.close(); } catch (_) {}
            dialog.remove();
            resolve(finalName);
        };

        form.addEventListener('submit', (e) => {
            e.preventDefault();
            finish(input.value);
        });

        keepBtn.addEventListener('click', () => {
            finish(fallbackName);
        });

        dialog.addEventListener('cancel', () => {
            finish(input.value || fallbackName);
        });

        document.body.appendChild(dialog);
        try {
            dialog.showModal();
            input.focus();
        } catch (_) {
            finish(fallbackName);
        }
    });

    return activePromptPromise;
}

// FILE: components/unifiedChatPanel.js
// Unified Chat Panel - Side panel for conversations (shared across catalog and presentation views)
// Single main thread timeline with nested item comments and sub-threads on replies
// Features: chronological timeline, inline reactions, task modal, message editing

import { planText } from '../utils/planWording.js';
import { TASK_WORDS } from '../utils/statusWords.js';
import { state, setState, getRecordById } from '../state.js';
import { log } from '../utils/debug.js';
import * as api from '../api.js';
import { showToast } from '../ui.js';
import { showTaskModal } from './taskManager.js';
import { broadcastTaskCreated } from '../utils/realtimeUpdates.js';
import { priorityRank } from '../utils/taskPriority.js';
import { loadTaskCollaborators } from '../utils/taskCollaborators.js';
import { loadProjectTasks, getProjectTaskLoadState, getTaskInProject } from '../utils/projectTasks.js';
import { isTaskRoot, taskMessageId, taskMessageText } from '../utils/taskDiscussion.js';
import { collabSupHTML, registerCollabKind, buildItemCollabHeader, resolveItemScope, openCollabReactions } from './collab/collabControl.js';
import { packageNameForKey } from './packages/packageActions.js';
import { createTaskLine, openTask, refreshTaskLines } from './collab/taskCard.js';
import { registerTaskCollab } from './collab/taskCollab.js';
import { messageReplies } from './collab/conversationList.js';
import { communityCommentsForRecord, addCommunityCommentForRecord, findSharedComment, sharePlanMessage, syncSharedMessageEdit, unsharePlanMessage, isOwnCommunityComment, replyToCommunityComment, editCommunityComment } from './publicCatalog.js';
import { COLLAB_REACTIONS, emojiUsersToMap } from '../utils/collabSummary.js';
import { getOpenConversationCounts, isThreadResolved, getResolvedThreads, setThreadResolved, getTaskItemIds, getTaskThreadRoots, getTaskThread, getPlanMessage, getPlanReplies, planMessagesLoaded, setPlanMessageReactions, getPlanMessages, addPlanMessage, initOpenConversations } from '../utils/openConversations.js';
import { cannotEditPlan, isPlanGuest, isPlanReadOnly, knownPlanAccess } from '../utils/planAccess.js';
import { audienceNote, guestSharingAction, guestVisibilityBadge, isVisibleToGuests } from './collab/guestSharing.js';
import { ensureGuestNameConfirmed } from './guestNamePrompt.js';
import { renderPublicReactions, renderAggregatedCommunityFeed } from './publicCatalog.js';
import { getChatLastRead, setChatPanelOpen } from './chatUnread.js';
import { resizeImageForUpload } from '../utils/imageResizer.js';
import { profileIconHTML } from '../utils/profilePhotos.js';
import { nestedTasks, parentTaskId, taskNameFor } from '../utils/chatOrganize.mjs';
import { createPickButton, initChatSelection, isSelecting, markPicked, offerUndo, startSelecting, stopSelecting } from './chat/chatSelection.js';
import { canWritePrivately, getPlanPrivateMessages, getPrivateConversations, loadPrivateMessages, sendPrivateMessage } from '../utils/directMessages.js';
import { getDisplayRoster } from './presentation/peopleList.js';
import { isGuestMember, setSharedWithGuests } from '../utils/planRole.js';
import { loadPlanNotifications, planPeople, seesPlanNotices } from '../utils/notificationState.js';
import { buildThreadBell, buildThreadNotices, composerNotice, messageTags, withMentions } from './notifications/threadNotices.js';
import { openNotificationSettings } from './notifications/openNotifications.js';
import { attachMentionPicker } from './notifications/mentionPicker.js';
import { markReadOnScreen } from './notifications/readOnScreen.js';
import { loadChatNews, planNews, readChats } from '../utils/chatNews.js';

// ===== MODULE STATE =====
let pendingUcpImage = null;
let getCurrentUserFn = null;
let sendChatMessageFn = null; // Setter-injected from chat.js to avoid circular dep
let panelOpen = false;
let currentFilter = 'all'; // 'all' (the plan chat) | 'tasks' | 'history' | 'private'. ('global' is retired.)
let privatePerson = null; // Private: who the open conversation is with, or null for the list
let chatView = 'all'; // Chat tab: 'all' including resolved/done, or 'open' threads only
let itemCollabScope = null; // scoped to an item: where reactions/comments go ('plan' | 'community')
let sourceFilter = 'all';   // scoped to an item: 'all' | 'plan' | 'community' comments
let ucpMessages = [];
let messagesSessionId = null;
let ucpPlanEvents = [];
let replyingTo = null;
let editingMessage = null; // { id, content } for inline editing
let isLoading = false;
let outbox = []; // what was written here and isn't saved yet: { planId, text, image, parentId, componentId, failed, ... }
let sending = Promise.resolve(); // one after the other, so messages keep their order
let conversationMoveRevision = 0;
let collapsedThreads = new Set();
let noticesShown = null; // the chat whose list of who hears about it is open
let urgentNext = false; // the message being written is marked urgent
let openEmojiPicker = null;
let initialized = false;
let shouldScrollToBottom = true;
let waitingDraw = null; // a redraw held back while something in the list is being written
let drawnTasks = null; // the messages drawn as tasks, and the chats that were not open
let drawnView = null; // the view currently drawn, so the task list keeps its place when a task changes
// Whether each view lists what is done: resolved chats, and completed or archived tasks.
const DONE_SHOWN_DEFAULTS = { all: true, tasks: true, open: false };
let doneShown = { ...DONE_SHOWN_DEFAULTS };
let historyFilter = ''; // History: '' for every change, or one of HISTORY_FILTERS
let isFullscreen = false; // v3.8: Full-screen mode state
let newSinceTime = null; // Messages from others after this moment are highlighted as new (set on open)
let newFrom = null; // for someone signed in: { openedAt, chats }, what was unread when the panel opened (utils/chatNews.js)
let linkedMessage = null; // { sessionId, id } from a link to one message, until it is shown
let scrollToNewOnOpen = false; // First chat render after opening jumps to the "New" divider
// Item context for the Global tab. When set (panel opened for a specific item),
// the Global tab shows that item's community thread; otherwise it shows the
// read-only aggregated community feed across the plan's items.
let ucpFocusRecordId = null;
let selectedItemId = null;
let scopeSessionId = null;
let scopeWasPlanItem = false;
let linkedScope = null; // { sessionId, itemId } from a shared link whose plan is still opening

function planIncludesItem(id) {
    return state.cart?.lockedItems?.has(id) || state.cart?.items?.has(id);
}

// Local browsing scope is deliberately independent of shared live-stream focus.
export function setUCPItemScope(itemId) {
    linkedScope = null;
    scopeSessionId = state.session?.id || null;
    if ((itemId || null) !== selectedItemId) { itemCollabScope = null; sourceFilter = 'all'; }
    selectedItemId = itemId || null;
    scopeWasPlanItem = !!planIncludesItem(itemId);
    cancelReply();
    populateAttachSelect();
    shouldScrollToBottom = true;
    if (!panelOpen) return;
    renderContent();
    writeChatUrl('replace');
}

function validateItemScope() {
    const sessionId = state.session?.id || null;
    if (linkedScope && sessionId && linkedScope.sessionId === sessionId) {
        if (linkedScope.itemId !== selectedItemId) { itemCollabScope = null; sourceFilter = 'all'; }
        selectedItemId = linkedScope.itemId;
        scopeSessionId = sessionId;
        scopeWasPlanItem = false; // its items may not be here yet
        linkedScope = null;
        cancelReply();
    }
    if (selectedItemId && scopeSessionId === sessionId && planIncludesItem(selectedItemId)) scopeWasPlanItem = true;
    if (scopeSessionId !== sessionId || (selectedItemId && scopeWasPlanItem && !planIncludesItem(selectedItemId))) {
        selectedItemId = null;
        scopeSessionId = sessionId;
        sourceFilter = 'all';
        cancelReply();
    }
}

function messageMatchesScope(message) {
    return !selectedItemId || message.componentId === selectedItemId ||
        message.replies?.some(messageMatchesScope);
}


// The scored collab set, everywhere (so every reaction feeds the sentiment summary).
const QUICK_REACTIONS = COLLAB_REACTIONS;

// ===== URL + BROWSER HISTORY =====
// While the panel is open the address bar carries what it shows, so the URL can be shared and
// Back/Forward reopen or close the panel. Opening and closing add a history step; changing
// what is shown only rewrites the current one.
//   chat=<view>        all | tasks | open | history | private (never with whom)
//   done=show|hide     when that isn't the view's usual setting
//   changes=<type>     history: one type of change
//   chatItem=<id>      only what is about this item
//   chatThread=<id>    go to this message (only followed, never written: see openLinkedMessage)
const CHAT_URL_PARAM = 'chat';
const CHAT_URL_PARAMS = [CHAT_URL_PARAM, 'done', 'changes', 'chatItem', 'chatThread'];
const CHAT_URL_VIEWS = ['all', 'tasks', 'open', 'history', 'private'];

function panelUrlParams() {
    const view = currentViewChip();
    const params = { [CHAT_URL_PARAM]: view };
    if (view === 'history') { if (historyFilter) params.changes = historyFilter; }
    else if (view !== 'private' && doneShown[view] !== DONE_SHOWN_DEFAULTS[view]) params.done = doneShown[view] ? 'show' : 'hide';
    const itemId = linkedScope ? linkedScope.itemId : selectedItemId;
    if (itemId) params.chatItem = itemId;
    return params;
}

function setPanelUrlParams(url, params) {
    CHAT_URL_PARAMS.forEach(key => url.searchParams.delete(key));
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
}

function writeChatUrl(mode = 'push') {
    if (mode !== 'push' && mode !== 'replace') return;
    const url = new URL(window.location.href);
    setPanelUrlParams(url, panelOpen ? panelUrlParams() : {});
    if (url.href === window.location.href) return;
    if (mode === 'push') window.history.pushState({}, '', url.toString());
    else window.history.replaceState(window.history.state, '', url.toString());
}

function applyPanelUrl(params) {
    const view = params.get(CHAT_URL_PARAM);
    if (['tasks', 'history', 'private'].includes(view)) currentFilter = view;
    else { currentFilter = 'all'; chatView = view; }
    if (view === 'all') sourceFilter = 'all';
    if (view === 'history') historyFilter = HISTORY_FILTERS[params.get('changes')] ? params.get('changes') : '';
    else if (view !== 'private') doneShown[view] = { show: true, hide: false }[params.get('done')] ?? DONE_SHOWN_DEFAULTS[view];
    linkedMessage = params.get('chatThread') ? { sessionId: params.get('session') || state.session?.id || null, id: params.get('chatThread') } : null;
    linkedScope = { sessionId: params.get('session') || state.session?.id || null, itemId: params.get('chatItem') || null };
    validateItemScope();
    populateAttachSelect();
}

/** A link to this plan with the conversation panel open on what it shows now. */
export function getUCPShareUrl() {
    const url = new URL(window.location.href);
    // Leave out what belongs to this visit: an open item, checkout flows, the side menus.
    ['openItem', 'action', 'qty', 'opts', 'wtfPlans', 'wtfFilter', 'forumPanel', 'forumFilter', 'openChat', 'stream'].forEach(key => url.searchParams.delete(key));
    if (url.pathname.startsWith('/item/')) url.pathname = '/';
    if (state.session?.id && !url.searchParams.get('session')) url.searchParams.set('session', state.session.id);
    setPanelUrlParams(url, panelUrlParams());
    url.hash = '';
    return url.toString();
}

async function copyViewLink(button) {
    const link = getUCPShareUrl();
    let copied = false;
    try {
        await navigator.clipboard.writeText(link);
        copied = true;
    } catch {
        // Older browsers / insecure contexts: fall back to a temporary text field.
        const field = document.createElement('textarea');
        field.value = link;
        field.setAttribute('readonly', '');
        field.style.position = 'fixed';
        field.style.opacity = '0';
        document.body.appendChild(field);
        field.select();
        try { copied = document.execCommand('copy'); } catch { copied = false; }
        field.remove();
    }
    if (!copied) {
        showToast('Could not copy the link. Copy it from the address bar instead.', 3500, 'error');
        return;
    }
    const view = currentViewChip();
    const item = selectedItemId ? ` for ${getRecordById(selectedItemId)?.fields?.Name || packageNameForKey(selectedItemId) || 'this item'}` : '';
    showToast(`Link copied. It opens ${{ all: 'all conversations', tasks: 'the tasks', open: 'the open chats', history: 'the history', private: 'the private messages of whoever opens it' }[view]}${item}.${view === 'history' ? ' Only collaborators can see history.' : ''}`, 3000);
    button.classList.add('is-copied');
    clearTimeout(button._resetTimer);
    button._resetTimer = setTimeout(() => button.classList.remove('is-copied'), 2000);
}

/**
 * Match the panel to the URL. Called on page load and on Back/Forward.
 * @param {URLSearchParams} params
 * @param {Function} [prepare] wires the panel's send/user dependencies before opening
 * @param {{allowClose?: boolean}} [options] close the panel when the URL has no view (Back/Forward)
 */
export async function syncUCPWithUrl(params, prepare, { allowClose = true } = {}) {
    const view = params.get(CHAT_URL_PARAM);
    if (!CHAT_URL_VIEWS.includes(view)) {
        if (panelOpen && allowClose) hideUnifiedChatPanel({ history: 'none' });
        return;
    }
    if (panelOpen && Object.entries(panelUrlParams()).every(([key, value]) => params.get(key) === value)
        && CHAT_URL_PARAMS.every(key => !params.has(key) || key in panelUrlParams())) return;
    if (typeof prepare === 'function') prepare();
    initializeUnifiedChatPanel();
    applyPanelUrl(params);
    if (view === 'tasks') loadTaskData(true);
    if (panelOpen) {
        shouldScrollToBottom = true;
        renderContent();
        void openLinkedMessage();
        return;
    }
    await showUnifiedChatPanel({ history: 'none' });
    renderContent();
    void openLinkedMessage();
}

/** Go to one message of the open plan, from Updates or a notice. */
export function openChatMessage(id) {
    initializeUnifiedChatPanel();
    linkedMessage = { sessionId: state.session?.id, id };
    if (messagesSessionId === state.session?.id && lookupMessage(id)) return openLinkedMessage();
    return panelOpen ? loadPanelData() : openUCPWorkspaceTab('all');
}

/** Follows a link to a message once the plan's chats are here. Opening it this way is reading the chat. */
async function openLinkedMessage() {
    if (!linkedMessage || isLoading || messagesSessionId !== state.session?.id || (linkedMessage.sessionId && linkedMessage.sessionId !== messagesSessionId)) return;
    const { id } = linkedMessage;
    linkedMessage = null;
    const message = lookupMessage(id);
    if (!message || !await revealMessage(id)) { showToast('That message isn’t here any more.', 3500, 'info'); return; }
    writeChatUrl('replace');
    const root = threadRoot(message);
    readChats(messagesSessionId, [{ id: root.id, at: [root, ...(root.replies || [])].map(each => each.timestamp).sort().at(-1) }]);
    const task = taskOfMessage(message) || taskOfMessage(root);
    if (task) openTask(task.id); // what was written is in the task's discussion
}

// Only transient view preferences travel across a full session navigation.
export function getUCPWorkspacePreferences() {
    return {
        filter: currentFilter,
        doneShown,
        historyFilter,
        chatView,
        scrollTop: document.getElementById('ucp-content')?.scrollTop || 0,
        sessionId: state.session?.id,
        selectedItemId,
        communityItemId: ucpFocusRecordId
    };
}

export async function restoreUCPWorkspacePreferences(preferences) {
    initializeUnifiedChatPanel();
    if (!preferences) return showUnifiedChatPanel({ history: 'replace' });
    currentFilter = ['all', 'tasks', 'history', 'private'].includes(preferences.filter) ? preferences.filter : 'all';
    doneShown = { ...DONE_SHOWN_DEFAULTS, ...preferences.doneShown };
    historyFilter = preferences.historyFilter || '';
    chatView = preferences.chatView === 'open' ? 'open' : 'all';
    ucpFocusRecordId = preferences.sessionId === state.session?.id && getRecordById(preferences.communityItemId)
        ? preferences.communityItemId : null;
    document.querySelectorAll('.ucp-filter-btn').forEach(button => {
        button.classList.toggle('active', button.dataset.filter === currentFilter);
    });
    setUCPItemScope(preferences.sessionId === state.session?.id ? preferences.selectedItemId : null);
    await showUnifiedChatPanel({ history: 'replace' });
    const content = document.getElementById('ucp-content');
    if (content && preferences.sessionId === state.session?.id) {
        content.scrollTop = Math.max(0, Number(preferences.scrollTop) || 0);
    }
}

// ===== INITIALIZATION =====

export function setUCPGetCurrentUser(fn) {
    getCurrentUserFn = fn;
}

export function setUCPSendMessage(fn) {
    sendChatMessageFn = fn;
}

function getCurrentUser() {
    if (getCurrentUserFn) return getCurrentUserFn();
    return state.session?.user?.id ? {
        id: state.session.user.id,
        name: state.session.user.name || 'User'
    } : null;
}

export function initializeUnifiedChatPanel() {
    if (initialized) {
        log('UCP', 'Already initialized, skipping.');
        return;
    }
    log('UCP', 'Initializing Unified Chat Panel...');
    console.log('[UCP DEBUG] Task state at UCP init:', {
        tasksAllSize: state.tasks.all.size,
        tasksByProjectKeys: [...state.tasks.byProject.keys()],
        commentTaskLinks: state.eventDetails.combined.get('_commentTaskLinks')
    });

    // The panel, task window and detail view all read the same copy of the plan's messages.
    initOpenConversations({ fetchChatMessages: api.fetchChatMessages });
    setupPanelClose();
    setupFilters();
    setupMessageForm();
    setupChatMenuActions();
    setupTaskCreationListener();
    document.getElementById('ucp-done-toggle')?.addEventListener('click', () => setDoneShown(!doneShown[currentViewChip()]));
    setupHistoryFilter();
    setupOrganizing();
    window.addEventListener('private-messages-changed', followPrivateMessages);
    document.getElementById('ucp-copy-link-btn')?.addEventListener('click', event => copyViewLink(event.currentTarget));
    setupFullscreenToggle();
    setupFocusBar();
    window.addEventListener('plan-history-changed', () => {
        historyCache.fetchedAt = 0;
        if (panelOpen && currentFilter === 'history') loadPlanHistory(true);
    });
    for (const eventName of ['userLoggedOut', 'userLoggedIn']) {
        document.addEventListener(eventName, () => {
            historyRequest = null;
            historyCache = { sessionId: null, entries: null, fetchedAt: 0 };
            if (panelOpen && currentFilter === 'history') renderContent();
        });
    }
    window.addEventListener('guest-user-migrated', (e) => {
        const { oldUserId, newUserId, newUserName } = e.detail || {};
        if (!oldUserId || !newUserId) return;
        let changed = false;
        ucpMessages.forEach(msg => {
            if (msg.senderId === oldUserId) {
                msg.senderId = newUserId;
                msg.senderName = newUserName;
                msg.isSent = true;
                changed = true;
            }
            if (Array.isArray(msg.replies)) {
                msg.replies.forEach(r => {
                    if (r.senderId === oldUserId) {
                        r.senderId = newUserId;
                        r.senderName = newUserName;
                        changed = true;
                    }
                });
            }
        });
        if (changed && panelOpen) {
            renderContent();
        }
    });
    document.getElementById('ucp-attach-clear')?.addEventListener('click', () => setUCPItemScope(null));
    window.addEventListener('open-conversations-updated', () => { updateTabCounts(); followConversationTasks(); });
    // Messages arrived or changed for everyone (components/collab/liveUpdates.js).
    window.addEventListener('plan-messages-changed', () => {
        if (isLoading || !messagesSessionId || messagesSessionId !== state.session?.id || !planMessagesLoaded()) return;
        takeMessages(getPlanMessages());
        renderAround();
    });
    // Reactions changed elsewhere (e.g. the reactions sheet): redraw only the item
    // header, so a half-written reply or edit in the list below is left alone.
    window.addEventListener('collab-updated', (event) => {
        const { kind, id } = event.detail || {};
        if (!panelOpen || kind !== 'item' || !selectedItemId || id !== selectedItemId) return;
        document.querySelector('#ucp-content .ucp-item-collab')?.replaceWith(buildScopedItemHeader());
    });
    // The same for a chat: only its row of reactions is drawn again.
    window.addEventListener('plan-message-reactions', (event) => {
        const { id, reactions } = event.detail || {};
        const message = findMessageById(id);
        if (!message || message.reactions === reactions) return;
        message.reactions = reactions;
        const row = messageElement(id);
        if (!row) return;
        const before = row.querySelector(':scope > .ucp-reactions');
        const after = createReactionsRow(message);
        const focused = before ? [...before.children].indexOf(document.activeElement) : -1;
        if (before) before.replaceWith(after);
        else row.insertBefore(after, row.querySelector(':scope > .ucp-actions'));
        if (focused >= 0) (after.children[focused] || after.lastElementChild)?.focus({ preventScroll: true });
    });
    document.addEventListener('click', (event) => {
        if (!event.target.closest?.('.ucp-more-menu, .ucp-more-btn')) closeMessageMenus();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeMessageMenus();
    });
    document.getElementById('ucp-attach-select')?.addEventListener('change', (event) => {
        setUCPItemScope(event.target.value);
    });
    document.addEventListener('planStateChanged', () => {
        validateItemScope();
        populateAttachSelect();
        if (panelOpen) loadTaskData();
        if (panelOpen) {
            if (messagesSessionId !== state.session?.id) { loadPanelData(); void loadPlanNotifications(); }
            else renderAround();
        }
    });

    initialized = true;
    log('UCP', 'Unified Chat Panel initialized.');
}

// Workspace menu navigation uses the same tab state and render path as panel tabs.
export async function openUCPWorkspaceTab(filter) {
    initializeUnifiedChatPanel();
    currentFilter = filter === 'tasks' ? 'tasks' : 'all';
    document.querySelectorAll('.ucp-filter-btn').forEach(button => {
        button.classList.toggle('active', button.dataset.filter === currentFilter);
    });
    shouldScrollToBottom = true;
    await showUnifiedChatPanel();
    renderContent();
}

export async function showUnifiedChatPanel(options = {}) {
    const historyMode = typeof options?.history === 'string' ? options.history : 'push';
    initializeUnifiedChatPanel();
    if (panelOpen) {
        document.dispatchEvent(new CustomEvent('workspace-panel-opening', { detail: { surface: 'right', panel: 'chat' } }));
        writeChatUrl(historyMode === 'none' ? 'none' : 'replace');
        return;
    }
    validateItemScope();
    console.log('[UCP DEBUG] showUnifiedChatPanel called. Task state:', {
        tasksAllSize: state.tasks.all.size,
        sessionId: state.session?.id,
        commentTaskLinks: state.eventDetails.combined.get('_commentTaskLinks')
    });
    document.dispatchEvent(new CustomEvent('workspace-panel-opening', { detail: { surface: 'right', panel: 'chat' } }));
    document.body.classList.add('ucp-panel-open');
    // Also maintain legacy class for any CSS that still references it
    document.body.classList.add('ucp-panel-active');
    panelOpen = true;
    writeChatUrl(historyMode);
    shouldScrollToBottom = true;
    // Remember where this device last read up to, then mark everything read.
    const lastRead = getChatLastRead(state.session?.id);
    newSinceTime = lastRead ? new Date(lastRead).getTime() : null;
    const followNews = () => { const chats = planNews(state.session?.id); newFrom = chats && { planId: state.session.id, openedAt: Date.now(), chats: structuredClone(chats) }; };
    followNews();
    void loadChatNews().then(() => { if (!newFrom && panelOpen) { followNews(); if (newFrom && ucpMessages.length) renderAround(); } });
    scrollToNewOnOpen = true;
    setChatPanelOpen(true);
    // Keep the current tab and item context when reopening this workspace rail.

    populateAttachSelect();
    populateFocusSelect();
    updateFocusBarUI();
    loadPrivateMessages().catch(() => {}); // the plan's own chats don't wait for these
    void loadPlanNotifications();
    await Promise.all([loadPanelData(), loadTaskData(true)]);
    updateOnlineCount();
}

export function hideUnifiedChatPanel(options = {}) {
    const historyMode = typeof options?.history === 'string' ? options.history : 'push';
    // Exit fullscreen if active
    if (isFullscreen) {
        const panel = document.getElementById('unified-chat-panel');
        if (panel) panel.classList.remove('ucp-fullscreen');
        document.body.classList.remove('ucp-fullscreen-active');
        isFullscreen = false;
        const icon = document.getElementById('ucp-fullscreen-icon');
        if (icon) icon.innerHTML = '&#x26F6;';
    }
    document.body.classList.remove('ucp-panel-open');
    document.body.classList.remove('ucp-panel-active');
    stopSelecting();
    panelOpen = false;
    setChatPanelOpen(false);
    writeChatUrl(historyMode);
}

export async function toggleUnifiedChatPanel() {
    if (panelOpen) {
        hideUnifiedChatPanel();
    } else {
        await showUnifiedChatPanel();
    }
}

export async function refreshUnifiedChatPanel() {
    if (!panelOpen) return;
    shouldScrollToBottom = false;
    await loadPanelData({ draw: renderAround });
}

export function onUCPNewItem(itemType, data) {
    if (!panelOpen) return;
    log('UCP', `New ${itemType} received, refreshing panel`);
    shouldScrollToBottom = true;
    setTimeout(() => {
        loadPanelData();
    }, 300);
}

// ===== SETUP FUNCTIONS =====

function setupPanelClose() {
    const closeBtn = document.getElementById('ucp-close-btn');
    if (closeBtn) {
        closeBtn.addEventListener('click', () => {
            hideUnifiedChatPanel();
        });
    }
}

function setupFilters() {
    const filterBtns = document.querySelectorAll('.ucp-filter-btn');
    filterBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            currentFilter = btn.dataset.filter;
            if (currentFilter === 'tasks') loadTaskData(true);
            filterBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            shouldScrollToBottom = true;
            renderContent();
            if (panelOpen) writeChatUrl('replace');
        });
    });
}

function autoSizeComposer(input = document.getElementById('ucp-message-input')) {
    if (!input || input.tagName !== 'TEXTAREA') return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
}

function setupMessageForm() {
    const form = document.getElementById('ucp-message-form');
    if (form) {
        form.addEventListener('submit', handleMessageSubmit);
    }
    // Multi-line composer: Enter sends, Shift+Enter adds a line.
    const input = document.getElementById('ucp-message-input');
    if (input) {
        input.addEventListener('focus', () => {
            ensureGuestNameConfirmed({ action: 'chat' });
        });
        input.addEventListener('input', () => { autoSizeComposer(input); showHearsNote(); });
        attachMentionPicker(input, () => (composerMode === 'message' && seesPlanNotices()
            ? planPeople().filter(({ id, guest }) => id !== getCurrentUser()?.id && (!guest || (replyingTo && isVisibleToGuests('message', replyingTo.id)))) : []));
        input.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
            event.preventDefault();
            form?.requestSubmit ? form.requestSubmit() : form?.dispatchEvent(new Event('submit', { cancelable: true }));
        });
    }

    document.getElementById('ucp-task-details-btn')?.addEventListener('click', openTypedTask);
    document.getElementById('ucp-urgent-btn')?.addEventListener('click', () => { setUrgentNext(!urgentNext); input?.focus(); });
    document.getElementById('ucp-notices-btn')?.addEventListener('click', event => openNotificationSettings(event.currentTarget));
    window.addEventListener('notification-settings-changed', () => { showHearsNote(); if (panelOpen && currentFilter === 'all') renderAround(); });
    window.addEventListener('plan-urgent-failed', () => showToast('Sent, but it couldn’t be marked urgent. It reaches people by their usual settings.', 5000, 'error'));
    let peopleAgain = null;
    for (const name of ['plan-messages-changed', 'plan-access-changed']) window.addEventListener(name, () => {
        if (!panelOpen) return;
        clearTimeout(peopleAgain);
        peopleAgain = setTimeout(loadPlanNotifications, 2500); // who is urgent, and who was added
    });

    const cancelReplyBtn = document.querySelector('.ucp-reply-cancel');
    if (cancelReplyBtn) {
        cancelReplyBtn.addEventListener('click', cancelReply);
    }

    // Image attachment handling (+ button)
    const attachImageBtn = document.getElementById('ucp-attach-image-btn');
    const imageFileInput = document.getElementById('ucp-image-file-input');
    const previewContainer = document.getElementById('ucp-image-preview-container');
    const previewImg = document.getElementById('ucp-image-preview');
    const cancelPreviewBtn = document.getElementById('ucp-image-preview-cancel');

    if (attachImageBtn && imageFileInput) {
        attachImageBtn.addEventListener('click', () => {
            imageFileInput.click();
        });

        imageFileInput.addEventListener('change', async () => {
            const file = imageFileInput.files?.[0];
            if (!file) return;
            try {
                const resizedDataUrl = await resizeImageForUpload(file);
                pendingUcpImage = { file, dataUrl: resizedDataUrl };
                if (previewImg) previewImg.src = resizedDataUrl;
                if (previewContainer) previewContainer.style.display = 'flex';
            } catch (err) {
                console.error('[UCP] Failed to read selected image:', err);
            }
        });

        cancelPreviewBtn?.addEventListener('click', () => {
            pendingUcpImage = null;
            if (imageFileInput) imageFileInput.value = '';
            if (previewContainer) previewContainer.style.display = 'none';
            if (previewImg) previewImg.src = '';
        });
    }
}

function setUrgentNext(on) {
    urgentNext = on && seesPlanNotices();
    document.getElementById('ucp-urgent-btn')?.setAttribute('aria-pressed', String(urgentNext));
    showHearsNote();
}

/** Who will hear about what is being written, while something is. */
function showHearsNote() {
    const button = document.getElementById('ucp-urgent-btn');
    if (button) button.hidden = !seesPlanNotices();
    const note = document.getElementById('ucp-hears-note');
    if (!note) return;
    const text = document.getElementById('ucp-message-input')?.value || '';
    const chat = replyingTo && ucpMessages.find(message => message.id === replyingTo.id || message.replies.some(reply => reply.id === replyingTo.id));
    const line = composerMode === 'message' && (text.trim() || replyingTo || urgentNext)
        ? composerNotice({ chat, text, urgent: urgentNext, guestsSee: !!chat && isVisibleToGuests('message', chat.id) }) : '';
    if (note.textContent !== line) note.textContent = line;
}

/** Show or hide what is done in the current view. */
function setDoneShown(show) {
    doneShown[currentViewChip()] = show;
    renderAround();
    if (panelOpen) writeChatUrl('replace');
}

function setupHistoryFilter() {
    const select = document.getElementById('ucp-history-filter');
    if (!select) return;
    select.replaceChildren(new Option('All changes', ''), ...Object.entries(HISTORY_FILTERS).map(([value, { label }]) => new Option(label, value)));
    select.addEventListener('change', () => {
        historyFilter = select.value;
        renderContent();
        if (panelOpen) writeChatUrl('replace');
    });
}

// The header's control beside the view: "Hide done", or in History the type of change.
function updateViewControls() {
    const view = currentViewChip();
    const select = document.getElementById('ucp-history-filter');
    if (select) { select.hidden = view !== 'history'; select.value = historyFilter; }
    const toggle = document.getElementById('ucp-done-toggle');
    if (!toggle) return;
    toggle.hidden = view === 'history' || view === 'private';
    document.getElementById('ucp-attach-bar')?.toggleAttribute('hidden', view === 'private');
    if (toggle.hidden) return;
    const shown = doneShown[view];
    toggle.classList.toggle('is-hiding', !shown);
    toggle.querySelector('.ucp-done-label').textContent = shown ? 'Hide done' : 'Show done';
    toggle.title = `${shown ? 'Hide' : 'Show'} ${view === 'tasks' ? 'completed and archived tasks' : 'resolved chats, and completed or archived tasks'}`;
}

function populateAttachSelect() {
    const select = document.getElementById('ucp-attach-select');
    if (!select) return;

    validateItemScope();
    select.innerHTML = '<option value="">Plan-wide</option>';

    // Gather plan item IDs from locked items (confirmed) and ideas (favorites)
    const planItemIds = new Set();
    if (state.cart?.lockedItems) {
        state.cart.lockedItems.forEach((info, id) => planItemIds.add(id));
    }
    if (state.cart?.items) {
        state.cart.items.forEach((info, id) => planItemIds.add(id));
    }

    // Catalog discussions retain access to catalog items outside a plan.
    if (!document.body.classList.contains('presentation-active') && planItemIds.size === 0) {
        state.records?.all?.forEach(record => { if (record?.id) planItemIds.add(record.id); });
    }
    if (selectedItemId) planItemIds.add(selectedItemId);

    // Build options by looking up actual record data for proper names
    const entries = [];
    planItemIds.forEach(id => {
        const record = getRecordById(id);
        const name = record?.fields?.Name || record?.fields?.['Item Name'] || packageNameForKey(id) || 'Unknown';
        entries.push({ id, name });
    });

    // Sort alphabetically
    entries.sort((a, b) => a.name.localeCompare(b.name));

    entries.forEach(({ id, name }) => {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = name;
        select.appendChild(option);
    });
    select.value = selectedItemId || '';
}

// ===== DATA LOADING =====

async function loadTaskData(force = false) {
    const projectId = state.session?.id;
    if (!projectId) return;
    try {
        await Promise.all([loadProjectTasks(projectId, api.fetchTasks, { force }), loadTaskCollaborators(projectId, { force }).catch(() => null)]);
    } catch {
        // The task tab renders its own retry state; conversations remain usable.
    }
    if (panelOpen && currentFilter === 'tasks' && state.session.id === projectId) renderContent();
}

/** The panel's threads and plan events, from message records as they are stored. */
function takeMessages(records) {
    ucpMessages = [];
    ucpPlanEvents = [];
    if (Array.isArray(records)) {
        records.forEach(record => {
            const fields = record.fields || record;
            const senderId = fields.SenderID;
            const content = fields.Content || '';

            if (senderId === 'system') {
                try {
                    const eventData = JSON.parse(content);
                    ucpPlanEvents.push({
                        id: record.id,
                        type: eventData.type,
                        data: eventData.data,
                        timestamp: record.createdTime || fields.Timestamp || new Date().toISOString(),
                        ...eventData
                    });
                } catch (e) {
                    ucpMessages.push(createMessageObj(record));
                }
            } else {
                ucpMessages.push(createMessageObj(record));
            }
        });
    }
    buildThreads();
}

async function loadPanelData({ draw = renderContent } = {}) {
    const sessionId = state.session?.id;
    if (!sessionId) {
        ucpMessages = [];
        messagesSessionId = null;
        if (currentFilter === 'private') renderContent();
        else showEmptyState(planText('No messages in this {plan} yet'));
        return;
    }

    if (isLoading) return;
    if (messagesSessionId !== sessionId) ucpMessages = [];
    isLoading = true;
    const revision = conversationMoveRevision;

    const container = document.getElementById('ucp-content');
    if (container && ucpMessages.length === 0 && !outgoing().length) {
        container.innerHTML = '<div class="ucp-loading">Loading conversations...</div>';
    }

    try {
        const messages = await api.fetchChatMessages(sessionId);
        if (revision !== conversationMoveRevision) {
            isLoading = false;
            return loadPanelData({ draw });
        }

        takeMessages(messages);

        // Ignore responses from a plan that is no longer active.
        if (state.session?.id !== sessionId) {
            ucpMessages = [];
            isLoading = false;
            return loadPanelData({ draw });
        }
        messagesSessionId = sessionId;
        populateAttachSelect();

        isLoading = false;
        draw();
        void openLinkedMessage();

    } catch (error) {
        log('UCP', 'Error loading panel data:', error);
        isLoading = false;
        if (currentFilter === 'tasks' || currentFilter === 'private') renderContent();
        else showEmptyState('Error loading conversations');
    }
}

function createMessageObj(record) {
    const taskId = taskMessageId(record.fields?.Content || '');
    if (taskId) {
        const links = state.eventDetails.combined.get('_commentTaskLinks') || {};
        links[record.id] = taskId;
        state.eventDetails.combined.set('_commentTaskLinks', links);
    }
    const fields = record.fields || record;
    const currentUser = getCurrentUser();
    const timestamp = record.createdTime || fields.Timestamp || new Date().toISOString();

    let content = fields.Content || '';

    const itemLinkField = fields['Item Link'];
    let componentId = itemLinkField ? (Array.isArray(itemLinkField) ? itemLinkField[0] : itemLinkField) : null;

    if (!componentId) {
        const match = content.match(/^\[PLAN_COMMENT:item:([^\]]+)\]\s*/);
        if (match) {
            componentId = match[1];
            content = content.replace(/^\[PLAN_COMMENT:item:[^\]]+\]\s*/, '');
        }
    }
    const isTaskOnly = isTaskRoot(content);
    content = taskMessageText(content);
    const isIdea = fields.MessageType === 'idea' || content.startsWith('[IDEA]');

    return {
        id: record.id,
        senderId: fields.SenderID,
        senderName: fields.SenderName || 'Anonymous',
        content: content.replace(/^\[IDEA\]\s*/, ''),
        timestamp,
        parentMessageId: fields.ParentMessageID,
        reactions: parseReactions(fields.Reactions),
        isEdited: fields.IsEdited || false,
        isDeleted: fields.IsDeleted || false,
        isIdea,
        isTaskOnly, // holds a task's own thread; nobody wrote it as a chat
        componentId,
        isSent: fields.SenderID === currentUser?.id,
        replies: [],
        replyCount: 0
    };
}

function parseReactions(reactions) {
    if (!reactions) return {};
    if (typeof reactions === 'string') {
        try { return JSON.parse(reactions); } catch (e) { return {}; }
    }
    return reactions;
}

function buildThreads() {
    const messageMap = new Map();
    const topLevel = [];

    ucpMessages.forEach(msg => messageMap.set(msg.id, msg));

    ucpMessages.forEach(msg => {
        msg.replies = [];
        msg.replyCount = 0;
    });

    ucpMessages.forEach(msg => {
        if (msg.parentMessageId && messageMap.has(msg.parentMessageId)) {
            // A reply to a reply is part of the same thread (the task window can make these).
            const above = new Set([msg]);
            let parent = messageMap.get(msg.parentMessageId);
            while (parent && !above.has(parent)) {
                parent.replies.push(msg);
                parent.replyCount++;
                above.add(parent);
                parent = messageMap.get(parent.parentMessageId);
            }
        } else if (!msg.parentMessageId) {
            topLevel.push(msg);
        }
    });

    topLevel.forEach(msg => {
        msg.replies.forEach(reply => { reply.rootId = msg.id; });
        if (msg.replies.length > 0) {
            msg.replies.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
        }
    });

    // Sort chronologically for single-thread timeline
    topLevel.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

    ucpMessages = topLevel;
}

// ===== RENDERING =====

/**
 * Keep the tab labels in sync with the current context:
 *   • the plan tab (data-filter="all") shows the current plan's name, falling
 *     back to "Current Plan" when the plan is unnamed — this is the single,
 *     unified plan conversation.
 *   • the community tab (data-filter="global") shows the store name, falling
 *     back to "Global" when no store is active.
 */
function updateUCPTabLabels() {
    // The plan's name lives in the header, so long names never squeeze the tabs.
    const planName = (state.eventDetails?.combined?.get?.('eventName') || '').trim();
    const title = document.querySelector('#unified-chat-panel .ucp-title');
    if (title) {
        title.textContent = state.session?.id && planName ? planName : 'Conversations';
        title.title = title.textContent;
        const kicker = document.getElementById('ucp-kicker'); // names the panel when the title is the plan's
        if (kicker) kicker.hidden = title.textContent === 'Conversations';
    }
    updateTabCounts();
}

// Open chats / open tasks for the current scope (the whole plan, or the chosen item).
function updateTabCounts() {
    syncViewSelect();
}

// Item scope shown as a chip: "About: <item> ✕". The select stays the way to pick.
function updateScopeChip() {
    const bar = document.getElementById('ucp-attach-bar');
    if (!bar) return;
    bar.classList.toggle('is-scoped', !!selectedItemId);
    const clear = document.getElementById('ucp-attach-clear');
    if (clear) clear.hidden = !selectedItemId;
}

/** The task a chat or reply became, or null (also when that task is gone: then it is a chat again). */
function taskOfMessage(message) {
    return getTaskInProject((state.eventDetails.combined.get('_commentTaskLinks') || {})[message.id], state.session.id);
}

/** Open chats are the ones nobody has resolved or turned into a task. Tasks have their own view. */
function isThreadOpen(message) {
    if (taskOfMessage(message)) return false;
    const linked = (state.eventDetails.combined.get('_commentTaskLinks') || {})[message.id];
    if (linked) {
        const load = getProjectTaskLoadState(state.session.id);
        if (!load.loaded && !load.error) return false; // its task is still on its way
    }
    return !isThreadResolved(message.id);
}

const isTaskDone = task => ['completed', 'archived'].includes(task?.fields?.Status);

/** Resolved, or its task is completed or archived. Not while a reply in it is an unfinished task. */
function isThreadDone(message) {
    const task = taskOfMessage(message);
    if (!(task ? isTaskDone(task) : isThreadResolved(message.id))) return false;
    return !(message.replies || []).some(reply => { const own = taskOfMessage(reply); return own && !isTaskDone(own); });
}

/** Whether the current chat view (All or Open) lists this chat. */
function isThreadShown(message) {
    if (isThreadOpen(message)) return true;
    return isThreadDone(message) ? doneShown[currentViewChip()] : chatView === 'all';
}

/** Which messages are shown as tasks, to know when the conversation has to be drawn again. */
function tasksInConversation() {
    return ucpMessages.flatMap(m => [m, ...(m.replies || [])]).filter(taskOfMessage).map(m => m.id)
        .concat(ucpMessages.filter(m => !isThreadOpen(m)).map(m => `-${m.id}`))
        .concat(ucpMessages.filter(m => !isThreadShown(m)).map(m => `~${m.id}`)).join();
}

function followConversationTasks() {
    if (panelOpen && currentFilter === 'all' && drawnTasks !== null && tasksInConversation() !== drawnTasks) renderAround();
}

// The header's views: All · Tasks · Open · History.
function currentViewChip() {
    if (currentFilter === 'tasks') return 'tasks';
    if (currentFilter === 'history' || currentFilter === 'private') return currentFilter;
    return chatView === 'open' ? 'open' : 'all';
}

/** What the current view leaves out, with a way to bring back what is done. */
function buildViewChips({ done = 0, tasks = 0, hasNew = false } = {}) {
    syncViewSelect();
    const row = document.createElement('div');
    row.className = 'ucp-view-chips';
    if (!done && !tasks) return row;
    const note = document.createElement('span');
    note.className = 'ucp-view-note';
    note.textContent = `Hidden: ${[done && `${done} done`, tasks && `${tasks} now ${tasks === 1 ? 'a task' : 'tasks'}`].filter(Boolean).join(', ')}${hasNew ? ' · with new messages' : ''}`;
    row.appendChild(note);
    if (done) {
        const show = document.createElement('button');
        show.type = 'button';
        show.className = 'ucp-view-note-show';
        show.textContent = 'Show done';
        show.addEventListener('click', () => { setDoneShown(true); document.getElementById('ucp-done-toggle')?.focus({ preventScroll: true }); });
        row.appendChild(show);
    }
    return row;
}

function buildScopedItemHeader() {
    itemCollabScope = resolveItemScope(selectedItemId, itemCollabScope);
    return buildItemCollabHeader(selectedItemId, { scope: itemCollabScope, onChange: () => renderContent() });
}

// Item header (when scoped to an item) and the view chips, above every view.
function prependPanelTop(container, hidden) {
    const top = document.createDocumentFragment();
    if (selectedItemId) {
        top.appendChild(buildScopedItemHeader());
    }
    top.appendChild(buildViewChips(hidden));
    container.insertBefore(top, container.firstChild);
}

/** Something half-written or half-chosen in the list that drawing it again would lose. */
function isListInUse(container) {
    return !!container.querySelector('.ucp-edit-input, .ucp-emoji-picker.open, .ucp-more-menu, .ucp-pin-picker.open');
}

/**
 * Draw the list again because of something that happened elsewhere: what the person is
 * reading, and the button they are on, stay where they are. While they are in the middle
 * of something in the list, this waits.
 */
function renderAround() {
    clearTimeout(waitingDraw);
    const container = document.getElementById('ucp-content');
    if (!panelOpen || !container) return;
    if (isListInUse(container)) { waitingDraw = setTimeout(renderAround, 500); return; }
    if (shouldScrollToBottom || currentFilter !== 'all') { renderContent(); return; }

    const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 40;
    const scrollTop = container.scrollTop;
    const top = container.getBoundingClientRect().top;
    const reading = [...container.querySelectorAll('.ucp-msg[data-message-id], .ucp-reply[data-message-id]')].find(el => {
        const box = el.getBoundingClientRect();
        return box.height && box.top >= top;
    });
    const readingAt = reading ? { id: reading.dataset.messageId, y: reading.getBoundingClientRect().top } : null;
    const focused = container.contains(document.activeElement) ? document.activeElement : null;
    const focusedIn = focused?.closest('.ucp-reply[data-message-id], .ucp-msg[data-message-id]');
    const focusables = (el) => [...el.querySelectorAll('button, a, [tabindex]')];
    const focusAt = focusedIn ? { id: focusedIn.dataset.messageId, index: focusables(focusedIn).indexOf(focused), label: focused.textContent } : null;

    renderContent();

    const goTo = (y) => container.scrollTo({ top: y, behavior: 'instant' }); // not the panel's smooth scrolling
    goTo(atBottom ? container.scrollHeight : scrollTop);
    const again = !atBottom && readingAt && messageElement(readingAt.id);
    if (again) goTo(container.scrollTop + again.getBoundingClientRect().top - readingAt.y);
    const host = focusAt && messageElement(focusAt.id);
    if (host) {
        const all = focusables(host);
        const same = all[focusAt.index]?.textContent === focusAt.label ? all[focusAt.index] : all.find(el => el.textContent === focusAt.label);
        same?.focus({ preventScroll: true });
    }
}

function renderContent() {
    drawContent();
    markPicked();
    watchReading();
}

/** Chats are read when what others wrote in them has been on the screen. */
function watchReading() {
    const container = document.getElementById('ucp-content');
    if (!container) return;
    const planId = state.session?.id, me = getCurrentUser()?.id, seen = [];
    if (currentFilter === 'all') for (const el of container.querySelectorAll('.ucp-msg-header, .ucp-reply-header')) {
        const host = el.parentElement;
        const message = host.dataset?.messageId && findMessageById(host.dataset.messageId);
        // A chat that became a task only shows the task here.
        if (!message || message.senderId === me || (taskOfMessage(message) && !message.isTaskOnly)) continue;
        seen.push({ el, planId, chatId: message.rootId || message.id, at: message.timestamp });
    }
    markReadOnScreen(container, seen);
}

function drawContent() {
    const container = document.getElementById('ucp-content');
    if (!container) return;

    validateItemScope();
    if (messagesSessionId !== state.session?.id) ucpMessages = [];
    if (currentFilter === 'global') currentFilter = 'all'; // retired tab
    updateUCPTabLabels();
    updateScopeChip();
    updateViewControls();
    updateInputPlaceholder();

    // Tasks view has its own rendering path
    if (currentFilter === 'tasks') {
        const scrollTop = drawnView === 'tasks' ? container.scrollTop : 0;
        const archivedOpen = !!container.querySelector('details.ucp-tasks-group')?.open;
        drawnView = 'tasks';
        const hiddenTasks = renderTasksTab(container);
        prependPanelTop(container, { done: hiddenTasks });
        if (archivedOpen) container.querySelector('details.ucp-tasks-group')?.setAttribute('open', '');
        container.scrollTop = scrollTop;
        return;
    }
    drawnView = currentFilter;

    if (currentFilter === 'private') {
        document.getElementById('ucp-input-area').style.display = privatePerson ? '' : 'none';
        drawPrivate(container);
        return;
    }

    // Plan History view (read-only timeline of saved plan changes)
    if (currentFilter === 'history') {
        renderHistoryTab(container);
        prependPanelTop(container);
        return;
    }

    // Global tab (community reactions + comments) has its own rendering path
    if (currentFilter === 'global') {
        renderGlobalTab(container);
        return;
    }

    // Ensure input area is visible when NOT in tasks tab
    const inputArea = document.getElementById('ucp-input-area');
    if (inputArea) inputArea.style.display = '';

    container.innerHTML = '';


    let items = sourceFilter === 'community' && selectedItemId ? [] : ucpMessages;

    items = items.filter(messageMatchesScope);
    const scopedCount = items.length;
    const hidden = items.filter(msg => !isThreadShown(msg));
    const hiddenDone = hidden.filter(isThreadDone).length;
    items = items.filter(msg => !hidden.includes(msg));
    drawnTasks = tasksInConversation();
    const communityComments = selectedItemId ? communityCommentsForRecord(getRecordById(selectedItemId)) : [];
    const community = communityComments.length && sourceFilter !== 'plan'
        ? communityEntries(selectedItemId, communityComments, [...items, ...hidden.filter(taskOfMessage)]) : []; // nor the shared copy of a chat that is now a task
    prependPanelTop(container, { done: hiddenDone, tasks: hidden.length - hiddenDone,
        hasNew: hidden.some(msg => isNewMessage(msg) || (msg.replies || []).some(isNewMessage)) });
    if (communityComments.length > 0 || (selectedItemId && sourceFilter !== 'all')) container.appendChild(buildSourceFilter());
    const privately = sourceFilter === 'community' || chatView === 'open' ? [] : getPlanPrivateMessages(state.session?.id).filter(message => !selectedItemId || message.item === selectedItemId)
        .map(message => ({ ...message, isPrivate: true, timestamp: message.at, replies: [] }));
    const unsent = sourceFilter === 'community' ? [] : outgoing().filter(entry => !entry.parentId && messageMatchesScope(entry));
    items = [...items, ...community, ...privately].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp)).concat(unsent);
    if (items.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'ucp-empty';
        const text = scopedCount > 0
            ? (chatView === 'open' ? 'No open chats here. The rest are done or are tasks.' : 'Everything here is done.')
            : selectedItemId && sourceFilter === 'community'
                ? 'No community comments for this item yet.'
                : selectedItemId && sourceFilter === 'plan'
                    ? 'No plan chats here. Choose “All” to include community comments.'
                    : (selectedItemId ? 'No conversations for this item yet.' : getEmptyMessage());
        empty.innerHTML = `<span class="ucp-empty-icon">💬</span><div>${escapeHtml(text)}</div>`;
        container.appendChild(empty);
        return;
    }

    // Group messages by date for the timeline
    let lastDateLabel = '';
    let newDivider = null;
    items.forEach(msg => {
        const dateLabel = getDateLabel(msg.timestamp);
        if (dateLabel !== lastDateLabel) {
            const divider = document.createElement('div');
            divider.className = 'ucp-date-divider';
            divider.innerHTML = `<span>${dateLabel}</span>`;
            container.appendChild(divider);
            lastDateLabel = dateLabel;
        }
        if (!newDivider && !msg.isCommunity && !msg.isPrivate && !msg.isUnsent && isNewMessage(msg)) {
            newDivider = document.createElement('div');
            newDivider.className = 'ucp-new-divider';
            newDivider.innerHTML = '<span>New</span>';
            container.appendChild(newDivider);
        }
        container.appendChild(msg.isUnsent ? createUnsentEntry(msg) : msg.isPrivate ? createPrivateEntry(msg) : msg.isCommunity ? createCommunityEntry(msg) : createTimelineMessage(msg));
    });

    updateInputPlaceholder();

    // Scroll to the first new message if there is one, otherwise to the bottom
    if (shouldScrollToBottom) {
        container.scrollTop = newDivider && scrollToNewOnOpen
            ? Math.max(0, container.scrollTop + newDivider.getBoundingClientRect().top - container.getBoundingClientRect().top - 8)
            : container.scrollHeight;
        shouldScrollToBottom = false;
        scrollToNewOnOpen = false;
    }
}

/** A message from someone else that they hadn't read when they opened the panel; without an account, on this device. */
function isNewMessage(message) {
    if (!message || message.isDeleted || message.senderId === getCurrentUser()?.id) return false;
    if (newFrom?.planId === state.session?.id) {
        const since = newFrom.chats[message.rootId || message.id]?.since;
        return new Date(message.timestamp).getTime() > (since ? Date.parse(since) : newFrom.openedAt);
    }
    if (newSinceTime === null) return false;
    return new Date(message.timestamp).getTime() > newSinceTime;
}

function getDateLabel(timestamp) {
    const date = new Date(timestamp);
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);

    if (date.toDateString() === now.toDateString()) return 'Today';
    if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

// In the Tasks view the box at the bottom adds tasks; everywhere else it sends messages.
// What is half-written in one is kept for when the person comes back to it.
let composerMode = 'message'; // 'message' | 'task' | 'private:<person>'
const composerDrafts = { message: '', task: '' };

function updateComposerMode(input) {
    const mode = currentFilter === 'tasks' ? 'task' : currentFilter === 'private' && privatePerson ? `private:${privatePerson}` : 'message';
    if (mode === 'task') document.getElementById('ucp-input-area').style.display = cannotEditPlan() ? 'none' : '';
    if (mode === composerMode) return;
    composerDrafts[composerMode] = input.value;
    composerMode = mode;
    input.value = composerDrafts[mode] || '';
    const adding = mode === 'task';
    document.getElementById('ucp-input-area').classList.toggle('is-private', mode.startsWith('private:'));
    document.getElementById('ucp-input-area').classList.toggle('is-adding-task', adding);
    input.setAttribute('aria-label', adding ? 'New task' : 'Message');
    const send = document.querySelector('#ucp-message-form .ucp-send-btn');
    if (send) { const label = adding ? 'Add task' : 'Send'; send.title = mode.startsWith('private:') ? label : `${label} (hold for more)`; send.setAttribute('aria-label', label); }
    autoSizeComposer(input);
}

function updateInputPlaceholder() {
    const input = document.getElementById('ucp-message-input');
    if (!input) return;
    updateComposerMode(input);
    if (composerMode === 'task') {
        input.placeholder = selectedItemId ? `Add a task for ${getRecordById(selectedItemId)?.fields?.Name || 'this item'}...` : 'Add a task...';
        return;
    }

    if (composerMode.startsWith('private:')) {
        input.placeholder = `Write to ${personName(privatePerson)} only...`;
        return;
    }

    if (selectedItemId && currentFilter === 'all') {
        const name = getRecordById(selectedItemId)?.fields?.Name || 'this item';
        input.placeholder = `Message the plan about ${name}...`;
        return;
    }
    // v3.8 Phase 3: Show focus item context in placeholder
    if (state.stream?.isActive && state.stream?.focusItemId && currentFilter === 'all') {
        const record = getRecordById(state.stream.focusItemId);
        const name = record?.fields?.Name || 'focused item';
        input.placeholder = `Message about ${name}...`;
        return;
    }

    input.placeholder = 'Message the team...';
}

function getEmptyMessage() {
    switch (currentFilter) {
        default: return 'No conversations yet. Say hello!';
    }
}

// ===== Item scope: community comments in the combined timeline =====

function buildSourceFilter() {
    const row = document.createElement('div');
    row.className = 'ucp-source-filter';
    row.setAttribute('role', 'radiogroup');
    row.setAttribute('aria-label', 'Show comments from');
    for (const [value, label] of [['all', 'Both sources'], ['plan', '👥 This plan'], ['community', '🌐 Community']]) {
        const lab = document.createElement('label');
        lab.innerHTML = `<input type="radio" name="ucp-source-filter" value="${value}"${sourceFilter === value ? ' checked' : ''}> ${label}`;
        lab.querySelector('input').addEventListener('change', () => { sourceFilter = value; renderContent(); });
        row.appendChild(lab);
    }
    return row;
}

function communityEntries(recordId, comments, visibleMessages) {
    const visibleIds = new Set(visibleMessages
        .filter(message => message.componentId === recordId && !message.parentMessageId && !message.isDeleted)
        .map(message => message.id));
    return comments.filter(comment => comment.parentId == null &&
        (!comment.linkedMessageId || !visibleIds.has(comment.linkedMessageId))).map(c => ({
        isCommunity: true, recordId, id: c.id, senderName: c.author, content: c.text,
        timestamp: c.at || new Date(0).toISOString(), userId: c.userId ?? null,
        replies: comments.filter(r => r.parentId === c.id)
    }));
}

/**
 * Reply / Edit for a community comment in the timeline (community entries and
 * the community side of a shared plan chat). Replies post to the community
 * thread; Edit is offered to the comment's author only.
 */
function buildCommunityCommentActions(recordId, comment, bodyEl, host, { canReply = true, replyLabel = '↩ Reply' } = {}) {
    const actions = document.createElement('div');
    actions.className = 'ucp-actions ucp-community-actions';
    const refresh = () => {
        window.dispatchEvent(new CustomEvent('collab-updated', { detail: { kind: 'item', id: recordId } }));
        renderContent();
    };
    const inlineEditor = (initial, saveLabel, onSave, onCancel) => {
        const wrap = document.createElement('div');
        wrap.className = 'ucp-edit-actions ucp-community-composer';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'ucp-edit-input';
        input.value = initial;
        const save = document.createElement('button');
        save.type = 'button';
        save.className = 'ucp-edit-save';
        save.textContent = saveLabel;
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'ucp-edit-cancel';
        cancel.textContent = 'Cancel';
        const submit = async () => {
            const text = input.value.trim();
            if (!text) { input.focus(); return; }
            save.disabled = true;
            const ok = await onSave(text);
            save.disabled = false;
            if (ok) refresh();
        };
        save.addEventListener('click', (e) => { e.stopPropagation(); submit(); });
        cancel.addEventListener('click', (e) => { e.stopPropagation(); onCancel(); });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); submit(); }
            if (e.key === 'Escape') onCancel();
        });
        wrap.append(input, save, cancel);
        setTimeout(() => input.focus(), 0);
        return wrap;
    };

    if (canReply) {
        const replyBtn = document.createElement('button');
        replyBtn.type = 'button';
        replyBtn.className = 'ucp-action-btn ucp-community-reply-btn';
        replyBtn.textContent = replyLabel;
        let composer = null;
        replyBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (composer) { composer.remove(); composer = null; return; }
            composer = inlineEditor('', 'Reply', async (text) => {
                const created = await replyToCommunityComment(recordId, comment.id, text);
                if (!created) showToast('Could not post your reply.', 2500, 'error');
                return !!created && !created.held;
            }, () => { composer?.remove(); composer = null; });
            composer.querySelector('input').placeholder = 'Reply to the community…';
            host.appendChild(composer);
        });
        actions.appendChild(replyBtn);
    }

    if (isOwnCommunityComment(comment) && bodyEl) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'ucp-action-btn';
        editBtn.textContent = '✏️ Edit';
        editBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (bodyEl.querySelector('.ucp-edit-input')) return;
            const original = bodyEl.innerHTML;
            bodyEl.innerHTML = '';
            bodyEl.appendChild(inlineEditor(comment.text ?? comment.content ?? '', 'Save', async (text) => {
                const ok = await editCommunityComment(recordId, comment.id, text);
                if (!ok) { showToast('Could not save that edit.', 2500, 'error'); return false; }
                // A shared plan chat follows its community copy; reload it too.
                if (comment.linkedMessageId) loadPanelData().catch(() => {});
                return true;
            }, () => { bodyEl.innerHTML = original; }));
        });
        actions.appendChild(editBtn);
    }
    return actions.childElementCount ? actions : null;
}

function createCommunityEntry(entry) {
    const el = document.createElement('div');
    el.className = 'ucp-msg ucp-msg-community';
    const supFor = (c) => collabSupHTML('ccomment', `${entry.recordId}::${c.id}`, `${c.senderName || c.author}'s comment`);
    el.innerHTML = `
        <div class="ucp-msg-header">
            <span class="ucp-shared-badge ucp-community-label">Community</span>
            ${profileIconHTML(entry.userId, entry.senderName, 'ucp-msg-icon')}<span class="ucp-msg-sender">${escapeHtml(entry.senderName)}</span>${supFor(entry)}
            <span class="ucp-msg-time">${formatTime(entry.timestamp)}</span>
        </div>
        <div class="ucp-msg-body">${formatMessageContent(entry.content)}</div>`;
    const entryActions = buildCommunityCommentActions(entry.recordId, entry, el.querySelector('.ucp-msg-body'), el);
    if (entryActions) el.appendChild(entryActions);
    for (const reply of entry.replies) {
        const r = document.createElement('div');
        r.className = 'ucp-community-reply';
        r.innerHTML = `
            <div class="ucp-msg-header">
                ${profileIconHTML(reply.userId, reply.author, 'ucp-msg-icon')}<span class="ucp-msg-sender">${escapeHtml(reply.author)}</span>${collabSupHTML('ccomment', `${entry.recordId}::${reply.id}`, `${reply.author}'s reply`)}
                <span class="ucp-msg-time">${formatTime(reply.at)}</span>
            </div>
            <div class="ucp-msg-body">${formatMessageContent(reply.text)}</div>`;
        const replyActions = buildCommunityCommentActions(entry.recordId, reply, r.querySelector('.ucp-msg-body'), r, { canReply: false });
        if (replyActions) r.appendChild(replyActions);
        el.appendChild(r);
    }
    return el;
}

function showEmptyState(message) {
    const container = document.getElementById('ucp-content');
    if (!container) return;
    container.innerHTML = `
        <div class="ucp-empty">
            <span class="ucp-empty-icon">💬</span>
            <div>${escapeHtml(message)}</div>
        </div>
    `;
}

// ===== TIMELINE MESSAGE RENDERING =====

function createTimelineMessage(message) {
    const currentUser = getCurrentUser();
    const isOwn = message.senderId === currentUser?.id;
    const el = document.createElement('div');

    // Check if this message has a linked task that is completed
    const linksObj = state.eventDetails.combined.get('_commentTaskLinks') || {};
    const linkedTaskId = linksObj[message.id];
    const linkedTask = getTaskInProject(linkedTaskId, state.session.id);
    const isTaskCompleted = linkedTask?.fields?.Status === 'completed';

    let classes = 'ucp-msg';
    if (isOwn) classes += ' ucp-msg-own';
    if (message.componentId) classes += ' ucp-msg-comment';
    if (message.isIdea) classes += ' ucp-msg-idea';
    if (isTaskCompleted) classes += ' ucp-msg-task-completed';
    if (isNewMessage(message)) classes += ' ucp-msg-new';
    else if ((message.replies || []).some(isNewMessage)) classes += ' ucp-msg-new-reply';
    const isResolved = !linkedTaskId && !message.parentMessageId && isThreadResolved(message.id);
    if (isResolved) classes += ' ucp-msg-resolved';
    el.className = classes;
    el.dataset.messageId = message.id;
    makePickable(el, message, linkedTask, linkedTaskId);
    if (selectedItemId) {
        const scopeMark = document.createElement('span');
        scopeMark.className = 'ucp-msg-scope-mark';
        scopeMark.title = 'This plan';
        scopeMark.textContent = '👥';
        el.appendChild(scopeMark);
    }

    // Context badge for item comments (nested inline)
    if (message.componentId) {
        const record = getRecordById(message.componentId);
        const itemName = record?.fields?.Name || 'Item';
        const badge = document.createElement('div');
        badge.className = 'ucp-msg-context';
        badge.innerHTML = `<span class="ucp-context-icon">📎</span> <span class="ucp-context-name">${escapeHtml(itemName)}</span>`;
        el.appendChild(badge);
    }

    if (message.isIdea) {
        const badge = document.createElement('div');
        badge.className = 'ucp-msg-context ucp-msg-context-idea';
        badge.innerHTML = `<span class="ucp-context-icon">💡</span> <span class="ucp-context-name">Idea</span>`;
        el.appendChild(badge);
    }

    // Message header: sender + time
    const header = document.createElement('div');
    header.className = 'ucp-msg-header';
    header.innerHTML = `
        ${profileIconHTML(message.senderId, message.senderName, 'ucp-msg-icon')}<span class="ucp-msg-sender">${escapeHtml(message.senderName)}</span>${linkedTask ? collabSupHTML('task', linkedTask.id, linkedTask.fields?.Name || 'this task') : message.isDeleted ? '' : collabSupHTML('message', message.id, `${message.senderName}'s message`)}
        <span class="ucp-msg-time">${formatTime(message.timestamp)}</span>${messageTags(message)}
    `;
    el.appendChild(header);

    // Message body
    const body = document.createElement('div');
    body.className = 'ucp-msg-body';
    body.dataset.messageId = message.id;
    body.hidden = !!linkedTask; // the task names it now; what was written is in the task's discussion
    if (message.isDeleted) {
        body.innerHTML = '<em class="ucp-deleted-text">This message was deleted</em>';
    } else {
        body.innerHTML = withMentions(message.content, formatMessageContent);
        if (message.isEdited) {
            body.innerHTML += ' <span class="ucp-edited-tag">(edited)</span>';
        }
    }
    el.appendChild(body);

    // Shared with the community: one linked comment, visible in both places.
    const sharedComment = message.componentId && !message.parentMessageId ? findSharedComment(message.componentId, message.id) : null;
    if (sharedComment && !message.isDeleted && (!selectedItemId || sourceFilter !== 'plan')) {
        const badge = document.createElement('div');
        badge.className = 'ucp-shared-badge';
        badge.textContent = '🌐 Shared with community';
        if (linkedTask && isOwn) { // a task has no ⋯ menu to do this from
            const stop = document.createElement('button');
            stop.type = 'button';
            stop.className = 'ucp-action-btn';
            stop.textContent = 'Stop sharing';
            stop.addEventListener('click', () => toggleSharing(message, true));
            badge.append(' ', stop);
        }
        el.appendChild(badge);
        const communityReplies = communityCommentsForRecord(getRecordById(message.componentId)).filter(c => c.parentId === sharedComment.id);
        for (const reply of communityReplies) {
            const r = document.createElement('div');
            r.className = 'ucp-community-reply';
            r.innerHTML = `<div class="ucp-msg-header"><span class="ucp-msg-scope" title="Community">🌐</span>${profileIconHTML(reply.userId, reply.author, 'ucp-msg-icon')}<span class="ucp-msg-sender">${escapeHtml(reply.author)}</span>${collabSupHTML('ccomment', `${message.componentId}::${reply.id}`, `${reply.author}'s reply`)}<span class="ucp-msg-time">${formatTime(reply.at)}</span></div><div class="ucp-msg-body">${formatMessageContent(reply.text)}</div>`;
            const replyActions = buildCommunityCommentActions(message.componentId, reply, r.querySelector('.ucp-msg-body'), r, { canReply: false });
            if (replyActions) r.appendChild(replyActions);
            el.appendChild(r);
        }
        // Community members reply in the community thread; plan replies (↩ Reply below) stay in the plan.
        const communityReply = buildCommunityCommentActions(message.componentId, sharedComment, null, el, { replyLabel: '🌐 Reply to community' });
        if (communityReply) el.appendChild(communityReply);
    }

    const guestBadge = message.isDeleted ? null : guestVisibilityBadge('message', message.id);
    if (guestBadge) el.appendChild(guestBadge);

    // Task link badge - shows when this message has been turned into a task
    const linkedTaskBadge = createTaskLinkBadge(message);
    if (linkedTaskBadge) {
        el.appendChild(linkedTaskBadge);
    }

    if (isResolved) {
        const info = getResolvedThreads()[message.id] || {};
        const resolvedBadge = document.createElement('div');
        resolvedBadge.className = 'ucp-resolved-badge';
        resolvedBadge.textContent = `✓ Resolved${info.byName ? ` by ${info.byName}` : ''}`;
        el.appendChild(resolvedBadge);
    }

    // Reactions row
    if (message.reactions && Object.keys(message.reactions).length > 0) {
        el.appendChild(createReactionsRow(message));
    }

    // Actions row (Reply, React, ⋯). A task's own controls do these.
    if (!message.isDeleted && message.id && !linkedTask) {
        el.appendChild(createActionsRow(message, isOwn));
        if (noticesShown === message.id && seesPlanNotices()) el.appendChild(buildThreadNotices(message, noticesAbout(message)));
    }

    // Sub-thread: replies (only created when message has replies)
    if (message.replyCount > 0) {
        el.appendChild(createSubThread(message));
    }
    for (const reply of outgoing()) if (reply.parentId === message.id) el.appendChild(createUnsentEntry(reply));

    return el;
}

function createReactionsRow(message) {
    const currentUser = getCurrentUser();
    const row = document.createElement('div');
    row.className = 'ucp-reactions';
    let hasActivePills = false;
    for (const [emoji, users] of Object.entries(message.reactions || {})) {
        if (users && users.length > 0) {
            hasActivePills = true;
            const badge = document.createElement('button');
            badge.className = 'ucp-reaction';
            const hasReacted = users.includes(currentUser?.id);
            if (hasReacted) badge.classList.add('reacted');
            badge.innerHTML = `${escapeHtml(emoji)} <span class="ucp-reaction-count">${users.length}</span>`;
            badge.title = `${users.length} reaction${users.length !== 1 ? 's' : ''}`;
            badge.addEventListener('click', (e) => {
                e.stopPropagation();
                toggleReaction(message.id, emoji, !hasReacted);
            });
            row.appendChild(badge);
        }
    }
    if (hasActivePills && !message.isDeleted) {
        const addBtn = document.createElement('button');
        addBtn.className = 'ucp-reaction ucp-reaction-add';
        addBtn.innerHTML = '+😀';
        addBtn.title = 'Add reaction';
        addBtn.setAttribute('aria-label', 'Add reaction');
        addBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const host = row.closest('.ucp-msg, .ucp-reply');
            const actions = host?.querySelector(':scope > .ucp-actions:not(.ucp-community-actions)');
            if (actions) openReactionPicker(actions, message.id);
            else openCollabReactions('message', message.id);
        });
        row.appendChild(addBtn);
    }
    return row;
}

const noticesAbout = message => ({ guestsSee: isVisibleToGuests('message', message.id), chatName: taskNameFor(message.content).replace(/^https?:\/\/\S+$/, 'Photo or link') || 'Message' });

async function toggleSharing(message, shared) {
    const ok = shared
        ? await unsharePlanMessage(message.componentId, message.id)
        : !!(await sharePlanMessage(message.componentId, message));
    showToast(ok ? (shared ? 'No longer shared with the community.' : 'Shared with the community. Edits stay in sync.') : 'Could not update sharing.', 2500, ok ? 'success' : 'error');
    window.dispatchEvent(new CustomEvent('collab-updated', { detail: { kind: 'item', id: message.componentId } }));
    renderContent();
}

function createActionsRow(message, isOwn) {
    const actions = document.createElement('div');
    actions.className = 'ucp-actions';
    actions.style.position = 'relative';

    // Always-visible quick actions: Reply and React.
    const replyBtn = document.createElement('button');
    replyBtn.className = 'ucp-action-btn';
    replyBtn.innerHTML = '↩ Reply';
    replyBtn.addEventListener('click', () => startReply(message));
    actions.appendChild(replyBtn);

    const reactBtn = document.createElement('button');
    reactBtn.className = 'ucp-action-btn ucp-react-btn';
    reactBtn.innerHTML = '😀 React';
    reactBtn.title = 'Add reaction';
    reactBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openReactionPicker(actions, message.id);
    });
    actions.appendChild(reactBtn);
    const bell = message.parentMessageId ? null : buildThreadBell(message, { ...noticesAbout(message), opened: noticesShown === message.id,
        onToggle: () => { noticesShown = noticesShown === message.id ? null : message.id; renderAround(); } });
    if (bell) actions.appendChild(bell);

    // Everything else lives in a ⋯ menu.
    const linksObj = state.eventDetails.combined.get('_commentTaskLinks') || {};
    const linkedTaskId = linksObj[message.id];
    const hasLinkedTask = !!linkedTaskId;
    const menuItems = [];
    if (isOwn) menuItems.push({ label: '✏️ Edit', run: () => startEditMessage(message) });
    if (!message.parentMessageId && !cannotEditPlan()) menuItems.push(
        { label: '▲ Organize…', run: () => organizeEntries([entryForMessage(message)], { trigger: actions.querySelector('.ucp-more-btn') }) },
        { label: '✓ Select', run: () => startSelecting([message.id]) });
    if (!isOwn && privatePeople().some(person => person.id === message.senderId)) menuItems.push({ label: '🔒 Reply privately', run: () => openPrivateConversation(message.senderId) });
    const sharing = message.parentMessageId ? null : guestSharingAction('message', message.id);
    if (sharing) menuItems.push(sharing);
    if (hasLinkedTask || !cannotEditPlan()) menuItems.push({
        label: hasLinkedTask ? '☑ View task' : '☑ Turn into task',
        run: () => openTaskModalFromMessage(message)
    });
    // Top-level chat threads stay open until someone resolves them; threads turned
    // into a task follow that task's status instead.
    if (!hasLinkedTask && !message.parentMessageId && !cannotEditPlan()) {
        const resolved = isThreadResolved(message.id);
        menuItems.push({
            label: resolved ? '↺ Reopen chat' : '✓ Mark resolved',
            run: () => { setThreadResolved(message.id, !resolved, getCurrentUser()); renderContent(); }
        });
        if (!resolved) menuItems.push({
            label: '📁 Move chat…',
            run: async () => (await import('./moveChatDialog.js')).showMoveChatDialog(message, {
                shared: !!(message.componentId && findSharedComment(message.componentId, message.id)),
                trigger: actions.querySelector('.ucp-more-btn')
            })
        });
    }
    // Chats live in the plan; a chat about an item can also be shared with the
    // community. It stays one linked comment: edits and removal follow it.
    if (!message.parentMessageId && message.componentId && isOwn) {
        const shared = !!findSharedComment(message.componentId, message.id);
        menuItems.push({
            label: shared ? '🌐 Stop sharing with community' : '🌐 Share with community',
            run: () => toggleSharing(message, shared)
        });
    }
    if (state.stream?.isActive) {
        menuItems.push({
            label: message.componentId ? '📌 Change pinned item' : '📌 Pin to item',
            run: () => showPinPicker(message.id, actions)
        });
    }

    if (menuItems.length) actions.appendChild(createMoreButton(actions, menuItems));

    // Keep actions row visible when a task is linked
    if (hasLinkedTask) {
        actions.classList.add('has-linked-task');
    }

    return actions;
}

/** The ⋯ button and its menu. Items are { label, run }. */
function createMoreButton(actions, menuItems) {
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'ucp-action-btn ucp-more-btn';
    moreBtn.innerHTML = '⋯';
    moreBtn.title = 'More actions';
    moreBtn.setAttribute('aria-label', 'More actions');
    moreBtn.setAttribute('aria-haspopup', 'menu');
    moreBtn.setAttribute('aria-expanded', 'false');
    moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const existing = actions.querySelector('.ucp-more-menu');
        closeMessageMenus();
        if (existing) return;
        const menu = document.createElement('div');
        menu.className = 'ucp-more-menu';
        menu.setAttribute('role', 'menu');
        for (const item of menuItems) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ucp-more-item';
            btn.setAttribute('role', 'menuitem');
            btn.textContent = item.label;
            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                closeMessageMenus();
                item.run();
            });
            menu.appendChild(btn);
        }
        actions.appendChild(menu);
        actions.classList.add('menu-open');
        moreBtn.setAttribute('aria-expanded', 'true');
        menu.querySelector('button')?.focus();
    });
    return moreBtn;
}

function closeMessageMenus() {
    document.querySelectorAll('#unified-chat-panel .ucp-more-menu').forEach(menu => {
        const row = menu.parentElement;
        row?.classList.remove('menu-open');
        row?.querySelector('.ucp-more-btn')?.setAttribute('aria-expanded', 'false');
        menu.remove();
    });
}

function showAudienceNote() {
    const note = document.getElementById('ucp-audience-note');
    if (!note) return;
    note.textContent = audienceNote();
    note.hidden = !note.textContent;
}

// ===== TASK LINE =====

/** The task a chat or reply was turned into, shown on its card. Null when there is none. */
function createTaskLinkBadge(message) {
    const linkedTaskId = (state.eventDetails.combined.get('_commentTaskLinks') || {})[message.id];
    return linkedTaskId ? createTaskLine(linkedTaskId) : null;
}

/** A message's element in the panel, whether it is a chat or a reply. */
function messageElement(id) {
    return document.querySelector(`#ucp-content :is(.ucp-msg, .ucp-reply)[data-message-id="${CSS.escape(id)}"]`);
}

/**
 * Listen for task-created-from-message and task-updated events to update the UCP UI in real-time.
 * This avoids needing a full re-render when a task is created or updated from a message.
 */
function setupTaskCreationListener() {
    window.addEventListener('plan-access-changed', () => { showAudienceNote(); if (panelOpen) renderContent(); });
    showAudienceNote();
    window.addEventListener('task-discussion-updated', () => refreshUnifiedChatPanel());
    document.addEventListener('task-collaborators-changed', ({ detail }) => {
        if (panelOpen && currentFilter === 'tasks' && state.session.id === detail.planId) renderContent();
    });
    window.addEventListener('task-conversation-moved', ({ detail }) => {
        conversationMoveRevision++;
        const removed = new Set(detail.movedMessageIds);
        ucpMessages = ucpMessages.flatMap(message => [message, ...message.replies]).filter(message => !removed.has(message.id));
        buildThreads();
        if (panelOpen) renderAround();
    });
    // Handle new task created from a message
    window.addEventListener('task-created-from-message', (e) => {
        const { messageId, taskId, task } = e.detail;
        addTaskLineToMessage(messageId, taskId);
        // Bidirectional: sync task's LinkedItem to the message's context badge
        syncMessageContextFromTask(messageId, task);
        refreshTaskCards();
    });

    // Handle task updated (name/status changed)
    window.addEventListener('task-updated-in-chat', (e) => {
        const { taskId, task } = e.detail;
        // Bidirectional: sync task's LinkedItem to any linked message's context badge
        const linksObj = state.eventDetails.combined.get('_commentTaskLinks') || {};
        const linkedMessageId = Object.keys(linksObj).find(msgId => linksObj[msgId] === taskId);
        if (linkedMessageId) {
            syncMessageContextFromTask(linkedMessageId, task);
        }
        refreshTaskCards();
    });

    // When tasks finish loading, cards that were drawn before then fill in.
    window.addEventListener('tasks-state-updated', refreshTaskCards);
}

/** Show the task on the card of the message it was just made from. */
function addTaskLineToMessage(messageId, taskId) {
    const msgEl = messageElement(messageId);
    if (!msgEl) return;
    const line = createTaskLine(taskId);
    const existing = msgEl.querySelector(':scope > .task-line');
    if (existing) existing.replaceWith(line);
    else msgEl.querySelector(':scope > .ucp-msg-body, :scope > .ucp-reply-body')?.after(line);
    msgEl.querySelector(':scope > .ucp-actions')?.classList.add('has-linked-task');
}

/** Task lines and the look of finished chats, without drawing the conversation again. */
function refreshTaskCards() {
    refreshTaskLines();
    const links = state.eventDetails.combined.get('_commentTaskLinks') || {};
    document.querySelectorAll('#ucp-content .ucp-msg[data-message-id]').forEach(el => {
        const task = getTaskInProject(links[el.dataset.messageId], state.session.id);
        el.classList.toggle('ucp-msg-task-completed', task?.fields?.Status === 'completed');
    });
    if (panelOpen && currentFilter === 'tasks') renderContent();
    else followConversationTasks();
}

/**
 * Sync a message's context badge (plan item attachment) from its linked task's LinkedItem.
 * If the task has a LinkedItem and the message doesn't have a context badge, add one.
 * If the task's LinkedItem changed, update the badge.
 * @param {string} messageId - The message ID
 * @param {Object} task - The task record
 */
function syncMessageContextFromTask(messageId, task) {
    const linkedItemId = task?.fields?.LinkedItem?.[0] || null;
    if (!linkedItemId) return;

    const msgEl = document.querySelector(`.ucp-msg[data-message-id="${messageId}"]`);
    if (!msgEl) return;

    const record = getRecordById(linkedItemId);
    const itemName = record?.fields?.Name || 'Item';

    // Check if a context badge already exists
    let contextBadge = msgEl.querySelector('.ucp-msg-context');
    if (contextBadge) {
        // Update existing badge name
        const nameEl = contextBadge.querySelector('.ucp-context-name');
        if (nameEl) nameEl.textContent = itemName;
    } else {
        // Create a new context badge and insert before the header
        contextBadge = document.createElement('div');
        contextBadge.className = 'ucp-msg-context';
        contextBadge.innerHTML = `<span class="ucp-context-icon">📎</span> <span class="ucp-context-name">${escapeHtml(itemName)}</span>`;
        const header = msgEl.querySelector('.ucp-msg-header');
        if (header) {
            msgEl.insertBefore(contextBadge, header);
        } else {
            msgEl.prepend(contextBadge);
        }
    }

    // Also update the in-memory message's componentId so subsequent renders are correct
    const msg = ucpMessages.find(m => m.id === messageId);
    if (msg && !msg.componentId) {
        msg.componentId = linkedItemId;
    }
}

// ===== TASKS TAB =====

/**
 * Render the Tasks tab content — shows all tasks for the current project
 * grouped by status with color-coded badges.
 * @param {HTMLElement} container - The UCP content container
 */
// ===== PLAN HISTORY TAB =====

const HISTORY_TTL_MS = 30 * 1000;
// Kinds of change History can be narrowed to, and the recorded types in each.
const HISTORY_FILTERS = {
    items: { label: 'Items', types: ['item', 'order', 'status', 'reaction'] },
    tasks: { label: 'Tasks', types: ['task'] },
    chats: { label: 'Chats', types: ['chat'] },
    details: { label: 'Details & people', types: ['details', 'group', 'guests'] }
};
let historyCache = { sessionId: null, entries: null, fetchedAt: 0, error: false };
let historyRequest = null;

function loadPlanHistory(force = false, more = false) {
    const sessionId = state.session?.id;
    if (!sessionId) return Promise.resolve();
    const token = localStorage.getItem('jwt');
    if (!token) return Promise.resolve();
    const sameHistory = historyCache.sessionId === sessionId && historyCache.token === token;
    if (!sameHistory) historyCache = { sessionId, token, entries: null, fetchedAt: 0 };
    const fresh = Date.now() - historyCache.fetchedAt < HISTORY_TTL_MS;
    if (!force && !more && fresh) return Promise.resolve();
    if (historyRequest?.sessionId === sessionId && historyRequest.token === token) return historyRequest.promise;
    const params = new URLSearchParams({ sessionId });
    if (more && historyCache.nextCursor) params.set('cursor', historyCache.nextCursor);
    const active = { sessionId, token };
    const isActive = () => historyRequest === active && state.session?.id === sessionId && localStorage.getItem('jwt') === token;
    active.promise = fetch(`/api/plan-history?${params}`, { headers: { Authorization: `Bearer ${token}` } })
        .then(res => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
        .then(data => {
            if (!isActive()) return;
            const entries = Array.isArray(data.entries) ? data.entries : [];
            historyCache = { sessionId, token, entries: more ? [...(historyCache.entries || []), ...entries] : entries,
                fetchedAt: Date.now(), coverage: data.coverage, nextCursor: data.nextCursor };
        })
        .catch(error => {
            if (!isActive()) return;
            const denied = ['401', '403'].includes(error.message);
            historyCache = { sessionId, token, entries: denied ? null : historyCache.entries,
                fetchedAt: Date.now(), error: true, denied };
        })
        .finally(() => {
            if (historyRequest !== active) return;
            historyRequest = null;
            if (panelOpen && currentFilter === 'history' && state.session?.id === sessionId) renderContent();
        });
    historyRequest = active;
    return active.promise;
}


function renderHistoryTab(container) {
    container.innerHTML = '';
    const inputArea = document.getElementById('ucp-input-area');
    if (inputArea) inputArea.style.display = 'none';

    const sessionId = state.session?.id;
    if (!sessionId) {
        showEmptyState(planText('Nothing has happened in this {plan} yet'));
        return;
    }
    const token = localStorage.getItem('jwt');
    if (!token) {
        historyCache = { sessionId: null, entries: null, fetchedAt: 0 };
        container.innerHTML = '<div class="ucp-empty">Sign in to see plan history.</div>';
        return;
    }
    const cached = historyCache.sessionId === sessionId && historyCache.token === token ? historyCache.entries : null;
    loadPlanHistory();
    if (!cached) {
        container.innerHTML = historyCache.error && historyCache.sessionId === sessionId
            ? `<div class="ucp-empty">${historyCache.denied ? 'Plan history is only available to authorized collaborators.' : 'Unable to load plan history.'}</div>`
            : '<div class="ucp-loading">Loading plan history...</div>';
        return;
    }

    const entries = cached
        .map(entry => ({
            ...entry,
            changes: (Array.isArray(entry.changes) ? entry.changes : [])
                .filter(change => (!selectedItemId || change.itemId === selectedItemId)
                    && (!historyFilter || HISTORY_FILTERS[historyFilter].types.includes(change.type || 'item')))
        }))
        .filter(entry => entry.changes.length > 0);

    const intro = document.createElement('div');
    intro.className = 'ucp-history-intro';
    intro.textContent = selectedItemId
        ? 'Recorded changes to this item, newest first.'
        : 'Recorded changes to this plan, newest first.';
    container.appendChild(intro);

    const coverage = document.createElement('div');
    coverage.className = 'ucp-history-intro';
    coverage.textContent = historyCache.coverage === 'unverified'
        ? 'One or more saves could not be verified. This history may have gaps.'
        : historyCache.coverage === 'legacy' ? 'Older summaries are incomplete and cannot rebuild the plan.'
            : 'Replay covers recorded changes from the starting snapshot. Some activity may not be included.';
    container.appendChild(coverage);

    if (entries.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'ucp-empty';
        empty.innerHTML = `<span class="ucp-empty-icon">🕘</span><div>${selectedItemId || historyFilter ? 'No changes like this on the loaded pages.' : 'No recorded changes yet.'}</div>`;
        container.appendChild(empty);
    }

    let lastDateLabel = '';
    for (const entry of entries) {
        const dateLabel = getDateLabel(entry.createdAt);
        if (dateLabel !== lastDateLabel) {
            const divider = document.createElement('div');
            divider.className = 'ucp-date-divider';
            divider.innerHTML = `<span>${escapeHtml(dateLabel)}</span>`;
            container.appendChild(divider);
            lastDateLabel = dateLabel;
        }
        const el = document.createElement('div');
        el.className = 'ucp-history-entry';
        const isMe = entry.userId && entry.userId === state.session?.user?.id;
        const who = isMe ? 'You' : (entry.userName || state.session?.userProfiles?.get?.(entry.userId) || 'A collaborator');
        el.innerHTML = `
            <div class="ucp-history-head">
                <span class="ucp-history-who">${escapeHtml(who)}</span>
                <span class="ucp-history-time">${formatTime(entry.createdAt)}</span>
            </div>
            <ul class="ucp-history-changes">
                ${entry.changes.map(change => `<li class="ucp-history-change ucp-history-${escapeHtml(change.type || 'item')}">${escapeHtml(change.text)}</li>`).join('')}
            </ul>
            ${entry.kind === 'legacy' ? '<div class="ucp-history-merged">Legacy summary · not replayable</div>' : ''}
            ${entry.merged ? '<div class="ucp-history-merged" title="Saved on top of newer changes from another device">Merged with other recent changes</div>' : ''}
        `;
        const withMessages = !historyFilter || historyFilter === 'chats';
        for (const revision of withMessages && entry.revisions || []) {
            if (!revision.previousText || (selectedItemId && revision.itemId !== selectedItemId)) continue;
            const details = document.createElement('details');
            const summary = document.createElement('summary');
            summary.textContent = 'Previous message text';
            const text = document.createElement('div');
            text.textContent = revision.previousText;
            text.style.whiteSpace = 'pre-wrap';
            details.append(summary, text);
            el.appendChild(details);
        }
        for (const message of withMessages && entry.liveMessages || []) {
            const text = document.createElement('div');
            text.textContent = message;
            el.appendChild(text);
        }
        container.appendChild(el);
    }
    if (historyCache.nextCursor) {
        const loadMore = document.createElement('button');
        loadMore.type = 'button';
        loadMore.className = 'ucp-action-btn';
        loadMore.textContent = 'Load older history';
        loadMore.addEventListener('click', () => {
            loadMore.disabled = true;
            loadPlanHistory(false, true);
        });
        container.appendChild(loadMore);
    }
}

function renderTasksTab(container) {
    container.innerHTML = '';

    const projectId = state.session?.id;
    validateItemScope();
    const taskLoad = getProjectTaskLoadState(projectId);
    const savedTasks = projectId ? (state.tasks.byProject.get(projectId) || []) : [];
    const tasksById = new Map(savedTasks.map(task => [task.id, state.tasks.all?.get(task.id) || task]));
    const itemIdsByTask = typeof getTaskThreadRoots === 'function' ? (getTaskThreadRoots().itemIdsByTask || new Map()) : new Map();
    const resolveTaskItems = (task) => typeof getTaskItemIds === 'function' ? getTaskItemIds(task, itemIdsByTask) : new Set(task.fields?.LinkedItem || []);
    const projectTasks = [...tasksById.values()]
        .filter(task => !selectedItemId || resolveTaskItems(task).has(selectedItemId));


    if (projectTasks.length === 0) {
        // Check if tasks might still be loading
        const isLoading = projectId && taskLoad.loading;
        if (taskLoad.error) {
            container.innerHTML = '<div class="ucp-empty">Unable to load tasks.</div>';
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'ucp-action-btn';
            retry.textContent = 'Retry';
            retry.addEventListener('click', () => loadTaskData(true));
            container.appendChild(retry);
        } else if (isLoading) {
            container.innerHTML = `
                <div class="ucp-empty">
                    <span class="ucp-empty-icon">⏳</span>
                    <div>Loading tasks...</div>
                </div>
            `;
        } else {
            container.innerHTML = `
                <div class="ucp-empty">
                    <span class="ucp-empty-icon">☑</span>
                    <div>${selectedItemId ? 'No tasks for this item yet.' : 'No tasks yet.'}${cannotEditPlan() ? '' : ' Add one below.'}</div>
                </div>
            `;
        }
        return;
    }

    // Group tasks by status
    const STATUS_ORDER = [
        { key: 'in_progress', label: TASK_WORDS.in_progress, color: '#007bff' },
        { key: 'pending', label: TASK_WORDS.pending, color: '#ffc107' },
        { key: 'blocked', label: TASK_WORDS.blocked, color: '#dc3545' },
        { key: 'completed', label: TASK_WORDS.completed, color: '#28a745' },
        { key: 'archived', label: 'Archive', color: '#64748b' }
    ];

    // Sub-tasks are shown in their parent's card.
    const nested = nestedTasks(projectTasks);
    const inside = new Set([...nested.values()].flat().map(task => task.id));
    const grouped = {};
    STATUS_ORDER.forEach(s => { grouped[s.key] = []; });

    projectTasks.filter(task => !inside.has(task.id)).forEach(task => {
        const status = task.fields?.Status || 'pending';
        if (grouped[status]) {
            grouped[status].push(task);
        } else {
            grouped['pending'].push(task);
        }
    });

    // Sort each group by priority, then Order, then createdTime
    [...Object.values(grouped), ...nested.values()].forEach(arr => {
        arr.sort((a, b) => {
            const byPriority = priorityRank(a) - priorityRank(b);
            if (byPriority) return byPriority;
            const orderA = a.fields?.Order ?? Infinity;
            const orderB = b.fields?.Order ?? Infinity;
            if (orderA !== orderB) return orderA - orderB;
            return new Date(a.createdTime || 0) - new Date(b.createdTime || 0);
        });
    });

    // Create summary header
    const summaryEl = document.createElement('div');
    summaryEl.className = 'ucp-tasks-summary';
    const withStatus = (...statuses) => projectTasks.filter(task => statuses.includes(task.fields?.Status || 'pending')).length;
    const totalCompleted = withStatus('completed');
    const totalActive = projectTasks.length - totalCompleted - withStatus('archived');
    summaryEl.innerHTML = `
        <div class="ucp-tasks-summary-stats">
            <span class="ucp-tasks-stat"><strong>${totalActive + totalCompleted}</strong> total</span>
            <span class="ucp-tasks-stat ucp-tasks-stat-active"><strong>${totalActive}</strong> active</span>
            <span class="ucp-tasks-stat ucp-tasks-stat-done"><strong>${totalCompleted}</strong> done</span>
        </div>
    `;
    container.appendChild(summaryEl);

    // Render each status group
    const doneKeys = ['completed', 'archived'];
    const hidden = doneShown.tasks ? 0 : withStatus(...doneKeys);
    if (hidden && !totalActive) {
        const empty = document.createElement('div');
        empty.className = 'ucp-empty';
        empty.innerHTML = '<span class="ucp-empty-icon">☑</span><div>Every task here is done.</div>';
        container.appendChild(empty);
    }
    STATUS_ORDER.forEach(statusDef => {
        const tasks = grouped[statusDef.key];
        if (tasks.length === 0) return;

        if (!doneShown.tasks && doneKeys.includes(statusDef.key)) return;

        const isArchived = statusDef.key === 'archived';
        const groupEl = document.createElement(isArchived ? 'details' : 'div');
        groupEl.className = 'ucp-tasks-group';

        const headerEl = document.createElement(isArchived ? 'summary' : 'div');
        headerEl.className = 'ucp-tasks-group-header';
        headerEl.innerHTML = `
            <span class="ucp-tasks-group-dot" style="background:${statusDef.color}"></span>
            <span class="ucp-tasks-group-label">${statusDef.label}</span>
            <span class="ucp-tasks-group-count">${tasks.length}</span>
        `;
        groupEl.appendChild(headerEl);

        tasks.forEach(task => {
            groupEl.appendChild(createTaskTabCard(task, statusDef, { nested, statuses: STATUS_ORDER }));
        });

        container.appendChild(groupEl);
    });
    return hidden;
}

/**
 * A task in the Tasks view: its task line, under who wrote the chat it was made from.
 * What they wrote is in the task's discussion.
 * @param {Object} task - The task record
 * @param {Object} statusDef - Status definition {key, label, color}
 * @param {Object} lists - { nested: Map of task id to the sub-tasks in its card, statuses: every status definition }
 * @returns {HTMLElement}
 */
function createTaskTabCard(task, statusDef, { nested, statuses }) {
    const fields = task.fields || {};
    const name = fields.Name || 'Untitled Task';
    const { root } = getTaskThread(task);
    const chat = root && !isTaskRoot(root.fields?.Content || '') ? lookupMessage(root.id) : null;

    const card = document.createElement('div');
    card.className = `ucp-task-card${statusDef.key === 'completed' ? ' ucp-task-card-completed' : ''}`;
    card.dataset.taskId = task.id;
    card.dataset.pick = `task:${task.id}`;
    card.innerHTML = `<div class="ucp-task-card-status-bar" style="background:${statusDef.color}"></div><div class="ucp-task-card-body"></div>`;
    const body = card.lastElementChild;
    const summary = collabSupHTML('task', task.id, name);
    if (chat) {
        body.insertAdjacentHTML('beforeend', `
            <div class="ucp-msg-header">
                ${profileIconHTML(chat.senderId, chat.senderName, 'ucp-msg-icon')}<span class="ucp-msg-sender">${escapeHtml(chat.senderName)}</span>${summary}
                <span class="ucp-msg-time">${formatTime(chat.timestamp)}</span>
            </div>`);
        body.appendChild(createTaskLine(task.id));
    } else {
        const head = document.createElement('div');
        head.className = 'ucp-task-card-head';
        head.appendChild(createTaskLine(task.id));
        head.insertAdjacentHTML('beforeend', summary);
        body.appendChild(head);
    }

    const linkedItemId = fields.LinkedItem?.[0] || [...getTaskItemIds(task)][0];
    if (linkedItemId) {
        const itemName = getRecordById(linkedItemId)?.fields?.Name || 'Plan Item';
        body.insertAdjacentHTML('beforeend', `<div class="ucp-task-card-meta"><span class="ucp-task-card-item" title="Linked item: ${escapeHtml(itemName)}">📎 ${escapeHtml(itemName)}</span></div>`);
    }

    const subTasks = (nested.get(task.id) || []).filter(child => doneShown.tasks || !isTaskDone(child));
    if (subTasks.length) {
        const list = document.createElement('div');
        list.className = 'ucp-subtasks';
        list.append(...subTasks.map(child => createTaskTabCard(child, statuses.find(({ key }) => key === child.fields?.Status) || statuses[1], { nested, statuses })));
        body.appendChild(list);
    }
    if (!cannotEditPlan()) body.appendChild(createPickButton(`task:${task.id}`, name));

    card.addEventListener('click', (e) => {
        if (e.target.closest('.ucp-task-card') === card && !e.target.closest('button, a')) openTask(task.id);
    });
    return card;
}

// ===== GLOBAL TAB (Community reactions + comments) =====

/**
 * Render the Global tab — the community (everyone, everywhere) reactions and
 * comments that travel with an item, sourced from the public catalog layer.
 *
 * Item-aware:
 *   • When the panel was opened for a specific item (ucpFocusRecordId set), show
 *     that item's community thread (reactions + comments), reusing the same
 *     renderer as the detail modal's Community card.
 *   • Plan-wide (no focus item), show a read-only aggregated feed of community
 *     activity across the plan's items; tapping an entry drills into that item.
 *
 * @param {HTMLElement} container - The UCP content container
 */
function renderGlobalTab(container) {
    container.innerHTML = '';

    // Community posting happens inside the rendered thread, so hide the main
    // plan-chat composer while the Global tab is active.
    const inputArea = document.getElementById('ucp-input-area');
    if (inputArea) inputArea.style.display = 'none';

    const focusRecord = ucpFocusRecordId ? getRecordById(ucpFocusRecordId) : null;

    if (focusRecord) {
        // Single-item community thread, with a way back to the plan-wide feed.
        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'ucp-global-back';
        back.innerHTML = '‹ All community activity';
        back.addEventListener('click', () => {
            ucpFocusRecordId = null;
            renderGlobalTab(container);
        });
        container.appendChild(back);

        const heading = document.createElement('div');
        heading.className = 'ucp-global-item-heading';
        heading.textContent = focusRecord.fields?.Name || 'Item';
        container.appendChild(heading);

        const host = document.createElement('div');
        host.className = 'ucp-global-thread';
        container.appendChild(host);
        renderPublicReactions(host, focusRecord, { expanded: true, comments: true });
        return;
    }

    // Plan-wide aggregated, read-only feed.
    const records = getPlanItemRecords();
    renderAggregatedCommunityFeed(container, records, (recordId) => {
        ucpFocusRecordId = recordId;
        renderGlobalTab(container);
    });
}

/**
 * Resolve the records for the plan's items (locked items + favorites), used to
 * build the plan-wide community feed. Falls back to all loaded records.
 * @returns {Array<object>}
 */
function getPlanItemRecords() {
    const planItemIds = new Set();
    if (state.cart?.lockedItems) {
        state.cart.lockedItems.forEach((info, id) => planItemIds.add(id));
    }
    if (state.cart?.items) {
        state.cart.items.forEach((info, id) => planItemIds.add(id));
    }
    if (planItemIds.size === 0 && state.records?.all) {
        state.records.all.forEach(r => { if (r?.id) planItemIds.add(r.id); });
    }
    const records = [];
    planItemIds.forEach(id => {
        const record = getRecordById(id);
        if (record) records.push(record);
    });
    return records;
}

// ===== SUB-THREAD (Replies) =====

function createSubThread(message) {
    const wrapper = document.createElement('div');
    wrapper.className = 'ucp-subthread';

    const isExpanded = !collapsedThreads.has(message.id);

    const toggle = document.createElement('button');
    toggle.className = 'ucp-subthread-toggle';
    toggle.innerHTML = `
        <span class="ucp-subthread-arrow">${isExpanded ? '▾' : '▸'}</span>
        <span>${message.replyCount} ${message.replyCount === 1 ? 'reply' : 'replies'}</span>
    `;
    toggle.addEventListener('click', () => {
        toggleSubThread(message.id, wrapper);
    });
    wrapper.appendChild(toggle);

    const repliesContainer = document.createElement('div');
    repliesContainer.className = `ucp-subthread-replies ${isExpanded ? 'expanded' : ''}`;
    repliesContainer.id = `ucp-replies-${message.id}`;

    if (isExpanded && message.replies.length > 0) {
        message.replies.forEach(reply => {
            repliesContainer.appendChild(createReplyMessage(reply));
        });
    }
    wrapper.appendChild(repliesContainer);

    return wrapper;
}

function createReplyMessage(reply) {
    const currentUser = getCurrentUser();
    const isOwn = reply.senderId === currentUser?.id;
    const el = document.createElement('div');
    el.className = isNewMessage(reply) ? 'ucp-reply ucp-reply-new' : 'ucp-reply';
    el.dataset.messageId = reply.id;
    const linkedTask = taskOfMessage(reply);

    const header = document.createElement('div');
    header.className = 'ucp-reply-header';
    header.innerHTML = `
        ${profileIconHTML(reply.senderId, reply.senderName, 'ucp-msg-icon')}<span class="ucp-reply-sender">${escapeHtml(reply.senderName)}</span>${linkedTask ? collabSupHTML('task', linkedTask.id, linkedTask.fields?.Name || 'this task') : reply.isDeleted ? '' : collabSupHTML('message', reply.id, `${reply.senderName}'s reply`)}
        <span class="ucp-reply-time">${formatTime(reply.timestamp)}</span>${messageTags(reply)}
    `;
    el.appendChild(header);

    const body = document.createElement('div');
    body.className = 'ucp-reply-body';
    body.hidden = !!linkedTask;
    body.dataset.messageId = reply.id;
    if (reply.isDeleted) {
        body.innerHTML = '<em class="ucp-deleted-text">Deleted</em>';
    } else {
        body.innerHTML = withMentions(reply.content, formatMessageContent);
        if (reply.isEdited) {
            body.innerHTML += ' <span class="ucp-edited-tag">(edited)</span>';
        }
    }
    el.appendChild(body);

    const taskLine = createTaskLinkBadge(reply);
    if (taskLine) el.appendChild(taskLine);

    // Reactions on replies
    if (reply.reactions && Object.keys(reply.reactions).length > 0) {
        el.appendChild(createReactionsRow(reply));
    }

    // Reply actions (react, edit for own)
    if (!reply.isDeleted && reply.id && !linkedTask) {
        const actions = document.createElement('div');
        actions.className = 'ucp-actions ucp-reply-actions';
        actions.style.position = 'relative';

        const reactBtn = document.createElement('button');
        reactBtn.className = 'ucp-action-btn ucp-react-btn';
        reactBtn.innerHTML = '😀';
        reactBtn.title = 'Add reaction';
        reactBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openReactionPicker(actions, reply.id);
        });
        actions.appendChild(reactBtn);

        if (isOwn) {
            const editBtn = document.createElement('button');
            editBtn.className = 'ucp-action-btn';
            editBtn.innerHTML = '✏️';
            editBtn.addEventListener('click', () => startEditMessage(reply));
            actions.appendChild(editBtn);
        }
        if (!cannotEditPlan()) actions.appendChild(createMoreButton(actions, [{ label: '↥ Make it its own chat', run: () => takeOutOfChat(reply) }]));

        el.appendChild(actions);
    }

    return el;
}

function toggleSubThread(messageId, wrapper) {
    const container = wrapper.querySelector(`#ucp-replies-${messageId}`);
    const toggle = wrapper.querySelector('.ucp-subthread-toggle');
    if (!container) return;

    const isExpanded = !collapsedThreads.has(messageId);

    if (isExpanded) {
        collapsedThreads.add(messageId);
        container.classList.remove('expanded');
        if (toggle) toggle.querySelector('.ucp-subthread-arrow').textContent = '▸';
    } else {
        collapsedThreads.delete(messageId);
        container.classList.add('expanded');
        if (toggle) toggle.querySelector('.ucp-subthread-arrow').textContent = '▾';

        const msg = ucpMessages.find(m => m.id === messageId);
        if (container.children.length === 0 && msg?.replies.length > 0) {
            msg.replies.forEach(reply => {
                container.appendChild(createReplyMessage(reply));
            });
        }
    }
}

// ===== EMOJI PICKER =====

function toggleEmojiPicker(messageId, actionsContainer) {
    const existing = document.querySelector('.ucp-emoji-picker.open');
    if (existing) {
        existing.classList.remove('open');
        existing.closest('.ucp-actions')?.classList.remove('menu-open');
        if (openEmojiPicker === messageId) {
            openEmojiPicker = null;
            return;
        }
    }

    let picker = actionsContainer.querySelector('.ucp-emoji-picker');
    if (!picker) {
        picker = document.createElement('div');
        picker.className = 'ucp-emoji-picker';
        QUICK_REACTIONS.forEach(emoji => {
            const btn = document.createElement('button');
            btn.className = 'ucp-emoji-pick';
            btn.textContent = emoji;
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const msg = findMessageById(messageId);
                const currentUser = getCurrentUser();
                const already = (msg?.reactions?.[emoji] || []).includes(currentUser?.id);
                toggleReaction(messageId, emoji, !already);
                picker.classList.remove('open');
                actionsContainer.classList.remove('menu-open');
                openEmojiPicker = null;
            });
            picker.appendChild(btn);
        });
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'ucp-emoji-pick ucp-emoji-more';
        more.textContent = '+';
        more.title = 'More reactions';
        more.setAttribute('aria-label', 'More reactions');
        more.setAttribute('aria-haspopup', 'dialog');
        more.addEventListener('click', (e) => {
            e.stopPropagation();
            picker.classList.remove('open');
            actionsContainer.classList.remove('menu-open');
            openEmojiPicker = null;
            openCollabReactions('message', messageId, { showAll: true });
        });
        picker.appendChild(more);
        actionsContainer.appendChild(picker);
    }

    actionsContainer.classList.add('menu-open');
    picker.classList.add('open');
    openEmojiPicker = messageId;

    const closeHandler = (e) => {
        if (!picker.contains(e.target) && !e.target.closest('.ucp-action-btn') && !e.target.closest('.ucp-reaction-add')) {
            picker.classList.remove('open');
            actionsContainer.classList.remove('menu-open');
            openEmojiPicker = null;
            document.removeEventListener('click', closeHandler);
        }
    };
    setTimeout(() => document.addEventListener('click', closeHandler), 10);
}

function openReactionPicker(actionsContainer, messageId) {
    toggleEmojiPicker(messageId, actionsContainer);
}

// ===== REACTIONS =====

async function toggleReaction(messageId, emoji, add) {
    const currentUser = getCurrentUser();
    if (!messageId || !currentUser) return;

    const result = await api.toggleMessageReaction(messageId, currentUser.id, emoji, add);
    if (result !== null) {
        const msg = findMessageById(messageId);
        if (msg) {
            msg.reactions = result;
            renderContent();
        }
        setPlanMessageReactions(messageId, result);
    }
}

/** A message by id, including when the panel hasn't been opened and has none loaded. */
function lookupMessage(id) {
    const loaded = messagesSessionId === state.session?.id ? findMessageById(id) : null;
    if (loaded) return loaded;
    const record = planMessagesLoaded() ? getPlanMessage(id) : null;
    if (!record) return null;
    const message = createMessageObj(record);
    message.replies = getPlanReplies(id).map(createMessageObj);
    message.replyCount = message.replies.length;
    return message;
}

/** The top message of the thread a message is in. */
function threadRoot(message) {
    let root = message;
    for (let hops = 0; root.parentMessageId && hops < 50; hops++) {
        const parent = lookupMessage(root.parentMessageId);
        if (!parent) break;
        root = parent;
    }
    return root;
}

/** Bring a message into view in the panel, opening the panel on its thread if needed. */
async function revealMessage(id) {
    const message = lookupMessage(id);
    if (!message) return null;
    const root = threadRoot(message);
    collapsedThreads.delete(root.id);
    if (!panelOpen || currentFilter !== 'all' || !messageElement(id)) {
        currentFilter = 'all';
        sourceFilter = 'all';
        if (!isThreadShown(root)) {
            chatView = 'all';
            if (isThreadDone(root)) doneShown.all = true;
        }
        await openUCPConversations(root.componentId || null, { focusInput: false });
        // Another read may already be under way; its result is drawn when it arrives.
        for (let tries = 0; !messageElement(id) && tries < 30; tries++) await new Promise(resolve => setTimeout(resolve, 100));
    }
    const el = messageElement(id);
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest' });
    el.classList.add('is-revealed');
    setTimeout(() => el.classList.remove('is-revealed'), 1600);
    return el;
}

function findMessageById(id) {
    const found = ucpMessages.find(m => m.id === id);
    if (found) return found;
    for (const msg of ucpMessages) {
        const reply = msg.replies.find(r => r.id === id);
        if (reply) return reply;
    }
    return null;
}

// ===== REPLY SYSTEM =====

function startReply(message, { focus = true } = {}) {
    replyingTo = { id: message.id, sender: message.senderName, preview: message.content };

    const indicator = document.getElementById('ucp-reply-indicator');
    const textEl = indicator?.querySelector('.ucp-reply-text');
    if (indicator && textEl) {
        textEl.innerHTML = `Replying to <strong>${escapeHtml(message.senderName)}</strong>: ${escapeHtml(message.content.substring(0, 50))}${message.content.length > 50 ? '...' : ''}`;
        indicator.style.display = 'flex';
    }
    showHearsNote();

    const input = document.getElementById('ucp-message-input');
    if (input && focus) input.focus();
}

function cancelReply() {
    replyingTo = null;
    const indicator = document.getElementById('ucp-reply-indicator');
    if (indicator) indicator.style.display = 'none';
    showHearsNote();
}

// ===== MESSAGE EDITING =====

function startEditMessage(message) {
    editingMessage = { id: message.id, content: message.content };

    // Find the body element for this message
    const bodyEl = document.querySelector(`.ucp-msg-body[data-message-id="${message.id}"], .ucp-reply-body[data-message-id="${message.id}"]`);
    if (!bodyEl) return;

    const originalContent = message.content;
    bodyEl.innerHTML = '';

    const editInput = document.createElement('input');
    editInput.type = 'text';
    editInput.className = 'ucp-edit-input';
    editInput.value = originalContent;
    bodyEl.appendChild(editInput);

    const editActions = document.createElement('div');
    editActions.className = 'ucp-edit-actions';

    const saveBtn = document.createElement('button');
    saveBtn.className = 'ucp-edit-save';
    saveBtn.textContent = 'Save';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'ucp-edit-cancel';
    cancelBtn.textContent = 'Cancel';

    editActions.appendChild(saveBtn);
    editActions.appendChild(cancelBtn);
    bodyEl.appendChild(editActions);

    editInput.focus();
    editInput.select();

    const saveEdit = async () => {
        const newContent = editInput.value.trim();
        if (newContent && newContent !== originalContent) {
            const currentUser = getCurrentUser();
            const result = await api.updateChatMessage(message.id, newContent, currentUser?.id);
            if (result && message.componentId) await syncSharedMessageEdit(message.componentId, message.id, newContent);
            if (result) {
                showToast('Message updated', 1500);
                editingMessage = null;
                await loadPanelData();
                return;
            }
        }
        cancelEdit();
    };

    const cancelEdit = () => {
        editingMessage = null;
        bodyEl.innerHTML = formatMessageContent(originalContent);
        if (message.isEdited) {
            bodyEl.innerHTML += ' <span class="ucp-edited-tag">(edited)</span>';
        }
    };

    saveBtn.addEventListener('click', saveEdit);
    cancelBtn.addEventListener('click', cancelEdit);
    editInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') saveEdit();
        if (e.key === 'Escape') cancelEdit();
    });
}

// ===== MESSAGE SUBMISSION =====

/** What is in the box as a task: its first line is the name, any others the description. */
function typedTask(input) {
    const [name, ...rest] = input.value.trim().split('\n');
    return { Name: name.trim(), Description: rest.join('\n').trim(), LinkedItem: selectedItemId };
}

async function addTypedTask() {
    const input = document.getElementById('ucp-message-input');
    const typed = input.value;
    const task = typedTask(input);
    if (!task.Name) return;
    input.value = ''; // straight away, so several can be added in a row
    autoSizeComposer(input);
    let saved = null;
    try {
        await api.ensurePlan();
        await ensureGuestNameConfirmed({ action: 'add tasks' });
        const planId = state.session?.id;
        const orders = (state.tasks.byProject.get(planId) || []).map(other => other.fields?.Order ?? 0);
        saved = await api.createTask(planId, { ...task, Order: Math.max(0, ...orders) + 1 });
    } catch (error) {
        console.error('[UCP] Could not add the task:', error);
    }
    if (!saved) {
        if (composerMode !== 'task') composerDrafts.task ||= typed;
        else if (!input.value) { input.value = typed; autoSizeComposer(input); }
        showToast('The task couldn’t be added. Please try again.', 4000, 'error');
        return;
    }
    broadcastTaskCreated(saved);
    revealTask(saved.id);
}

/** The full task window, starting from what has been typed. That stays in the box until the task is created. */
function openTypedTask() {
    const input = document.getElementById('ucp-message-input');
    const typed = input.value;
    const { Name, Description, LinkedItem } = typedTask(input);
    const planId = state.session?.id;
    const known = new Set((state.tasks.byProject.get(planId) || []).map(task => task.id));
    const clearWhenCreated = () => {
        if (!(state.tasks.byProject.get(planId) || []).some(task => !known.has(task.id) && task.fields?.Name === Name)) return;
        window.removeEventListener('tasks-state-updated', clearWhenCreated);
        if (composerMode === 'task' && input.value === typed) { input.value = ''; autoSizeComposer(input); }
    };
    if (Name) window.addEventListener('tasks-state-updated', clearWhenCreated);
    showTaskModal({ fields: { Name, Description, ...(LinkedItem && { LinkedItem: [LinkedItem] }) } }, state.session?.id);
}

/** Take the chosen photo out of the box, to send it. */
function takePendingImage() {
    const image = pendingUcpImage?.dataUrl || null;
    pendingUcpImage = null;
    const previewContainer = document.getElementById('ucp-image-preview-container');
    if (previewContainer) previewContainer.style.display = 'none';
    const imageFileInput = document.getElementById('ucp-image-file-input');
    if (imageFileInput) imageFileInput.value = '';
    return image;
}

/** Send a photo to our library. Returns its address, or null. */
async function uploadImage(imageData, sessionId, itemId) {
    try {
        const uploadRes = await fetch('/.netlify/functions/cloudinary-upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageData, sessionId, itemId: itemId || 'discussion' })
        });
        if (!uploadRes.ok) return null;
        const uploadData = await uploadRes.json();
        return uploadData.secure_url || uploadData.url || null;
    } catch (uploadErr) {
        console.warn('[UCP] Photo upload failed:', uploadErr);
        return null;
    }
}

/** The same for the photo in the box, which goes back to normal. Returns null without one. */
async function uploadPendingImage(sessionId, itemId) {
    if (!pendingUcpImage?.dataUrl) { takePendingImage(); return null; }
    showToast('Uploading photo...', 2000);
    const url = await uploadImage(pendingUcpImage.dataUrl, sessionId, itemId);
    takePendingImage();
    return url;
}

async function handleMessageSubmit(e) {
    e.preventDefault();
    if (composerMode === 'task') return addTypedTask();
    if (composerMode.startsWith('private:')) return sendTypedPrivately();

    const input = document.getElementById('ucp-message-input');
    const planId = state.session?.id || null;
    if (!input?.value.trim() && !pendingUcpImage) return;

    await ensureGuestNameConfirmed({ action: 'send message' });
    const message = input.value.trim(); // what is there now: it may have been sent while the name was asked for
    if (!message && !pendingUcpImage) return;
    if (state.session?.id && planId && state.session.id !== planId) return; // another plan was opened meanwhile

    const currentUser = getCurrentUser();
    if (!currentUser) {
        showToast('Please sign in to send messages', 3000);
        return;
    }

    // v3.8 Phase 3: Auto-tag to focus item if no explicit attachment and stream is active
    const itemId = document.getElementById('ucp-attach-select')?.value
        || (state.stream?.isActive && state.stream?.focusItemId) || null;
    const entry = {
        isUnsent: true, id: `unsent-${crypto.randomUUID()}`, planId: state.session?.id || null, senderId: currentUser.id, senderName: currentUser.name,
        text: message, image: takePendingImage(), photoUrl: null, timestamp: new Date().toISOString(), urgent: urgentNext, failed: false,
        parentId: replyingTo ? threadRoot(lookupMessage(replyingTo.id) || { id: replyingTo.id }).id : null, replyToId: replyingTo?.id || null,
        componentId: itemId, known: new Set(getPlanMessages().map(({ id }) => id))
    };
    if (entry.parentId) { entry.componentId = null; collapsedThreads.delete(entry.parentId); cancelReply(); }
    input.value = '';
    autoSizeComposer(input);
    setUrgentNext(false);
    outbox.push(entry);

    // It shows right away; saving it goes on behind it.
    shouldScrollToBottom = !entry.parentId;
    if (entry.parentId) {
        renderAround();
        document.querySelector(`#ucp-content [data-unsent-id="${entry.id}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if (panelOpen) renderContent();
    await queueToSend(entry);
}

// ===== SENDING: a message shows at once and is saved behind it =====

/** What was written in this plan and isn't saved yet. */
const outgoing = () => outbox.filter(entry => !entry.planId || entry.planId === state.session?.id);
const savedFromHere = new Set();

function queueToSend(entry) {
    sending = sending.then(() => deliver(entry));
    return sending;
}

async function deliver(entry) {
    let saved = false;
    const onSaved = record => { saved = true; messageSaved(entry, record); };
    try {
        if (!entry.planId) { // a draft is saved with its first message
            entry.planId = await api.ensurePlan();
            if (!entry.planId) throw new Error('The plan could not be saved');
        }
        if (entry.retried) {
            const record = await findSavedAlready(entry);
            if (record) { onSaved(record); return; }
        }
        if (entry.image && !entry.photoUrl) {
            entry.photoUrl = await uploadImage(entry.image, entry.planId, entry.componentId);
            if (!entry.photoUrl) throw new Error('The photo could not be uploaded');
        }
        const text = unsentText(entry), { urgent, senderId, senderName } = entry;
        if (entry.parentId) {
            const record = await api.postReplyMessage(entry.replyToId, entry.planId, null, senderId, senderName, text, { urgent });
            if (record) onSaved(record);
        } else {
            // The other chat views follow when the plan is still the open one.
            const options = { urgent, onSaved, quiet: true };
            const id = sendChatMessageFn && entry.planId === state.session?.id
                ? await sendChatMessageFn(text, entry.componentId, options)
                : await api.postChatMessage(entry.planId, senderId, senderName, text, entry.componentId, options);
            if (!saved && id !== null) { saved = true; outbox = outbox.filter(other => other !== entry); if (panelOpen) void loadPanelData({ draw: renderAround }); }
        }
        if (saved && urgent) void loadPlanNotifications();
    } catch (error) {
        log('UCP', 'Error sending message:', error);
    }
    if (saved) return;
    entry.failed = true;
    if (panelOpen) renderAround();
    // It says so itself where it is shown.
    if (!panelOpen || !document.querySelector(`#ucp-content [data-unsent-id="${entry.id}"]`)) showToast('A message wasn’t sent. Open the chat to try again.', 4000, 'error');
}

const unsentText = entry => [entry.text, entry.photoUrl].filter(Boolean).join('\n');

/** A save can go through while its answer gets lost. Then trying again must not send it twice. */
async function findSavedAlready(entry) {
    const text = unsentText(entry);
    const since = Date.parse(entry.timestamp) - 5 * 60 * 1000;
    return (await api.fetchChatMessages(entry.planId, { throwOnError: true })).find(({ id, createdTime, fields }) => text && fields?.SenderID === entry.senderId &&
        !entry.known.has(id) && !savedFromHere.has(id) && (fields.ParentMessageID || null) === entry.replyToId &&
        String(fields.Content || '').endsWith(text) && Date.parse(createdTime) >= since) || null;
}

/** Put a saved message in its place, without reading the whole conversation again. */
function messageSaved(entry, record) {
    savedFromHere.add(record.id);
    outbox = outbox.filter(other => other !== entry);
    if (entry.planId === state.session?.id) showSavedMessage(record);
}

function showSavedMessage(record) {
    if (!planMessagesLoaded() || messagesSessionId !== state.session?.id) { if (panelOpen) void loadPanelData({ draw: renderAround }); return; }
    addPlanMessage(record);
    takeMessages(getPlanMessages());
    renderAround();
}

/** A message that is on its way, or that couldn't be sent. */
function createUnsentEntry(entry) {
    const el = document.createElement('div');
    el.className = `${entry.parentId ? 'ucp-reply' : 'ucp-msg ucp-msg-own'} ucp-unsent${entry.failed ? ' is-failed' : ''}`;
    el.dataset.unsentId = entry.id;
    const part = entry.parentId ? 'ucp-reply' : 'ucp-msg';
    const item = entry.componentId && getRecordById(entry.componentId)?.fields?.Name;
    el.innerHTML = `${item ? `<div class="ucp-msg-context"><span class="ucp-context-icon">📎</span> <span class="ucp-context-name">${escapeHtml(item)}</span></div>` : ''}
        <div class="${part}-header">${profileIconHTML(entry.senderId, entry.senderName, 'ucp-msg-icon')}<span class="${part}-sender">${escapeHtml(entry.senderName)}</span>
            <span class="${part}-time">${entry.failed ? '' : 'Sending…'}</span></div>
        <div class="${part}-body">${withMentions(entry.text, formatMessageContent)}</div>`;
    if (entry.image) {
        const photo = document.createElement('img');
        photo.className = 'chat-attached-image';
        photo.alt = 'Attached photo';
        photo.src = entry.image;
        el.querySelector(`.${part}-body`).append(photo);
    }
    if (!entry.failed) return el;
    const note = document.createElement('div');
    note.className = 'ucp-unsent-note';
    note.setAttribute('role', 'alert');
    const button = (label, run) => {
        const made = document.createElement('button');
        made.type = 'button';
        made.className = 'ucp-action-btn';
        made.textContent = label;
        made.addEventListener('click', run);
        return made;
    };
    note.append('Not sent', button('Try again', () => {
        entry.failed = false;
        entry.retried = true;
        renderContent();
        void queueToSend(entry);
    }), button('Remove', () => { outbox = outbox.filter(other => other !== entry); renderContent(); }));
    el.append(note);
    return el;
}

// ===== ORGANIZE: one sheet for where, task, who, and who sees it =====

const ORGANIZE_USES_KEY = 'wtfOrganizeUses'; // the ▲ button stops glimmering once someone knows it
const ORGANIZE_KNOWN = 3;
const SEND_HOLD_MS = 450;
// Made for a message that then couldn't be sent, for when it is tried again.
let madeItem = null;
let madePhoto = null;

function setupOrganizing() {
    const button = document.getElementById('ucp-organize-btn');
    const send = document.querySelector('#ucp-message-form .ucp-send-btn');
    button?.addEventListener('click', () => openOrganizeFromBox(button));
    const uses = () => { try { return Number(localStorage.getItem(ORGANIZE_USES_KEY)) || 0; } catch { return 0; } };
    button?.parentElement.classList.toggle('is-glimmering', uses() < ORGANIZE_KNOWN);

    // Holding Send opens the same sheet. Letting go then must not send as well.
    let timer = null, held = false;
    const drop = () => { clearTimeout(timer); timer = null; send.classList.remove('is-held'); };
    send?.addEventListener('pointerdown', event => {
        held = false;
        if (event.button || composerMode.startsWith('private:')) return;
        send.classList.add('is-held');
        timer = setTimeout(() => { drop(); held = true; ignoreThisPress(); try { navigator.vibrate?.(15); } catch { /* not supported */ } openOrganizeFromBox(send); }, SEND_HOLD_MS);
    });
    for (const name of ['pointerup', 'pointerleave', 'pointercancel']) send?.addEventListener(name, drop);
    send?.addEventListener('click', event => { if (held) { held = false; event.preventDefault(); } });
    // On a phone the sheet opens under the finger, with its own Send right there.
    function ignoreThisPress() {
        const ignore = event => { event.preventDefault(); event.stopImmediatePropagation(); };
        const ends = ['pointerup', 'pointercancel', 'touchend', 'touchcancel'];
        const over = () => { ends.forEach(name => window.removeEventListener(name, over, true)); setTimeout(() => window.removeEventListener('click', ignore, true), 350); };
        window.addEventListener('click', ignore, true);
        ends.forEach(name => window.addEventListener(name, over, true));
    }
    send?.addEventListener('contextmenu', event => event.preventDefault());

    initChatSelection({
        list: document.getElementById('ucp-content'),
        mayPick: () => !cannotEditPlan() && !!state.session?.id && ['all', 'tasks'].includes(currentFilter),
        entryFor, actions: selectionActions
    });
}

function countOrganizeUse() {
    try {
        const uses = (Number(localStorage.getItem(ORGANIZE_USES_KEY)) || 0) + 1;
        localStorage.setItem(ORGANIZE_USES_KEY, String(uses));
        if (uses >= ORGANIZE_KNOWN) document.querySelector('.ucp-send-stack')?.classList.remove('is-glimmering');
    } catch { /* it goes on glimmering */ }
}

/** The sheet for what is being written. What was typed comes back to the box when it is closed. */
async function openOrganizeFromBox(trigger) {
    const input = document.getElementById('ucp-message-input');
    const adding = composerMode === 'task';
    let sheet;
    try { sheet = await import('./chat/organizeSheet.js'); } catch { showToast('That didn’t open. Check your connection and try again.', 3000, 'error'); return; }
    if (composerMode.startsWith('private:')) return;
    const focusItem = state.stream?.isActive ? state.stream.focusItemId : null;
    sheet.openOrganizeSheet({
        text: input.value, hasPhoto: !!pendingUcpImage && !adding, itemId: selectedItemId || focusItem || null, trigger, asTask: adding,
        replyTo: replyingTo && !adding ? replyingTo : null, canEdit: !cannotEditPlan(), people: adding ? [] : privatePeople(), hasGuests: !adding && !!knownPlanAccess()?.guests?.length,
        onCancel: text => { input.value = [text, madePhoto].filter(Boolean).join('\n'); madePhoto = null; autoSizeComposer(input); },
        apply: async choices => { await sendOrganized(choices, { adding }); countOrganizeUse(); }
    });
}

/** Send what was written, the way it was organized. Throws with a message while nothing has been sent. */
async function sendOrganized(choices, { adding }) {
    if (!await api.ensurePlan()) throw new Error(planText('The {plan} could not be saved. Please try again.'));
    await ensureGuestNameConfirmed({ action: 'send message' });
    const currentUser = getCurrentUser();
    const sessionId = state.session.id;
    if (!currentUser) throw new Error('Please sign in to send messages.');
    const { addPlanItem, makeTask } = await import('./chat/organizeActions.js');
    const elsewhere = choices.planId && choices.planId !== sessionId ? choices.planId : null;
    const planId = elsewhere || sessionId;
    let { itemId } = choices;
    if (choices.where === 'new') {
        if (madeItem?.name !== choices.itemName || !planIncludesItem(madeItem.id)) madeItem = { name: choices.itemName, id: addPlanItem(choices.itemName) };
        itemId = madeItem.id;
    }
    const done = text => {
        madeItem = madePhoto = null;
        const input = document.getElementById('ucp-message-input');
        input.value = '';
        composerDrafts[adding ? 'task' : 'message'] = '';
        autoSizeComposer(input);
        cancelReply();
        showToast(text, 3000);
    };
    const taskParts = { name: taskNameFor(choices.text), itemId, fields: choices.fields, people: choices.people };
    const [, ...rest] = choices.text.split('\n');
    const place = elsewhere ? ` in ${choices.placeName}` : itemId ? ` for ${getRecordById(itemId)?.fields?.Name || choices.placeName}` : '';

    // In the Tasks view it is only a task, as when one is typed there.
    if (adding && choices.makeTasks) {
        const { task, unassigned } = await makeTask(planId, { ...taskParts, description: rest.join('\n').trim() || (taskParts.name.endsWith('...') ? choices.text : '') });
        done(unassigned ? 'Task added, but nobody could be given it. Open it to try again.' : `Task added${place}.`);
        if (!elsewhere) revealTask(task.id);
        return;
    }

    madePhoto ||= await uploadPendingImage(sessionId, itemId);
    const text = [choices.text, madePhoto].filter(Boolean).join('\n');
    if (!text) throw new Error('The photo couldn’t be uploaded. Please add it again.');
    if (choices.audience === 'private') {
        await sendPrivateMessage(choices.personId, text, { planId: sessionId, itemId: selectedItemId });
        shouldScrollToBottom = true;
        done(`Sent to ${choices.personName} only.`);
        if (currentFilter === 'all') renderContent();
        return;
    }
    shouldScrollToBottom = true;
    const urgent = urgentNext;
    let savedHere = null;
    const onSaved = record => { savedHere = record; };
    const messageId = choices.reply && replyingTo ? await api.postReplyMessage(replyingTo.id, sessionId, null, currentUser.id, currentUser.name, text, { urgent })
        : sendChatMessageFn && !elsewhere ? await sendChatMessageFn(text, itemId, { urgent, onSaved })
            : await api.postChatMessage(planId, currentUser.id, currentUser.name, text, itemId, { urgent });
    if (!messageId) throw new Error('The message couldn’t be sent. Please try again.');

    setUrgentNext(false);
    // It is sent: from here on, problems are told and nothing is sent again.
    const problems = [];
    if (choices.audience === 'guests') await setSharedWithGuests([messageId], true).catch(() => problems.push('it couldn’t be shared with guests'));
    if (choices.makeTasks) {
        await makeTask(planId, { ...taskParts, description: text.includes('\n') || text.length > 100 ? text : '', messageId: elsewhere ? null : messageId })
            .then(({ unassigned }) => { if (unassigned) problems.push('nobody could be given the task'); }, () => problems.push('the task couldn’t be made'));
    }
    done(problems.length ? `Sent, but ${problems.join(', and ')}.` : `Sent${choices.makeTasks ? ' as a task' : ''}${place}.`);
    if (savedHere && !elsewhere) showSavedMessage(savedHere);
    else await loadPanelData();
}

/** Bring a task that was just added into view. */
function revealTask(id) {
    if (!panelOpen || currentFilter !== 'tasks') return;
    const card = document.querySelector(`#ucp-content .ucp-task-card[data-task-id="${CSS.escape(id)}"]`);
    card?.scrollIntoView({ block: 'nearest' });
    card?.classList.add('is-revealed');
    setTimeout(() => card?.classList.remove('is-revealed'), 1600);
}

// ===== SEVERAL AT ONCE (components/chat/chatSelection.js) =====

/** A chat can be picked once it is known whether it is a task. Its replies are picked with it. */
function makePickable(el, message, linkedTask, linkedTaskId) {
    if (message.isDeleted || message.parentMessageId || cannotEditPlan() || (linkedTaskId && !linkedTask && !getProjectTaskLoadState(state.session.id).loaded)) return;
    const { key, name } = entryForMessage(message);
    el.dataset.pick = key;
    el.appendChild(createPickButton(key, name));
}

function entryForMessage(message) {
    const task = taskOfMessage(message);
    if (task) return entryForTask(task, message);
    return {
        key: message.id, kind: 'chat', name: taskNameFor(message.content).replace(/^https?:\/\/\S+$/, 'Photo or link') || 'Message', text: message.content, senderName: message.senderName,
        messageId: message.id, taskId: null, task: null, itemId: message.componentId || null, done: isThreadDone(message),
        guests: isVisibleToGuests('message', message.id), shared: !!(message.componentId && findSharedComment(message.componentId, message.id))
    };
}

function entryForTask(task, message = null) {
    if (!message) {
        const { root } = getTaskThread(task);
        message = root && !isTaskRoot(root.fields?.Content || '') ? lookupMessage(root.id) : null;
    }
    return {
        key: `task:${task.id}`, kind: 'task', name: task.fields?.Name || 'Untitled task', text: message?.content || task.fields?.Name || '', senderName: message?.senderName || '',
        messageId: message && !message.parentMessageId ? message.id : null, taskId: task.id, task, itemId: task.fields?.LinkedItem?.[0] || message?.componentId || null,
        parentTaskId: parentTaskId(task), done: isTaskDone(task), guests: isVisibleToGuests('task', task.id), shared: false
    };
}

function entryFor(key) {
    if (key.startsWith('task:')) {
        const task = getTaskInProject(key.slice(5), state.session?.id);
        return task ? entryForTask(task) : null;
    }
    const message = messagesSessionId === state.session?.id ? ucpMessages.find(({ id }) => id === key) : null;
    return message && !message.isDeleted ? entryForMessage(message) : null;
}

const howMany = entries => {
    const tasks = entries.filter(entry => entry.kind === 'task').length, chats = entries.length - tasks;
    return [chats && `${chats} ${chats === 1 ? 'chat' : 'chats'}`, tasks && `${tasks} ${tasks === 1 ? 'task' : 'tasks'}`].filter(Boolean).join(' and ');
};

function selectionActions(entries) {
    const none = !entries.length;
    const allDone = !none && entries.every(entry => entry.done);
    return [
        { id: 'organize', icon: '▲', label: 'Organize', disabled: none, run: (list, trigger) => organizeEntries(list, { trigger }) },
        { id: 'assign', icon: '👤', label: 'Assign', disabled: none, run: (list, trigger) => organizeEntries(list, { trigger, focus: 'who' }) },
        { id: 'done', icon: allDone ? '↺' : '✓', label: allDone ? 'Reopen' : 'Done', disabled: none, run: list => finishEntries(list, !allDone) },
        { id: 'merge', icon: '⤵', label: 'Merge', disabled: entries.length < 2, title: entries.length < 2 ? 'Select two or more to merge them' : '', run: (list, trigger) => mergeEntries(list, trigger) },
        ...(entries.some(entry => entry.parentTaskId) ? [{ id: 'separate', icon: '↥', label: 'Separate', title: 'Take these out of the task they are under', run: separateEntries }] : []),
        { id: 'copy', icon: '⧉', label: 'Copy', disabled: none, run: copyEntries }
    ];
}

async function organizeEntries(entries, { trigger, focus = null } = {}) {
    if (!entries.length) return;
    const { openOrganizeSheet } = await import('./chat/organizeSheet.js');
    openOrganizeSheet({
        entries, trigger, focus, canEdit: !cannotEditPlan(),
        addMore: entries.length === 1 && !isSelecting() ? () => startSelecting(entries.map(entry => entry.key)) : undefined,
        apply: async (choices, progress) => {
            const { organize } = await import('./chat/organizeActions.js');
            const { done, failed, unassigned } = await organize(entries, choices, progress);
            if (!done.length && failed.length) throw failed[0].error;
            stopSelecting();
            countOrganizeUse();
            void loadPanelData({ draw: renderAround });
            const where = choices.where === 'plan' || ((choices.where === 'item' || choices.where === 'new') && choices.placeName) ? ` in ${choices.placeName}` : '';
            if (failed.length) showToast(`${howMany(done)} organized. ${howMany(failed.map(({ entry }) => entry))} couldn’t be: ${failed[0].error.message}`, 6000, 'warning');
            else showToast(unassigned ? 'Saved, but some people couldn’t be given their task. Please try again.' : `${howMany(done)} saved${where}.`, 3000, unassigned ? 'warning' : 'success');
        }
    });
}

async function finishEntries(entries, done) {
    const { setDone } = await import('./chat/organizeActions.js');
    const { changed, failed, undo } = await setDone(entries, done, getCurrentUser());
    stopSelecting();
    renderAround();
    if (failed) showToast(`${failed === 1 ? 'One' : failed} couldn’t be saved. Please try again.`, 4000, 'error');
    if (changed) offerUndo(done ? `${changed} marked done.` : `${changed} opened again.`, undo);
}

async function mergeEntries(entries, trigger) {
    const { openMergeSheet } = await import('./chat/mergeSheet.js');
    openMergeSheet({
        entries, trigger, parentOf: id => parentTaskId(getTaskInProject(id, state.session.id)),
        apply: async (plan, progress) => {
            const { merge } = await import('./chat/organizeActions.js');
            const { merged, failed, undo } = await merge(entries, plan, getCurrentUser(), progress);
            if (!merged) { await undo(); throw new Error('Nothing could be merged. Please try again.'); }
            stopSelecting();
            await loadPanelData({ draw: renderAround });
            const tops = new Set(plan.steps.map(step => step.parent));
            offerUndo(`Merged ${merged} under ${tops.size === 1 ? `“${entries.find(entry => tops.has(entry.key)).name.slice(0, 40)}”` : `${tops.size} others`}.${failed ? ` ${failed} couldn’t be.` : ''}`, undo);
        }
    });
}

async function separateEntries(entries) {
    const { separate } = await import('./chat/organizeActions.js');
    const { changed, failed, undo } = await separate(entries);
    stopSelecting();
    renderAround();
    if (failed) showToast('Some couldn’t be separated. Please try again.', 4000, 'error');
    if (changed) offerUndo(changed === 1 ? 'It’s its own task now.' : 'These are their own tasks now.', undo);
}

async function takeOutOfChat(reply) {
    try {
        await api.setChatParent(reply.id, null);
        showToast('It’s its own chat now.', 2000);
    } catch { showToast('That couldn’t be saved. Please try again.', 3500, 'error'); }
}

async function copyEntries(entries) {
    const text = entries.map(entry => (entry.senderName ? `${entry.senderName}: ${entry.text}` : entry.text)).join('\n');
    try { await navigator.clipboard.writeText(text); } catch { showToast('That couldn’t be copied here.', 3000, 'error'); return; }
    stopSelecting();
    showToast('Copied.', 1500);
}

// ===== PRIVATE MESSAGES (utils/directMessages.js, components/chat/privateMessages.js) =====

/** Who can be written to from this plan: for hosts everyone with an account on it, for guests its hosts. */
function privatePeople() {
    if (!canWritePrivately() || !state.session?.id) return [];
    const me = state.session.user.id;
    return [...getDisplayRoster().profiles].filter(([id]) => /^rec/.test(id) && id !== me && (!isPlanGuest() || !isGuestMember(id))).map(([id, name]) => ({ id, name: name || 'Collaborator' }));
}

const personName = id => getPrivateConversations().find(conversation => conversation.id === id)?.name || privatePeople().find(person => person.id === id)?.name || 'this person';

/** Open the private conversation with someone. */
export async function openPrivateConversation(personId) {
    initializeUnifiedChatPanel();
    stopSelecting();
    currentFilter = 'private';
    privatePerson = personId;
    shouldScrollToBottom = true;
    if (panelOpen) { renderContent(); writeChatUrl('replace'); } else await showUnifiedChatPanel();
}

async function drawPrivate(container, { fresh = false } = {}) {
    const atBottom = shouldScrollToBottom || container.scrollHeight - container.scrollTop - container.clientHeight < 40;
    const personId = privatePerson;
    const scrollTop = container.scrollTop;
    const view = await import('./chat/privateMessages.js').catch(() => null);
    if (currentFilter !== 'private' || privatePerson !== personId) return;
    if (!view) { showEmptyState('Private messages didn’t load. Check your connection and try again.'); return; }
    if (!canWritePrivately()) { showEmptyState('Sign in to read your private messages.'); return; }
    view.drawPrivateView(container, {
        personId, people: privatePeople(), format: formatMessageContent, fresh, redraw: () => { if (currentFilter === 'private' && privatePerson === personId) void drawPrivate(container); },
        openPerson: id => { privatePerson = id; shouldScrollToBottom = true; container.scrollTop = 0; renderContent(); if (id && matchMedia('(hover: hover)').matches) document.getElementById('ucp-message-input')?.focus(); }
    });
    shouldScrollToBottom = false;
    container.scrollTo({ top: personId && atBottom ? container.scrollHeight : scrollTop, behavior: 'instant' });
}

function followPrivateMessages(event) {
    syncViewSelect();
    const container = document.getElementById('ucp-content');
    if (!panelOpen || !container || (currentFilter === 'private' && event?.detail?.countOnly && privatePerson)) return;
    if (currentFilter !== 'private') { if (currentFilter === 'all' && !event?.detail?.nothingNew && !event?.detail?.countOnly) renderAround(); return; }
    if (isListInUse(container)) { setTimeout(followPrivateMessages, 1000); return; }
    void drawPrivate(container, { fresh: true });
}

async function sendTypedPrivately() {
    const input = document.getElementById('ucp-message-input');
    const typed = input.value;
    const personId = privatePerson;
    if (!typed.trim() && !pendingUcpImage) return;
    input.value = '';
    autoSizeComposer(input);
    try {
        const planId = state.session?.id && privatePeople().some(({ id }) => id === personId) ? state.session.id : null;
        const photo = pendingUcpImage ? await uploadPendingImage(planId || 'private', 'discussion') : null;
        const text = [typed.trim(), photo].filter(Boolean).join('\n');
        if (!text) throw new Error('The photo couldn’t be uploaded. Please add it again.');
        const message = await sendPrivateMessage(personId, text, { planId });
        shouldScrollToBottom = true;
        (await import('./chat/privateMessages.js')).addSentMessage(personId, message);
        if (currentFilter === 'private' && privatePerson === personId) void drawPrivate(document.getElementById('ucp-content'));
    } catch (error) {
        // What was written is never lost: it goes back in the box, or waits for the next time this conversation is open.
        if (composerMode !== `private:${personId}`) composerDrafts[`private:${personId}`] ||= typed;
        else if (!input.value) { input.value = typed; autoSizeComposer(input); }
        showToast(error.message, 4500, 'error');
    }
}

/** A private message written from this plan, in its place among the plan's chats. Only the two people get it. */
function createPrivateEntry(message) {
    const own = message.from === state.session.user.id;
    const el = document.createElement('div');
    el.className = `ucp-msg ucp-msg-private${own ? ' ucp-msg-own' : ''}`;
    el.dataset.privateId = message.id;
    el.innerHTML = `
        <div class="private-badge">🔒 Only you and ${escapeHtml(message.withName || 'them')}</div>
        <div class="ucp-msg-header">${profileIconHTML(message.from, message.fromName, 'ucp-msg-icon')}<span class="ucp-msg-sender">${escapeHtml(message.fromName || 'Someone')}</span><span class="ucp-msg-time">${formatTime(message.at)}</span></div>
        <div class="ucp-msg-body">${message.deleted ? '<em class="ucp-deleted-text">This message was taken back</em>' : formatMessageContent(message.text)}${message.edited ? ' <span class="ucp-edited-tag">(edited)</span>' : ''}</div>
        <div class="ucp-actions"><button type="button" class="ucp-action-btn">🔒 ${own ? 'Open conversation' : 'Reply privately'}</button></div>`;
    el.querySelector('.ucp-actions button').addEventListener('click', () => openPrivateConversation(message.with));
    return el;
}

// ===== TASK CREATION (opens task GUI modal) =====

function openTaskModalFromMessage(message) {
    const currentUser = getCurrentUser();
    if (!currentUser) {
        showToast('Please sign in to create tasks', 3000);
        return;
    }

    // Check if this message already has a linked task
    const linksObj = state.eventDetails.combined.get('_commentTaskLinks') || {};
    const existingTaskId = linksObj[message.id];
    if (existingTaskId) {
        const existingTask = getTaskInProject(existingTaskId, state.session.id);
        if (existingTask) {
            console.log('[UCP-TASK DEBUG] Message already has linked task, opening for edit:', existingTaskId);
            showTaskModal(existingTask, state.session.id);
        } else {
            showToast('This task is no longer in this plan or has not loaded yet.', 3000);
        }
        return;
    }


    // Permission check
    const currentRole = state.permissions?.currentRole;
    const isLoadingPerms = state.permissions?.isLoading !== false;
    const canEditByRole = api.canEdit(currentRole);
    const canEditByOwnership = state.session.isOwned === true;
    const canUserEdit = (!isLoadingPerms && canEditByRole) || canEditByOwnership;

    if (!canUserEdit) {
        showToast('You do not have permission to create tasks', 3000);
        return;
    }

    // Resolve componentId: message's own componentId, thread root's componentId, or current selected item scope
    let componentId = message.componentId || null;
    if (!componentId && message.parentMessageId) {
        const parentMsg = findMessageById(message.parentMessageId);
        componentId = parentMsg?.componentId || null;
    }
    if (!componentId && selectedItemId) {
        componentId = selectedItemId;
    }

    console.log('[UCP-TASK DEBUG] openTaskModalFromMessage called:', {
        messageId: message.id,
        content: message.content?.substring(0, 50),
        componentId,
        sessionId: state.session.id
    });

    // Pre-fill task data from the message and open the full task modal
    const prefillTask = {
        fields: {
            Name: message.content.substring(0, 100) + (message.content.length > 100 ? '...' : ''),
            Description: `From comment by ${message.senderName}: ${message.content}`,
            Status: api.TASK_STATUS.PENDING,
            LinkedItem: componentId ? [componentId] : null
        }
    };

    // Open the task manager's GUI modal with pre-filled data and the source message ID
    showTaskModal(prefillTask, state.session.id, message.id);
}

// ===== ONLINE COUNT =====

function updateOnlineCount() {
    const countEl = document.getElementById('ucp-online-count');
    if (!countEl) return;

    const whosHereCount = document.getElementById('whos-here-count');
    const count = whosHereCount ? parseInt(whosHereCount.textContent || '0', 10) : 0;
    renderOnlineCount(countEl, count || 0);
}

function renderOnlineCount(countEl, count) {
    countEl.textContent = `${count} online`;
    countEl.title = count === 1 ? 'Only you are here right now' : `${count} people here right now`;
}

export function updateUCPOnlineCount(count) {
    const countEl = document.getElementById('ucp-online-count');
    if (countEl) renderOnlineCount(countEl, count);
}

/**
 * Open the UCP filtered to comments for a specific item.
 * Called from the detail modal's discussion button.
 * Expands the panel if collapsed and applies the shared conversation/task scope.
 * Keeps the current plan/task tab and pre-selects the item for new messages.
 * @param {string} recordId - The item record ID to filter discussion for
 */
export async function openUCPForItem(recordId, { focusInput = true } = {}) {
    // Ensure the panel is visible
    const panel = document.getElementById('unified-chat-panel');
    if (!panel) return;

    // Ensure the panel's controls (close button, filter tabs, message form) are
    // wired up. When the modal is opened from the storefront/catalog the lazy
    // init from the chat bubble / presentation may not have run yet, leaving the
    // tabs and close button inert. This is idempotent.
    initializeUnifiedChatPanel();

    // Open the panel using the standard mechanism
    document.dispatchEvent(new CustomEvent('workspace-panel-opening', { detail: { surface: 'right', panel: 'chat' } }));
    document.body.classList.add('ucp-panel-open');
    document.body.classList.add('ucp-panel-active');
    const wasOpen = panelOpen;
    panelOpen = true;
    writeChatUrl(wasOpen ? 'replace' : 'push');

    // Remember the item so the Global tab, if opened, shows its community thread.
    ucpFocusRecordId = recordId;

    // Keep the current plan/task tab while selecting the item's discussion.
    if (currentFilter === 'global') currentFilter = 'all';
    document.querySelectorAll('.ucp-filter-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.filter === currentFilter);
    });
    setUCPItemScope(recordId);

    // Load data and render with comments filter
    shouldScrollToBottom = true;
    await loadPanelData();

    // Focus the input for immediate typing
    const input = document.getElementById('ucp-message-input');
    if (input && currentFilter !== 'tasks') {
        updateInputPlaceholder();
        if (focusInput) setTimeout(() => input.focus(), 100);
    }
}

/**
 * Open the plan chat tab scoped to one item, or to the whole plan when no item is
 * given. Used by the open chat/task badges in the plan view.
 * @param {string|null} recordId
 */
export async function openUCPConversations(recordId = null, { focusInput = true } = {}) {
    if (recordId) {
        currentFilter = 'all';
        return openUCPForItem(recordId, { focusInput });
    }
    initializeUnifiedChatPanel();
    currentFilter = 'all';
    document.querySelectorAll('.ucp-filter-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.filter === currentFilter);
    });
    setUCPItemScope(null);
    await showUnifiedChatPanel();
    renderContent();
}

/**
 * Open the UCP on the Global tab for a specific item's community thread.
 * Called from the detail modal's Community card "See conversation" button.
 * @param {string} recordId - The item record ID
 */
export async function openUCPGlobalForItem(recordId) {
    // The store-wide Global tab is retired; show this plan's chat about the item instead.
    return openUCPForItem(recordId);
}

// ===== v3.8: FULL-SCREEN MODE =====

function setupFullscreenToggle() {
    const btn = document.getElementById('ucp-fullscreen-btn');
    if (btn) {
        btn.addEventListener('click', () => { if (mayUseBoard()) void openBoard(btn); else toggleFullscreen(); });
    }
}

/** Full screen is where chats and tasks are organized. Guests, and anyone watching a live stream, get the chat itself. */
const mayUseBoard = () => !isFullscreen && !!state.session?.id && !cannotEditPlan() && !state.stream?.isActive && !isPlanReadOnly();

async function openBoard(trigger) {
    trigger.disabled = true;
    try {
        const [{ openPlanBoard }] = await Promise.all([import('./chat/planBoard.js'), boardStyles()]);
        if (!mayUseBoard()) return;
        stopSelecting();
        openPlanBoard({ user: { ...getCurrentUser(), isAuthenticated: !!state.session.user?.isAuthenticated }, onClose: () => { if (panelOpen) void loadPanelData({ draw: renderAround }); } });
    } catch (error) {
        console.error('[UCP] The board did not open:', error);
        showToast('That didn’t open. Check your connection and try again.', 3000, 'error');
    } finally { trigger.disabled = false; }
}

let boardSheet = null;
function boardStyles() {
    return boardSheet ||= new Promise((resolve, reject) => {
        const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/css/plan-board.css', onload: resolve });
        link.onerror = () => { link.remove(); boardSheet = null; reject(new Error('The styles did not load')); };
        document.head.append(link);
    });
}

export function toggleFullscreen() {
    const panel = document.getElementById('unified-chat-panel');
    if (!panel) return;

    isFullscreen = !isFullscreen;

    if (isFullscreen) {
        panel.classList.add('ucp-fullscreen');
        document.body.classList.add('ucp-fullscreen-active');
    } else {
        panel.classList.remove('ucp-fullscreen');
        document.body.classList.remove('ucp-fullscreen-active');
    }

    // Update icon
    const icon = document.getElementById('ucp-fullscreen-icon');
    if (icon) {
        icon.innerHTML = isFullscreen ? '&#x2716;' : '&#x26F6;';
    }

    // Update button title
    const btn = document.getElementById('ucp-fullscreen-btn');
    if (btn) {
        btn.title = isFullscreen ? 'Exit full screen' : 'Full screen';
    }

    // Show/hide video area based on stream state
    updateUCPVideoArea();
}

export function updateUCPVideoArea() {
    const videoArea = document.getElementById('ucp-video-area');
    if (!videoArea) return;

    const streamActive = state.stream?.isActive;

    // Show video area only when in fullscreen AND stream is active
    if (isFullscreen && streamActive) {
        videoArea.style.display = '';
    } else {
        videoArea.style.display = 'none';
    }
}

export function updateUCPLiveBadge() {
    const badge = document.getElementById('ucp-live-badge');
    if (!badge) return;

    badge.style.display = state.stream?.isActive ? '' : 'none';
}

export function isUCPFullscreen() {
    return isFullscreen;
}

export function exitFullscreen() {
    if (!isFullscreen) return;
    toggleFullscreen();
}

// ===== v3.8 PHASE 3: FOCUS ITEM BAR & CONTEXTUAL TAGGING =====

/**
 * Set up the focus item bar (shown during active streams).
 * The focus item bar allows the host (or editors) to designate a plan item
 * as the current discussion topic. Messages sent while a focus item is active
 * are auto-tagged to that item.
 */
function setupFocusBar() {
    const focusSelect = document.getElementById('ucp-focus-select');
    const clearBtn = document.getElementById('ucp-focus-clear');

    if (focusSelect) {
        focusSelect.addEventListener('change', () => {
            const itemId = focusSelect.value || null;
            setFocusItem(itemId);
        });
    }

    if (clearBtn) {
        clearBtn.addEventListener('click', () => {
            setFocusItem(null);
        });
    }
}

/**
 * Set or clear the focus item for the current stream.
 * Updates state, UI, and broadcasts via Pusher.
 * @param {string|null} itemId - Plan item record ID, or null to clear
 */
function setFocusItem(itemId) {
    console.warn('[SYNC DEBUG] setFocusItem called:', {
        itemId,
        previousFocusItemId: state.stream?.focusItemId,
        streamActive: state.stream?.isActive,
    });
    setState({ stream: { focusItemId: itemId || null } });
    updateFocusBarUI();

    // Broadcast to other users via custom event
    window.dispatchEvent(new CustomEvent('ucp-focus-item-changed', {
        detail: { itemId: itemId || null }
    }));
    console.warn('[SYNC DEBUG] setFocusItem: dispatched ucp-focus-item-changed window event');

    if (itemId) {
        const record = getRecordById(itemId);
        const name = record?.fields?.Name || 'Item';
        log('UCP', `Focus item set: ${name} (${itemId})`);
    } else {
        log('UCP', 'Focus item cleared');
    }
}

/**
 * Update the focus bar UI to reflect current state.
 * Shows bar when stream is active, highlights when focus item is set.
 */
export function updateFocusBarUI() {
    const bar = document.getElementById('ucp-focus-bar');
    const select = document.getElementById('ucp-focus-select');
    const clearBtn = document.getElementById('ucp-focus-clear');
    if (!bar) {
        console.warn('[SYNC DEBUG] updateFocusBarUI: #ucp-focus-bar element not found in DOM');
        return;
    }

    const streamActive = state.stream?.isActive;
    const focusItemId = state.stream?.focusItemId;

    console.warn('[SYNC DEBUG] updateFocusBarUI:', {
        streamActive,
        focusItemId,
        barCurrentDisplay: bar.style.display,
        selectValue: select?.value,
        selectOptionCount: select?.options?.length,
    });

    // Show/hide focus bar based on stream state
    bar.style.display = streamActive ? '' : 'none';

    if (!streamActive) return;

    // Toggle active state
    if (focusItemId) {
        bar.classList.add('has-focus');
        if (clearBtn) clearBtn.style.display = '';
    } else {
        bar.classList.remove('has-focus');
        if (clearBtn) clearBtn.style.display = 'none';
    }

    // Sync select value
    if (select && select.value !== (focusItemId || '')) {
        const optionExists = Array.from(select.options).some(opt => opt.value === focusItemId);
        console.warn('[SYNC DEBUG] updateFocusBarUI: syncing select value', {
            currentSelectValue: select.value,
            targetFocusItemId: focusItemId,
            optionExistsInDropdown: optionExists,
        });
        if (!optionExists && focusItemId) {
            // Option not in dropdown — repopulate and try again
            console.warn('[SYNC DEBUG] updateFocusBarUI: focus item not in dropdown, repopulating');
            populateFocusSelect();
        }
        select.value = focusItemId || '';
    }
}

/**
 * Populate the focus item select dropdown with current plan items.
 * Mirrors the attach select but for the focus bar.
 */
export function populateFocusSelect() {
    const select = document.getElementById('ucp-focus-select');
    if (!select) return;

    const currentValue = select.value;
    select.innerHTML = '<option value="">No focus item</option>';

    const planItemIds = new Set();
    if (state.cart?.lockedItems) {
        state.cart.lockedItems.forEach((info, id) => planItemIds.add(id));
    }
    if (state.cart?.items) {
        state.cart.items.forEach((info, id) => planItemIds.add(id));
    }

    if (planItemIds.size === 0 && state.records?.all) {
        state.records.all.forEach(r => { if (r?.id) planItemIds.add(r.id); });
    }

    const entries = [];
    planItemIds.forEach(id => {
        const record = getRecordById(id);
        const name = record?.fields?.Name || record?.fields?.['Item Name'] || packageNameForKey(id) || 'Unknown';
        entries.push({ id, name });
    });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    entries.forEach(({ id, name }) => {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = name;
        select.appendChild(option);
    });

    // Restore selection if still valid
    if (currentValue) {
        select.value = currentValue;
    }
}

/**
 * Apply focus item from a remote Pusher event.
 * @param {string|null} itemId
 */
export function applyRemoteFocusItem(itemId) {
    console.warn('[SYNC DEBUG] applyRemoteFocusItem called:', {
        itemId,
        previousFocusItemId: state.stream?.focusItemId,
        streamActive: state.stream?.isActive,
        isHost: state.stream?.isHost,
    });
    setState({ stream: { focusItemId: itemId || null } });
    // Ensure dropdown is populated before trying to update UI
    populateFocusSelect();
    updateFocusBarUI();
    if (itemId) {
        const record = getRecordById(itemId);
        const name = record?.fields?.Name || 'Item';
        console.warn('[SYNC DEBUG] applyRemoteFocusItem: showing toast for focus:', name);
        showToast(`Focus: ${name}`);
    } else {
        console.warn('[SYNC DEBUG] applyRemoteFocusItem: showing toast for cleared focus');
        showToast('Focus item cleared');
    }
}

/**
 * Apply a remote pin event — update the context badge on a message in the DOM.
 * @param {string} messageId
 * @param {string|null} itemId
 */
export function applyRemotePin(messageId, itemId) {
    console.warn('[SYNC DEBUG] applyRemotePin called:', {
        messageId,
        itemId,
        ucpMessagesCount: ucpMessages.length,
        panelOpen,
    });

    // Update in-memory message
    const msg = ucpMessages.find(m => m.id === messageId);
    if (msg) {
        msg.componentId = itemId || null;
        console.warn('[SYNC DEBUG] applyRemotePin: in-memory message updated');
    } else {
        console.warn('[SYNC DEBUG] applyRemotePin: WARNING - message not found in ucpMessages, id:', messageId,
            'Available IDs (first 5):', ucpMessages.slice(0, 5).map(m => m.id));
    }

    // Update DOM
    const msgEl = document.querySelector(`.ucp-msg[data-message-id="${messageId}"]`);
    if (!msgEl) {
        console.warn('[SYNC DEBUG] applyRemotePin: WARNING - DOM element not found for message:', messageId,
            'UCP panel open:', panelOpen);
        return;
    }

    console.warn('[SYNC DEBUG] applyRemotePin: DOM element found, applying pin UI');

    if (itemId) {
        const record = getRecordById(itemId);
        const itemName = record?.fields?.Name || 'Item';

        // Check if context badge exists already
        let contextBadge = msgEl.querySelector('.ucp-msg-context:not(.ucp-msg-context-idea)');
        if (contextBadge) {
            const nameEl = contextBadge.querySelector('.ucp-context-name');
            if (nameEl) nameEl.textContent = itemName;
        } else {
            contextBadge = document.createElement('div');
            contextBadge.className = 'ucp-msg-context';
            contextBadge.innerHTML = `<span class="ucp-context-icon">📌</span> <span class="ucp-context-name">${escapeHtml(itemName)}</span>`;
            const header = msgEl.querySelector('.ucp-msg-header');
            if (header) {
                msgEl.insertBefore(contextBadge, header);
            } else {
                msgEl.prepend(contextBadge);
            }
        }

        // Add comment styling
        msgEl.classList.add('ucp-msg-comment');

        // Update pin button
        const pinBtn = msgEl.querySelector('.ucp-pin-btn');
        if (pinBtn) {
            pinBtn.classList.add('pinned');
            pinBtn.innerHTML = '📌 Pinned';
        }
    } else {
        // Remove pin
        const contextBadge = msgEl.querySelector('.ucp-msg-context:not(.ucp-msg-context-idea)');
        if (contextBadge) contextBadge.remove();
        msgEl.classList.remove('ucp-msg-comment');

        const pinBtn = msgEl.querySelector('.ucp-pin-btn');
        if (pinBtn) {
            pinBtn.classList.remove('pinned');
            pinBtn.innerHTML = '📌 Pin';
        }
    }
}

/**
 * Pin a message to a specific plan item.
 * Updates Airtable, local state, DOM, and broadcasts via Pusher.
 * @param {string} messageId
 * @param {string} itemId
 */
async function pinMessageToItem(messageId, itemId) {
    const record = getRecordById(itemId);
    const itemName = record?.fields?.Name || 'Item';

    console.warn('[SYNC DEBUG] pinMessageToItem called:', {
        messageId,
        itemId,
        itemName,
        messageIdStartsWithRec: messageId?.startsWith('rec'),
    });

    // Update Airtable — await to catch errors visibly
    api.updateChatMessageItemLink(messageId, itemId).then(result => {
        console.warn('[SYNC DEBUG] pinMessageToItem: Airtable update succeeded:', {
            messageId,
            itemId,
            resultId: result?.id,
        });
    }).catch(err => {
        console.warn('[SYNC DEBUG] pinMessageToItem: Airtable update FAILED:', {
            messageId,
            itemId,
            error: err.message,
        });
    });

    // Update local message state
    const msg = ucpMessages.find(m => m.id === messageId);
    if (msg) {
        msg.componentId = itemId;
        console.warn('[SYNC DEBUG] pinMessageToItem: local message updated');
    } else {
        console.warn('[SYNC DEBUG] pinMessageToItem: WARNING - message not found in ucpMessages array, id:', messageId);
    }

    // Update DOM immediately
    applyRemotePin(messageId, itemId);

    // Broadcast via window event (presentation.js picks up and sends Pusher)
    window.dispatchEvent(new CustomEvent('ucp-pin-message', {
        detail: { messageId, itemId }
    }));
    console.warn('[SYNC DEBUG] pinMessageToItem: dispatched ucp-pin-message window event');

    showToast(`Pinned to ${itemName}`);
}

/**
 * Unpin a message from its current plan item.
 * @param {string} messageId
 */
async function unpinMessage(messageId) {
    console.warn('[SYNC DEBUG] unpinMessage called:', { messageId });

    api.updateChatMessageItemLink(messageId, null).then(result => {
        console.warn('[SYNC DEBUG] unpinMessage: Airtable unpin succeeded:', { messageId, resultId: result?.id });
    }).catch(err => {
        console.warn('[SYNC DEBUG] unpinMessage: Airtable unpin FAILED:', { messageId, error: err.message });
    });

    const msg = ucpMessages.find(m => m.id === messageId);
    if (msg) {
        msg.componentId = null;
    }

    applyRemotePin(messageId, null);

    window.dispatchEvent(new CustomEvent('ucp-pin-message', {
        detail: { messageId, itemId: null }
    }));
    console.warn('[SYNC DEBUG] unpinMessage: dispatched ucp-pin-message window event');

    showToast('Pin removed');
}

/**
 * Show a compact pin picker dropdown attached to the pin button.
 * @param {string} messageId
 * @param {HTMLElement} actionsContainer
 */
function showPinPicker(messageId, actionsContainer) {
    // Remove any existing pin picker
    const existing = document.querySelector('.ucp-pin-picker.open');
    if (existing) existing.remove();

    const msg = ucpMessages.find(m => m.id === messageId);
    const currentItemId = msg?.componentId;

    const picker = document.createElement('div');
    picker.className = 'ucp-pin-picker open';

    // Gather plan items
    const planItemIds = new Set();
    if (state.cart?.lockedItems) {
        state.cart.lockedItems.forEach((info, id) => planItemIds.add(id));
    }
    if (state.cart?.items) {
        state.cart.items.forEach((info, id) => planItemIds.add(id));
    }
    if (planItemIds.size === 0 && state.records?.all) {
        state.records.all.forEach(r => { if (r?.id) planItemIds.add(r.id); });
    }

    const entries = [];
    planItemIds.forEach(id => {
        const record = getRecordById(id);
        const name = record?.fields?.Name || record?.fields?.['Item Name'] || packageNameForKey(id) || 'Unknown';
        entries.push({ id, name });
    });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    if (entries.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'ucp-pin-picker-item';
        empty.textContent = 'No plan items available';
        empty.style.color = 'var(--dk-t-999999, #999)';
        empty.style.cursor = 'default';
        picker.appendChild(empty);
    } else {
        entries.forEach(({ id, name }) => {
            const btn = document.createElement('button');
            btn.className = 'ucp-pin-picker-item';
            btn.textContent = name;
            if (id === currentItemId) {
                btn.style.fontWeight = '600';
                btn.style.color = 'var(--dk-t-5a5aab, #5a5aab)';
            }
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                picker.remove();
                pinMessageToItem(messageId, id);
            });
            picker.appendChild(btn);
        });
    }

    // Unpin option if already pinned
    if (currentItemId) {
        const unpinBtn = document.createElement('button');
        unpinBtn.className = 'ucp-pin-picker-item unpin';
        unpinBtn.textContent = 'Remove pin';
        unpinBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            picker.remove();
            unpinMessage(messageId);
        });
        picker.appendChild(unpinBtn);
    }

    actionsContainer.appendChild(picker);

    // Close on outside click
    const closeHandler = (e) => {
        if (!picker.contains(e.target)) {
            picker.remove();
            document.removeEventListener('click', closeHandler);
        }
    };
    setTimeout(() => document.addEventListener('click', closeHandler), 10);
}

// ===== UTILITIES =====

function escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function formatTime(timestamp) {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const now = new Date();
    const diffMs = now - date;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);

    if (diffMins < 1) return 'now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function isChatImageUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const clean = url.split('?')[0].toLowerCase();
    return clean.endsWith('.jpg') || clean.endsWith('.jpeg') || clean.endsWith('.png') || clean.endsWith('.webp') || clean.endsWith('.gif') || (url.includes('res.cloudinary.com') && url.includes('/upload/'));
}

export function formatMessageContent(content) {
    if (!content) return '';

    let html = escapeHtml(content);

    html = html.replace(
        /(https?:\/\/[^\s<]+)/g,
        (match) => {
            if (isChatImageUrl(match)) {
                return `<a href="${match}" target="_blank" rel="noopener" class="chat-image-attachment"><img src="${match}" alt="Attached photo" loading="lazy" class="chat-attached-image" /></a>`;
            }
            return `<a href="${match}" target="_blank" rel="noopener">${match}</a>`;
        }
    );

    html = html.replace(/\n/g, '<br>');

    return html;
}

// ===== CHAT MENU ACTIONS (Clear/Archive) =====

// The header's view dropdown: All (default) · Tasks · Open · History.
function setupChatMenuActions() {
    const select = document.getElementById('ucp-view-select');
    if (!select) return;
    select.addEventListener('change', () => setPanelView(select.value));
}

function setPanelView(value) {
    stopSelecting();
    if (value === 'toggle-community') {
        if (selectedItemId && currentFilter === 'all') sourceFilter = sourceFilter === 'plan' ? 'all' : 'plan';
        renderContent();
        return;
    }
    if (value === 'all') sourceFilter = 'all';
    if (value === 'open' || value === 'all') { currentFilter = 'all'; chatView = value; }
    else currentFilter = ['tasks', 'private'].includes(value) ? value : 'history';
    if (value === 'private') privatePerson = null;
    if (value === 'tasks') loadTaskData(true);
    shouldScrollToBottom = true;
    renderContent();
    if (panelOpen) writeChatUrl('replace');
}

// Keep the dropdown's selection and open counts current.
function syncViewSelect() {
    const select = document.getElementById('ucp-view-select');
    if (!select) return;
    let counts = { chats: 0, tasks: 0 };
    if (state.session?.id) {
        const { plan, byItem } = getOpenConversationCounts();
        counts = selectedItemId ? (byItem.get(selectedItemId) || counts) : plan;
    }
    // What the view lists, once it is known.
    const open = messagesSessionId && messagesSessionId === state.session?.id
        ? ucpMessages.filter(m => messageMatchesScope(m) && isThreadOpen(m)).length : counts.chats;
    const unread = getPrivateConversations().reduce((sum, conversation) => sum + conversation.unread, 0);
    const labels = {
        open: `Open${open ? ` (${open})` : ''}`,
        tasks: `Tasks${counts.tasks ? ` (${counts.tasks})` : ''}`,
        all: 'All',
        history: 'History',
        private: `🔒 Private${unread ? ` (${unread})` : ''}`,
        'filtered-all': sourceFilter === 'plan' ? 'All · this plan' : 'All · community',
        'toggle-community': sourceFilter === 'plan' ? 'Show community' : 'Hide community'
    };
    const view = currentViewChip();
    const isFilteredAll = selectedItemId && view === 'all' && sourceFilter !== 'all';
    for (const opt of select.options) {
        opt.textContent = labels[opt.value] || opt.textContent;
        if (opt.value === 'toggle-community') opt.hidden = !selectedItemId || currentFilter !== 'all';
        if (opt.value === 'private') opt.hidden = !canWritePrivately() && view !== 'private';
    }
    select.value = isFilteredAll ? 'filtered-all' : view;
}



// ===== Collab on chat messages (same interface as items) =====
registerCollabKind('message', {
    title: (id) => {
        const m = lookupMessage(id);
        return m ? `${m.senderName}'s message` : 'this message';
    },
    sources: (id) => {
        const m = lookupMessage(id);
        const out = [{ scope: 'plan', label: 'in this plan', icon: '👥', map: emojiUsersToMap(m?.reactions) }];
        const shared = m?.componentId ? findSharedComment(m.componentId, m.id) : null;
        if (shared) {
            const map = new Map();
            for (const [emoji, data] of Object.entries(shared.reactions || {})) {
                for (const u of data?.users || []) { if (!map.has(u)) map.set(u, new Set()); map.get(u).add(emoji); }
            }
            out.push({ scope: 'community', label: 'community', icon: '🌐', map });
        }
        return out;
    },
    scopes: (id) => (lookupMessage(id) && getCurrentUser() && !isPlanReadOnly() ? ['plan'] : []),
    mine: (id) => {
        const me = getCurrentUser();
        return emojiUsersToMap(lookupMessage(id)?.reactions).get(me?.id) || new Set();
    },
    toggle: async (id, scope, emoji) => {
        const me = getCurrentUser();
        const m = lookupMessage(id);
        if (!m || !me) return null;
        const add = !(m.reactions?.[emoji] || []).includes(me.id);
        await toggleReaction(id, emoji, add);
        return add;
    },
    selfId: () => getCurrentUser()?.id || null,
    excerpt: (id) => lookupMessage(id)?.content || '',
    // Show the replies when there are some, otherwise start one.
    openConversation: async (id) => {
        // In the task window, the reply box there is the one on screen.
        const inTask = document.querySelector(`#task-modal-overlay .task-discussion-message[data-message-id="${CSS.escape(id)}"] .task-discussion-reply`);
        if (inTask) { inTask.click(); return; }
        const m = lookupMessage(id);
        if (!m) return;
        const root = threadRoot(m);
        const shown = panelOpen && currentFilter === 'all' && messageElement(id);
        if (!shown) {
            await revealMessage(id);
            // Opening the panel shouldn't bring up the keyboard on touch screens.
            if (root !== m || !(m.replyCount > 0)) startReply(root, { focus: !window.matchMedia?.('(pointer: coarse)').matches });
            return;
        }
        if (root !== m || !(m.replyCount > 0)) { startReply(root); return; }
        const wrapper = messageElement(id).querySelector('.ucp-subthread');
        if (!wrapper) return;
        if (collapsedThreads.has(id)) toggleSubThread(id, wrapper);
        wrapper.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        wrapper.querySelector('.ucp-subthread-toggle')?.focus({ preventScroll: true });
    },
    conversations: (id) => messageReplies(id),
    reveal: (id) => revealMessage(id),
    commentCount: (id) => lookupMessage(id)?.replyCount || 0,
    openCount: (id) => {
        const m = lookupMessage(id);
        return (m?.replies || []).filter(r => !r.isDeleted).length;
    },
    latestComments: (id) => {
        const m = lookupMessage(id);
        return (m?.replies || []).filter(r => !r.isDeleted).slice(-2).reverse()
            .map(r => ({ author: r.senderName, text: r.content, at: r.timestamp, scope: 'plan' }));
    },
    comment: async (id, scope, text) => {
        const me = getCurrentUser();
        const m = lookupMessage(id);
        if (!m || !me || !state.session?.id) return false;
        const root = m.parentMessageId || m.id;
        const result = await api.postReplyMessage(root, state.session.id, null, me.id, me.name, text);
        if (result) showSavedMessage(result);
        return !!result;
    },
    statusActions: (id) => {
        const m = lookupMessage(id);
        if (!m || m.parentMessageId || isPlanReadOnly() || !getCurrentUser()) return [];
        const links = state.eventDetails.combined.get('_commentTaskLinks') || {};
        if (links[id]) return [{ label: '☑ View task', run: () => openTaskModalFromMessage(m) }];
        if (cannotEditPlan()) return [];
        const resolved = isThreadResolved(id);
        return [
            guestSharingAction('message', id),
            { label: '☑ Turn into task', run: () => openTaskModalFromMessage(m) },
            { label: resolved ? '↺ Reopen chat' : '✓ Mark resolved', run: () => { setThreadResolved(id, !resolved, getCurrentUser()); renderContent(); } }
        ].filter(Boolean);
    }
});

registerTaskCollab(getCurrentUser);

// FILE: components/collab/collabControl.js
//
// One collab interface for everything collab-able: items, variants, chat messages
// and comments (options and portions of text/images later).
//
//   • Right after the thing's name, a two-part summary: the sentiment emoji with
//     the number of reactions, then 💬 with the number of open chats (or replies).
//     Both are always there; they are gray while there is nothing to count.
//   • Selecting the emoji opens the reactions sheet (see reactionsSheet.js).
//     Selecting 💬 goes to the conversation.
//
// Each kind of thing registers an adapter; the UI is the same for all of them.
// Storage stays where it is today (plan data, chat messages, community database).
import { state, getRecordById, getAggregateReactions } from '../../state.js';
import * as api from '../../api.js';
import { showToast } from '../../ui.js';
import { isPlanReadOnly } from '../../utils/planAccess.js';
import { COLLAB_REACTIONS, mergeReactionMaps, summarizeReactions } from '../../utils/collabSummary.js';
import {
    toggleCommunityReactionForRecord, addCommunityCommentForRecord, communityUserMapForRecord,
    communityCommentCountForRecord, COLLAB_GUEST_ID, isPublicIdeaRecord, collabStageOf, COLLAB_STAGE_LABELS,
    latestCommunityComments, collabIdeaStageActions
} from '../publicCatalog.js';
import { getOpenConversationCounts, planMessagesForItem } from '../../utils/openConversations.js';
import { taskMessageText } from '../../utils/taskDiscussion.js';

const adapters = new Map();
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Adapter shape (all functions receive the thing's id):
 *   title(id)                      -> string
 *   sources(id)                    -> [{ scope, label, icon, map: Map<user, Set<emoji>> }]
 *   scopes(id)                     -> scopes the viewer can react in, preferred first
 *   mine(id, scope)                -> Set<emoji> the viewer reacted in that scope
 *   toggle(id, scope, emoji)       -> Promise<boolean|null>
 *   commentCount?(id)              -> number
 *   openCount?(id)                 -> open chat/reply count shown beside 💬
 *   selfId?(id)                    -> the viewer's user id in this thing's reactions
 *   excerpt?(id)                   -> a line of the thing's text, shown in the sheet
 *   latestComments?(id)            -> [{ author, text, scope }] newest first (menu preview)
 *   moreDetails?(id)               -> open the full detail view
 *   comment?(id, scope, text)      -> Promise<boolean>
 *   openConversation?(id, supEl)   -> go to the thing's chats or replies
 *   statusActions?(id)             -> [{ label, run }]
 *   stage?(id)                     -> short status label shown in the menu
 */
export function registerCollabKind(kind, adapter) {
    adapters.set(kind, adapter);
}

function summaryFor(kind, id) {
    const adapter = adapters.get(kind);
    if (!adapter) return summarizeReactions(new Map());
    const sources = adapter.sources(id) || [];
    return summarizeReactions(mergeReactionMaps(...sources.map(s => s.map)));
}

function supParts(kind, id) {
    const s = summaryFor(kind, id);
    const adapter = adapters.get(kind);
    const open = adapter?.openCount ? Number(adapter.openCount(id)) || 0 : 0;
    return { s, open };
}

function reactLabel({ s }, title) {
    const summary = s.has ? `${s.label}, ${s.total} reaction${s.total === 1 ? '' : 's'}` : 'No reactions yet';
    return `${summary}. See reactions to ${title || 'this'}`;
}

function chatLabel({ open }, kind, title) {
    const noun = kind === 'item' ? (open === 1 ? 'open chat' : 'open chats') : (open === 1 ? 'reply' : 'replies');
    return `${open > 0 ? open : 'No'} ${noun}. Open the conversation about ${title || 'this'}`;
}

/** The summary to place right after a name: sentiment emoji + reactions, 💬 + open chats. */
export function collabSupHTML(kind, id, title = '') {
    if (!kind || id == null) return '';
    const parts = supParts(kind, id);
    const { s, open } = parts;
    const react = reactLabel(parts, title);
    const chat = chatLabel(parts, kind, title);
    return `<span class="collab-sup" data-collab-kind="${esc(kind)}" data-collab-id="${esc(id)}" data-collab-title="${esc(title)}">`
        + `<span class="collab-sup-part collab-sup-react${s.has ? '' : ' is-empty'}" role="button" tabindex="0" aria-haspopup="dialog" aria-label="${esc(react)}" title="${esc(react)}"><span class="collab-sup-emoji">${s.has ? esc(s.emoji) : '☺'}</span><span class="collab-sup-count">${s.total || ''}</span></span>`
        + `<span class="collab-sup-part collab-sup-chat${open > 0 ? '' : ' is-empty'}" role="button" tabindex="0" aria-label="${esc(chat)}" title="${esc(chat)}"><span class="collab-sup-emoji">💬</span><span class="collab-sup-count">${open || ''}</span></span>`
        + '</span>';
}

function supSelector(kind = null, id = null) {
    return kind
        ? `.collab-sup[data-collab-kind="${CSS.escape(kind)}"]${id != null ? `[data-collab-id="${CSS.escape(String(id))}"]` : ''}`
        : '.collab-sup';
}

/** Re-draw every summary for one thing (or all of them), in place so focus is kept. */
export function refreshCollabSups(kind = null, id = null) {
    document.querySelectorAll(supSelector(kind, id)).forEach(el => {
        const parts = supParts(el.dataset.collabKind, el.dataset.collabId);
        const title = el.dataset.collabTitle || '';
        const draw = (part, emoji, count, label) => {
            if (!part) return;
            part.querySelector('.collab-sup-emoji').textContent = emoji;
            part.querySelector('.collab-sup-count').textContent = count || '';
            part.classList.toggle('is-empty', !count);
            part.setAttribute('aria-label', label);
            part.title = label;
        };
        draw(el.querySelector('.collab-sup-react'), parts.s.has ? parts.s.emoji : '☺', parts.s.total, reactLabel(parts, title));
        draw(el.querySelector('.collab-sup-chat'), '💬', parts.open, chatLabel(parts, el.dataset.collabKind, title));
    });
}

// ===== Selecting a summary =====

function recordIdFor(kind, id) {
    if (kind === 'variant') return String(id).slice(0, String(id).lastIndexOf('::'));
    return id;
}

async function openPanelForItem(recordId) {
    const { openUCPConversations } = await import('../unifiedChatPanel.js');
    // On touch screens, focusing the message box would bring up the keyboard.
    openUCPConversations(recordId, { focusInput: !window.matchMedia?.('(pointer: coarse)').matches });
}

/** The adapter registered for a kind of thing, or null. */
export function getCollabAdapter(kind) {
    return adapters.get(kind) || null;
}

/** Combined reactions on a thing: its sources and the merged Map<user, Set<emoji>>. */
export function getCollabReactions(kind, id) {
    const sources = adapters.get(kind)?.sources(id) || [];
    return { sources, map: mergeReactionMaps(...sources.map(s => s.map)) };
}

/** Go to a thing's chats: the conversations panel for an item, the replies for a chat. */
export function openCollabConversation(kind, id, supEl = null) {
    const adapter = adapters.get(kind);
    if (adapter?.openConversation) {
        adapter.openConversation(id, supEl || document.querySelector(supSelector(kind, id)));
        return;
    }
    openPanelForItem(recordIdFor(kind, id));
}

/** Open the reactions sheet for a thing. `showAll` starts with every emoji listed. */
export async function openCollabReactions(kind, id, { showAll = false } = {}) {
    if (!adapters.has(kind)) return;
    const { openReactionsSheet } = await import('./reactionsSheet.js');
    openReactionsSheet(kind, id, { showAll });
}

/** Put focus back on a thing's summary (it may have been re-drawn meanwhile). */
export function focusCollabSup(kind, id) {
    document.querySelector(`${supSelector(kind, id)} .collab-sup-react`)?.focus({ preventScroll: true });
}

/** Where an item's reactions and comments go right now ('plan' | 'community' | null). */
export function resolveItemScope(recordId, preferred = null) {
    const scopes = adapters.get('item')?.scopes(recordId) || [];
    return scopes.includes(preferred) ? preferred : (scopes[0] || null);
}

/** The status actions a thing offers this person. */
export function getCollabStatusActions(kind, id) {
    const adapter = adapters.get(kind);
    return adapter?.statusActions ? adapter.statusActions(id) : [];
}

function supWithin(el) {
    return el?.classList?.contains('collab-sup') ? el : el?.querySelector?.('.collab-sup') || null;
}

/** Open the reactions sheet for the thing whose summary is inside (or is) `el`. */
export function openCollabReactionsFor(el) {
    const sup = supWithin(el);
    if (!sup) return false;
    openCollabReactions(sup.dataset.collabKind, sup.dataset.collabId);
    return true;
}

/** Open the conversation for the thing whose summary is inside (or is) `el`. */
export function openCollabConversationFor(el) {
    const sup = supWithin(el);
    if (!sup) return false;
    openCollabConversation(sup.dataset.collabKind, sup.dataset.collabId, sup);
    return true;
}

/**
 * The item header shown at the top of the conversations panel when it is scoped
 * to one item: combined summary, 👥/🌐 breakdown, one-click reactions with the
 * This plan / Community choice (which also decides where comments go), and the
 * status actions this person may take.
 * @param {string} recordId
 * @param {{ scope: string|null, onScopeChange: Function, onChange: Function }} opts
 */
export function buildItemCollabHeader(recordId, { scope = null, onScopeChange = () => {}, onChange = () => {} } = {}) {
    const adapter = adapters.get('item');
    const el = document.createElement('div');
    el.className = 'ucp-item-collab';
    if (!adapter || !getRecordById(recordId)) return el;
    const scopes = adapter.scopes(recordId) || [];
    const active = scopes.includes(scope) ? scope : scopes[0] || null;
    const sources = adapter.sources(recordId) || [];
    const s = summarizeReactions(mergeReactionMaps(...sources.map(x => x.map)));
    const mine = active ? (adapter.mine(recordId, active) || new Set()) : new Set();
    const stage = adapter.stage ? adapter.stage(recordId) : '';
    const open = adapter.openSummary ? adapter.openSummary(recordId) : '';
    el.innerHTML = `
        <div class="collab-menu-head">
            <span class="collab-menu-emoji" aria-hidden="true">${s.has ? esc(s.emoji) : '☺'}</span>
            <div class="collab-menu-summary">
                ${stage ? `<div class="collab-menu-title"><span class="collab-menu-stage">${esc(stage)}</span></div>` : ''}
                <div class="collab-menu-meta">${s.has
                    ? `<strong>${esc(s.label)}</strong> (${s.score >= 0 ? '+' : ''}${s.score.toFixed(1)}) · ${s.total} reaction${s.total === 1 ? '' : 's'} from ${s.people} ${s.people === 1 ? 'person' : 'people'}`
                    : 'No reactions yet. Be the first to weigh in.'}</div>
                <div class="collab-menu-breakdown">${sources.map(x => `${x.icon} ${summarizeReactions(x.map).people} ${esc(x.label)}`).join(' · ')}${open ? ` · 💬 ${esc(open)}` : ''}</div>
            </div>
        </div>
        ${active ? `<div class="collab-menu-reactions" role="group" aria-label="React">
            ${COLLAB_REACTIONS.map(emoji => `<button type="button" class="collab-react-btn${mine.has(emoji) ? ' mine' : ''}" data-emoji="${esc(emoji)}" aria-pressed="${mine.has(emoji)}" title="${esc(emoji)}">${esc(emoji)}${s.counts[emoji] ? `<span class="collab-react-count">${s.counts[emoji]}</span>` : ''}</button>`).join('')}
            <button type="button" class="collab-more-btn" aria-haspopup="dialog" aria-label="More reactions" title="More reactions">+</button>
        </div>` : '<div class="collab-menu-note">Sign in to collab on this.</div>'}
        <div class="collab-menu-actions"></div>`;
    el.querySelectorAll('.collab-react-btn').forEach(b => b.addEventListener('click', async () => {
        b.disabled = true;
        await adapter.toggle(recordId, active, b.dataset.emoji);
        refreshCollabSups('item', recordId);
        window.dispatchEvent(new CustomEvent('collab-updated', { detail: { kind: 'item', id: recordId } }));
        onChange();
    }));
    el.querySelector('.collab-more-btn')?.addEventListener('click', () => openCollabReactions('item', recordId, { showAll: true }));
    const actions = el.querySelector('.collab-menu-actions');
    for (const action of getCollabStatusActions('item', recordId)) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'collab-menu-action is-status';
        b.textContent = action.label;
        b.addEventListener('click', async () => { await action.run(); refreshCollabSups('item', recordId); onChange(); });
        actions.appendChild(b);
    }
    return el;
}

let wired = false;
export function initCollabControl() {
    if (wired) return;
    wired = true;
    // Capture phase, so selecting a summary never also opens/drags the card under it.
    const activate = (e) => {
        const sup = e.target.closest?.('.collab-sup');
        if (!sup) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.target.closest('.collab-sup-chat')) openCollabConversationFor(sup);
        else openCollabReactionsFor(sup);
    };
    document.addEventListener('click', activate, true);
    document.addEventListener('pointerdown', (e) => {
        if (e.target.closest?.('.collab-sup')) e.stopPropagation();
    }, true);
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') activate(e);
    }, true);
    // Reactions arrive from collaborators, saves and the community load: keep sups current.
    document.addEventListener('planStateChanged', () => refreshCollabSups());
    window.addEventListener('open-conversations-updated', () => refreshCollabSups());
    window.addEventListener('collab-updated', (e) => refreshCollabSups(e.detail?.kind || null, e.detail?.id ?? null));
}

// ===== Adapters: items and their variants =====

function me() {
    const u = state.session?.user || {};
    return { id: u.id || null, name: u.name || 'You', signedIn: !!u.isAuthenticated };
}

function inPlan(id) {
    return !!(state.cart?.lockedItems?.has(id) || state.cart?.items?.has(id));
}

function planWritable(id) {
    return inPlan(id) && !!state.session?.id && !isPlanReadOnly() && !!me().id;
}

registerCollabKind('item', {
    title: (id) => getRecordById(id)?.fields?.Name || 'this item',
    stage: (id) => {
        const record = getRecordById(id);
        if (!record || !isPublicIdeaRecord(record)) return '';
        return COLLAB_STAGE_LABELS[collabStageOf(record)] || '';
    },
    // Always combined: this plan's collaborators plus the whole community.
    sources: (id) => {
        const record = getRecordById(id);
        const out = [];
        const planMap = getAggregateReactions(id);
        if (inPlan(id) || planMap.size > 0) out.push({ scope: 'plan', label: 'in this plan', icon: '👥', map: planMap });
        if (record) out.push({ scope: 'community', label: 'community', icon: '🌐', map: communityUserMapForRecord(record) });
        return out;
    },
    // In the plan view, a plan item's reactions default to the plan.
    scopes: (id) => {
        const list = [];
        const preferPlan = document.body.classList.contains('presentation-active');
        if (planWritable(id)) list.push('plan');
        if (getRecordById(id)) list.push('community');
        void preferPlan; return list; // chats live in the plan; reactions follow (community when not in the plan)
    },
    mine: (id, scope) => {
        const user = me();
        if (scope === 'plan') {
            const data = state.session?.reactions?.get(id)?.get(user.id);
            return data instanceof Set ? data : new Set(data ? [data] : []);
        }
        return communityUserMapForRecord(getRecordById(id)).get(user.id || COLLAB_GUEST_ID) || new Set();
    },
    toggle: async (id, scope, emoji) => {
        if (scope === 'plan') {
            const { togglePlanReaction } = await import('../presentation/reactions.js');
            return togglePlanReaction(id, emoji);
        }
        const record = getRecordById(id);
        return record ? toggleCommunityReactionForRecord(record, emoji) : null;
    },
    commentCount: (id) => communityCommentCountForRecord(getRecordById(id)) + planMessagesForItem(id).length,
    // Open comments: this plan's open chats/tasks on the item, plus community comments.
    openCount: (id) => {
        const plan = inPlan(id) ? (getOpenConversationCounts().byItem.get(id)?.total || 0) : 0;
        return plan + communityCommentCountForRecord(getRecordById(id));
    },
    openSummary: (id) => {
        const c = inPlan(id) ? getOpenConversationCounts().byItem.get(id) : null;
        const parts = [];
        if (c?.chats) parts.push(`${c.chats} open chat${c.chats === 1 ? '' : 's'}`);
        if (c?.tasks) parts.push(`${c.tasks} open task${c.tasks === 1 ? '' : 's'}`);
        const community = communityCommentCountForRecord(getRecordById(id));
        if (community) parts.push(`${community} community comment${community === 1 ? '' : 's'}`);
        return parts.join(' · ');
    },
    latestComments: (id) => {
        const plan = planMessagesForItem(id).slice(0, 2).map(r => ({
            author: r.fields.SenderName || 'Someone', text: taskMessageText(r.fields.Content || '').replace(/^\[IDEA\]\s*/, ''),
            at: r.fields.Timestamp || r.createdTime, scope: 'plan'
        }));
        return [...plan, ...latestCommunityComments(getRecordById(id), 2)]
            .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
            .slice(0, 2);
    },
    comment: async (id, scope, text) => {
        if (scope === 'plan') {
            const user = me();
            const result = await api.postChatMessage(state.session.id, user.id, user.name, text, id);
            if (result) window.dispatchEvent(new CustomEvent('plan-chat-activity'));
            return !!result;
        }
        const created = await addCommunityCommentForRecord(getRecordById(id), text);
        return !!created;
    },
    // The one full view for every access point: the item detail, opened at its Collab section.
    // "Suggest a version" opens the item detail at its Versions list.
    moreDetails: async (id) => {
        const record = getRecordById(id);
        if (!record) return;
        const { showDetailModal } = await import('../modal.js');
        await showDetailModal(record);
        setTimeout(() => document.getElementById('modal-item-variations')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 350);
    },
    statusActions: (id) => {
        const record = getRecordById(id);
        const list = [];
        // Plan status, for plan collaborators (in the plan view).
        if (document.body.classList.contains('presentation-active') && planWritable(id)) {
            const locked = state.cart.lockedItems.has(id);
            const completed = state.session.completedItems?.has?.(id);
            const run = (fn) => async () => { const m = await import('../presentation/itemActions.js'); await m[fn](id); };
            if (!locked) list.push({ label: '🔒 Lock in', run: run('lockItem') });
            if (locked) list.push({ label: '💡 Move to Ideas', run: run('moveToIdeas') });
            if (!completed) list.push({ label: '✓ Mark complete', run: run('completeItem') });
            list.push({ label: '📦 Archive', run: run('archiveItem') });
            list.push({ label: '✕ Remove from plan', run: run('deleteItem') }); // asks to confirm
        }
        // Move the item, with all of its chats and tasks, to another plan (any view).
        if (planWritable(id)) {
            list.push({ label: '↪ Move to another plan', run: async () => {
                const { showMoveItemDialog } = await import('../moveItemDialog.js');
                await showMoveItemDialog(id);
            } });
        }
        // Collab stage, for store admins.
        if (record && isPublicIdeaRecord(record)) list.push(...collabIdeaStageActions(record));
        return list;
    }
});

// Variants: community reactions and comments on one version of an item.
// id = "<recordId>::<variationId>"
const splitVariant = (id) => {
    const at = String(id).lastIndexOf('::');
    return { recordId: String(id).slice(0, at), variationId: Number(String(id).slice(at + 2)) };
};

registerCollabKind('variant', {
    title: (id) => {
        const { recordId } = splitVariant(id);
        return `a version of ${getRecordById(recordId)?.fields?.Name || 'this item'}`;
    },
    sources: (id) => {
        const { recordId, variationId } = splitVariant(id);
        const record = getRecordById(recordId);
        return record ? [{ scope: 'community', label: 'community', icon: '🌐', map: communityUserMapForRecord(record, variationId) }] : [];
    },
    scopes: (id) => (getRecordById(splitVariant(id).recordId) ? ['community'] : []),
    mine: (id) => {
        const { recordId, variationId } = splitVariant(id);
        return communityUserMapForRecord(getRecordById(recordId), variationId).get(me().id || COLLAB_GUEST_ID) || new Set();
    },
    toggle: (id, scope, emoji) => {
        const { recordId, variationId } = splitVariant(id);
        const record = getRecordById(recordId);
        return record ? toggleCommunityReactionForRecord(record, emoji, variationId) : null;
    },
    commentCount: (id) => {
        const { recordId, variationId } = splitVariant(id);
        return communityCommentCountForRecord(getRecordById(recordId), variationId);
    },
    comment: async (id, scope, text) => {
        const { recordId, variationId } = splitVariant(id);
        return !!(await addCommunityCommentForRecord(getRecordById(recordId), text, variationId));
    },
    openCount: (id) => {
        const { recordId, variationId } = splitVariant(id);
        return communityCommentCountForRecord(getRecordById(recordId), variationId);
    },
    moreDetails: (id) => adapters.get('item').moreDetails(splitVariant(id).recordId)
});

// FILE: components/collab/reactionsSheet.js
//
// The reactions sheet: everything behind a thing's summary emoji, for anything
// that has one (items, versions, chat messages, replies, community comments).
// It slides up on phones and opens as a card on larger screens, over whatever the
// person was looking at:
//   • the overall sentiment, how many reactions and how many people;
//   • every emoji with its count (select one to see who used it), and who reacted;
//   • the quick eight, and + More for every emoji the app scores;
//   • its chats, tasks or replies, each with its own summary. Selecting one shows the
//     same view for it, with Back.
//
// It is a native modal <dialog>, so it sits above the item view, plan view and
// panels, and keeps keyboard focus inside. Reading and toggling reactions goes
// through the thing's collab adapter (see collabControl.js).
import { state } from '../../state.js';
import { planHtml, planText } from '../../utils/planWording.js';
import { isPlanReadOnly } from '../../utils/planAccess.js';
import { taskStatusLabel } from './taskCard.js';
import { COLLAB_REACTIONS, allReactionGroups, listReactors, summarizeReactions } from '../../utils/collabSummary.js';
import { collabUserName, COLLAB_GUEST_ID } from '../publicCatalog.js';
import {
    getCollabAdapter, getCollabReactions, openCollabConversation, refreshCollabSups, focusCollabSup, resolveItemScope
} from './collabControl.js';

const MAX_PEOPLE = 60;
const FIRST_THREADS = 5;
const SCOPE_LABELS = { plan: '👥 This {plan}', community: '🌐 Community' };
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

let current = null; // the open sheet: { dialog, close }

export function closeReactionsSheet() {
    current?.dialog.close();
}

const isItem = (kind) => kind === 'item' || kind === 'variant';

export function openReactionsSheet(firstKind, firstId, { showAll = false } = {}) {
    if (!getCollabAdapter(firstKind)) return;
    closeReactionsSheet();

    // What the sheet is showing now, and what Back returns to.
    let kind, id, adapter, scope, filter, allShown, allThreads;
    const back = [];
    function point(nextKind, nextId) {
        kind = nextKind;
        id = nextId;
        adapter = getCollabAdapter(kind);
        scope = kind === 'item' ? resolveItemScope(id) : (adapter.scopes(id) || [])[0] || null;
        filter = null;
        allShown = false;
        allThreads = false;
    }
    point(firstKind, firstId);
    let goToConversation = false;

    const dialog = document.createElement('dialog');
    dialog.className = 'reactions-sheet';
    dialog.setAttribute('aria-labelledby', 'reactions-sheet-title');
    dialog.innerHTML = `
        <div class="reactions-sheet-body">
            <header class="reactions-sheet-head">
                <button type="button" class="reactions-sheet-back" aria-label="Back" title="Back" hidden>‹</button>
                <div class="reactions-sheet-heading">
                    <h2 id="reactions-sheet-title"></h2>
                    <p class="reactions-sheet-excerpt" hidden></p>
                </div>
                <button type="button" class="reactions-sheet-close" aria-label="Close reactions" autofocus>×</button>
            </header>
            <div class="reactions-sheet-scroll">
                <div class="reactions-sheet-summary" aria-live="polite"></div>
                <div class="reactions-sheet-filters" role="group" aria-label="Filter by emoji"></div>
                <ul class="reactions-sheet-people" aria-label="Who reacted"></ul>
                <section class="reactions-sheet-react" aria-label="Add your reaction">
                    <div class="reactions-sheet-scopes" role="group" aria-label="Where your reaction goes"></div>
                    <div class="reactions-sheet-quick"></div>
                    <p class="reactions-sheet-status" role="status"></p>
                    <div class="reactions-sheet-all" id="reactions-sheet-all" hidden></div>
                </section>
                <section class="reactions-sheet-threads" aria-labelledby="reactions-sheet-threads-title" hidden>
                    <h3 id="reactions-sheet-threads-title"></h3>
                    <div class="reactions-sheet-thread-list"></div>
                </section>
            </div>
            <footer class="reactions-sheet-foot"><button type="button" class="reactions-sheet-conversation"></button></footer>
        </div>`;
    const $ = (selector) => dialog.querySelector(selector);
    const status = $('.reactions-sheet-status');

    const selfId = () => adapter.selfId?.(id) || state.session?.user?.id || COLLAB_GUEST_ID;
    const nameOf = (person) => {
        if (person.isSelf || person.userId === COLLAB_GUEST_ID) return 'You';
        return person.userId.startsWith('anon:') ? 'Someone' : collabUserName(person.userId);
    };
    const mine = () => (scope ? adapter.mine(id, scope) || new Set() : new Set());

    const emojiButton = (emoji) => `<button type="button" class="collab-react-btn" data-emoji="${esc(emoji)}"><span aria-hidden="true">${esc(emoji)}</span><span class="collab-react-count" hidden></span></button>`;

    // Replace a group of buttons without losing the one that has focus.
    function setButtons(host, html, key) {
        const focused = host.contains(document.activeElement) ? document.activeElement.dataset[key] : null;
        host.innerHTML = html;
        if (focused == null) return;
        const again = [...host.querySelectorAll('button')].find(b => b.dataset[key] === focused);
        (again || host.querySelector('button') || $('.reactions-sheet-close')).focus({ preventScroll: true });
    }

    function render() {
        const { sources, map } = getCollabReactions(kind, id);
        const s = summarizeReactions(map);
        if (filter && !s.counts[filter]) filter = null;

        $('#reactions-sheet-title').textContent = adapter.title(id);
        const excerpt = String(adapter.excerpt?.(id) || '').trim();
        $('.reactions-sheet-excerpt').textContent = excerpt;
        $('.reactions-sheet-excerpt').hidden = !excerpt;

        const summary = s.has
            ? `<span class="reactions-sheet-emoji" aria-hidden="true">${esc(s.emoji)}</span>
               <div><strong>${esc(s.label)}</strong> <span class="reactions-sheet-score">${s.score >= 0 ? '+' : ''}${s.score.toFixed(1)}</span>
               <div class="reactions-sheet-meta">${plural(s.total, 'reaction')} from ${plural(s.people, 'person', 'people')}</div>
               ${sources.length > 1 ? `<div class="reactions-sheet-meta">${sources.map(x => `${x.icon} ${summarizeReactions(x.map).people} ${esc(x.label)}`).join(' · ')}</div>` : ''}</div>`
            : `<span class="reactions-sheet-emoji is-empty" aria-hidden="true">☺</span>
               <div><strong>No reactions yet</strong>${scope ? '<div class="reactions-sheet-meta">Be the first to weigh in.</div>' : ''}</div>`;
        const summaryEl = $('.reactions-sheet-summary');
        if (summaryEl.dataset.html !== summary) { summaryEl.innerHTML = summary; summaryEl.dataset.html = summary; }

        const used = Object.entries(s.counts).sort((a, b) => b[1] - a[1]);
        $('.reactions-sheet-filters').hidden = !s.has;
        setButtons($('.reactions-sheet-filters'), s.has ? [
            `<button type="button" data-filter="" aria-pressed="${!filter}">All ${s.total}</button>`,
            ...used.map(([emoji, n]) => `<button type="button" data-filter="${esc(emoji)}" aria-pressed="${filter === emoji}">${esc(emoji)} ${n}</button>`)
        ].join('') : '', 'filter');

        const people = listReactors(map, selfId(), filter);
        $('.reactions-sheet-people').hidden = !people.length;
        $('.reactions-sheet-people').innerHTML = people.slice(0, MAX_PEOPLE)
            .map(p => `<li><span class="reactions-sheet-name">${esc(nameOf(p))}</span><span>${p.emojis.map(esc).join(' ')}</span></li>`).join('')
            + (people.length > MAX_PEOPLE ? `<li class="reactions-sheet-more-people">and ${people.length - MAX_PEOPLE} more</li>` : '');

        const scopes = adapter.scopes(id) || [];
        if (!scopes.includes(scope)) scope = scopes[0] || null;
        $('.reactions-sheet-scopes').hidden = scopes.length < 2;
        setButtons($('.reactions-sheet-scopes'), scopes.length < 2 ? '' : scopes
            .map(x => `<button type="button" data-scope="${x}" aria-pressed="${x === scope}">${SCOPE_LABELS[x] ? planHtml(SCOPE_LABELS[x]) : esc(x)}</button>`).join(''), 'scope');

        const reacted = mine();
        $('.reactions-sheet-quick').hidden = !scope;
        if (!scope) {
            $('.reactions-sheet-all').hidden = true;
            status.textContent = isPlanReadOnly() ? planText('You can view this {plan}’s reactions but not add to them.') : 'Sign in to react.';
        }
        dialog.querySelectorAll('.collab-react-btn').forEach(b => {
            const emoji = b.dataset.emoji;
            const on = reacted.has(emoji);
            const n = s.counts[emoji] || 0;
            b.classList.toggle('mine', on);
            b.setAttribute('aria-pressed', String(on));
            b.setAttribute('aria-label', n ? `${emoji}, ${plural(n, 'reaction')}` : emoji);
            const count = b.querySelector('.collab-react-count');
            count.textContent = n || '';
            count.hidden = !n;
        });

        renderThreads();
        $('.reactions-sheet-back').hidden = !back.length;
        const replies = isItem(kind) ? 0 : Number(adapter.openCount?.(id)) || 0;
        $('.reactions-sheet-conversation').textContent = isItem(kind)
            ? '💬 Open full conversation' : replies ? `💬 See ${plural(replies, 'reply', 'replies')}` : '💬 Reply';
    }

    function threadHTML(entry) {
        const target = getCollabAdapter(entry.kind);
        const sum = summarizeReactions(getCollabReactions(entry.kind, entry.id).map);
        const open = Number(target?.openCount?.(entry.id)) || 0;
        const isTask = entry.kind === 'task';
        const about = isTask ? '' : `<span class="reactions-sheet-thread-who">${esc(entry.author)}${entry.community ? ' · Community' : ''}</span>`;
        const text = isTask ? `☑ ${entry.task.fields?.Name || 'Untitled task'}` : entry.text;
        const state = entry.task ? `${isTask ? '' : '☑ '}${taskStatusLabel(entry.task)}` : entry.done ? '✓ Resolved' : '';
        return `<button type="button" class="reactions-sheet-thread${entry.done ? ' is-done' : ''}" data-thread="${esc(`${entry.kind}:${entry.id}`)}">
            <span class="reactions-sheet-thread-main">${about}<span class="reactions-sheet-thread-text">${esc(text)}</span>${state ? `<span class="reactions-sheet-thread-state">${esc(state)}</span>` : ''}</span>
            <span class="reactions-sheet-thread-sum"><span${sum.has ? '' : ' class="is-empty"'}><span aria-hidden="true">${sum.has ? esc(sum.emoji) : '☺'}</span>${sum.has ? ` ${sum.total}<span class="visually-hidden"> ${sum.total === 1 ? 'reaction' : 'reactions'}</span>` : ''}</span><span${open ? '' : ' class="is-empty"'}><span aria-hidden="true">💬</span>${open ? ` ${open}<span class="visually-hidden"> ${open === 1 ? 'reply' : 'replies'}</span>` : ''}</span></span>
        </button>`;
    }

    function renderThreads() {
        const threads = adapter.conversations?.(id) || [];
        $('.reactions-sheet-threads').hidden = !threads.length;
        $('#reactions-sheet-threads-title').textContent = kind === 'item' ? 'Chats and tasks' : 'Replies';
        const shown = allThreads ? threads : threads.slice(0, FIRST_THREADS);
        const html = shown.map(threadHTML).join('')
            + (shown.length < threads.length ? `<button type="button" class="reactions-sheet-more" data-thread="more">Show all ${threads.length}</button>` : '');
        const host = $('.reactions-sheet-thread-list');
        if (host.dataset.html === html) return;
        host.dataset.html = html;
        setButtons(host, html, 'thread');
    }

    /** Show another thing in the sheet, starting from its top. */
    function show(nextKind, nextId) {
        point(nextKind, nextId);
        status.textContent = '';
        $('.reactions-sheet-all').hidden = true;
        const more = $('.reactions-sheet-more[aria-controls]');
        more.setAttribute('aria-expanded', 'false');
        more.textContent = '+ More';
        render();
        $('.reactions-sheet-scroll').scrollTop = 0;
    }

    function setAllShown(show) {
        allShown = show;
        const all = $('.reactions-sheet-all');
        if (show && !all.childElementCount) {
            all.innerHTML = allReactionGroups(COLLAB_REACTIONS).map(g =>
                `<h3>${esc(g.label)}</h3><div class="reactions-sheet-grid" role="group" aria-label="${esc(g.label)}">${g.emojis.map(emojiButton).join('')}</div>`).join('');
        }
        all.hidden = !show;
        const more = $('.reactions-sheet-more[aria-controls]');
        more.setAttribute('aria-expanded', String(show));
        more.textContent = show ? '− Less' : '+ More';
        render();
    }

    // One change at a time: chat reactions are read, changed and saved as a whole.
    let saving = false;
    async function react(button) {
        if (saving || !scope) return;
        saving = true;
        const emoji = button.dataset.emoji;
        const target = scope;
        const before = mine().has(emoji);
        button.classList.add('is-saving');
        dialog.setAttribute('aria-busy', 'true');
        status.textContent = '';
        try {
            await adapter.toggle(id, target, emoji);
        } catch (error) {
            console.warn('[ReactionsSheet] Reaction failed:', error);
        }
        saving = false;
        button.classList.remove('is-saving');
        dialog.removeAttribute('aria-busy');
        const changed = (adapter.mine(id, target) || new Set()).has(emoji) !== before;
        if (changed) {
            refreshCollabSups(kind, id);
            window.dispatchEvent(new CustomEvent('collab-updated', { detail: { kind, id } }));
        }
        if (!dialog.isConnected) return;
        render();
        if (!changed) status.textContent = 'That reaction couldn’t be saved. Please try again.';
        else if (target === 'community' && !state.session?.user?.isAuthenticated && !before) {
            status.textContent = 'Saved on this device. Sign in to share it with the community.';
        }
    }

    $('.reactions-sheet-quick').innerHTML = COLLAB_REACTIONS.map(emojiButton).join('')
        + '<button type="button" class="reactions-sheet-more" aria-expanded="false" aria-controls="reactions-sheet-all">+ More</button>';

    dialog.addEventListener('click', (e) => {
        e.stopPropagation(); // the views underneath close menus on outside clicks
        if (e.target === dialog) { dialog.close(); return; } // the backdrop
        const button = e.target.closest('button');
        if (!button) return;
        if (saving && button.matches('.reactions-sheet-back, .reactions-sheet-thread')) return;
        if (button.matches('.reactions-sheet-close')) dialog.close();
        else if (button.matches('.reactions-sheet-back')) {
            const last = back.pop();
            show(last.kind, last.id);
            ([...dialog.querySelectorAll('.reactions-sheet-thread')].find(b => b.dataset.thread === last.from) || $('.reactions-sheet-close')).focus();
        } else if (button.dataset.thread === 'more') { allThreads = true; render(); }
        else if (button.dataset.thread) {
            const from = button.dataset.thread;
            const at = from.indexOf(':');
            back.push({ kind, id, from });
            show(from.slice(0, at), from.slice(at + 1));
            $('.reactions-sheet-back').focus();
        }
        else if (button.matches('.reactions-sheet-more')) setAllShown(!allShown);
        else if (button.matches('.reactions-sheet-conversation')) { goToConversation = true; dialog.close(); }
        else if (button.dataset.filter != null) { filter = button.dataset.filter || null; render(); }
        else if (button.dataset.scope) { scope = button.dataset.scope; status.textContent = ''; render(); }
        else if (button.dataset.emoji) react(button);
    });
    // Escape closes only this sheet, not the view underneath.
    dialog.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });

    // Stay current while open. (The sheet's own changes are drawn by react().)
    const update = () => { if (!saving) render(); };
    const events = [[document, 'planStateChanged'], [window, 'collab-updated'], [window, 'open-conversations-updated'], [window, 'tasks-state-updated']];
    events.forEach(([target, name]) => target.addEventListener(name, update));

    dialog.addEventListener('close', () => {
        events.forEach(([target, name]) => target.removeEventListener(name, update));
        dialog.remove();
        if (current?.dialog === dialog) current = null;
        if (goToConversation) openCollabConversation(kind, id);
        // The browser returns focus to what opened the sheet, unless it was re-drawn.
        else if (!document.activeElement || document.activeElement === document.body) focusCollabSup(firstKind, firstId);
    }, { once: true });

    current = { dialog };
    render();
    if (showAll && scope) setAllShown(true);
    document.body.append(dialog);
    dialog.showModal();
}

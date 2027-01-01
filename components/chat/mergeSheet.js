// Merging chats and tasks: which ones stay on top, and what goes under which. Loaded when first opened.
import { placeSheet } from './placeSheet.js';
import { describeMerge, planMerge } from '../../utils/chatOrganize.mjs';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * @param {{ entries: object[], parentOf: (taskId: string) => string|null, apply: (plan: object, progress: Function) => Promise<void>, trigger?: HTMLElement }} options
 *   `entries` in the order they are shown; the first is suggested as the parent
 */
export function openMergeSheet({ entries, parentOf, apply, trigger = document.activeElement }) {
    if (document.getElementById('merge-sheet')) return;
    // A task is the better parent: it can have sub-tasks and replies.
    const parents = new Set([(entries.find(entry => entry.kind === 'task') || entries[0]).key]);
    const under = {};
    let busy = false;
    const dialog = document.createElement('dialog');
    dialog.id = 'merge-sheet';
    dialog.className = 'organize-sheet merge-sheet';
    dialog.setAttribute('aria-labelledby', 'merge-sheet-title');
    dialog.innerHTML = `
        <form>
            <header class="organize-head"><h2 id="merge-sheet-title">Merge ${entries.length} together</h2><button type="button" class="organize-close" data-close aria-label="Close">&times;</button></header>
            <div class="organize-body"><p class="merge-lead">Tap the star on what stays on top. Everything else goes under it.</p><ul class="merge-list"></ul><div class="merge-what" role="status"></div></div>
            <footer class="organize-foot"><p class="organize-status" role="status"></p><button type="submit" class="organize-go"></button></footer>
        </form>`;
    const form = dialog.querySelector('form'), list = dialog.querySelector('.merge-list'), go = dialog.querySelector('.organize-go'), status = dialog.querySelector('.organize-status');
    const plan = () => planMerge(entries, entries.map(entry => entry.key).filter(key => parents.has(key)), under, parentOf);

    function draw(focusKey = null) {
        const tops = entries.filter(entry => parents.has(entry.key));
        const first = tops[0]?.key;
        const ordered = tops.flatMap(top => [top, ...entries.filter(entry => !parents.has(entry.key) && (parents.has(under[entry.key]) ? under[entry.key] : first) === top.key)]);
        list.innerHTML = ordered.map(entry => {
            const top = parents.has(entry.key);
            const choose = !top && tops.length > 1 ? `<label class="merge-under">Under <select data-under="${esc(entry.key)}" aria-label="Where “${esc(entry.name)}” goes">${tops.map(({ key, name }) => `<option value="${esc(key)}"${(parents.has(under[entry.key]) ? under[entry.key] : first) === key ? ' selected' : ''}>${esc(name.length > 40 ? `${name.slice(0, 40)}…` : name)}</option>`).join('')}</select></label>` : '';
            return `<li class="merge-row${top ? ' is-top' : ''}"><button type="button" class="merge-star" data-star="${esc(entry.key)}" aria-pressed="${top}" aria-label="Keep “${esc(entry.name)}” on top" title="${top ? 'Stays on top' : 'Keep this on top'}">${top ? '★' : '☆'}</button><div><span class="merge-name"><span aria-hidden="true">${entry.kind === 'task' ? '☑' : '💬'}</span> ${esc(entry.name)}</span>${choose}</div></li>`;
        }).join('');
        const what = plan();
        const { text, notes } = describeMerge(entries, what);
        dialog.querySelector('.merge-what').innerHTML = what ? `<p>${esc(text)} Tasks keep their own status, date and people.</p>${notes.map(note => `<p>${esc(note)}</p>`).join('')}` : '<p>Leave at least one without a star, to go under the others.</p>';
        go.textContent = busy ? 'Merging…' : 'Merge';
        go.disabled = busy || !what;
        if (focusKey) list.querySelector(`[data-star="${CSS.escape(focusKey)}"]`)?.focus();
    }

    list.addEventListener('click', event => {
        const key = event.target.closest('[data-star]')?.dataset.star;
        if (!key) return;
        // A star on everything would leave nothing to go under it, so then it moves here instead.
        if (!parents.has(key)) { if (parents.size === entries.length - 1) parents.clear(); parents.add(key); }
        else if (parents.size > 1) parents.delete(key);
        else return;
        draw(key);
    });
    list.addEventListener('change', event => {
        const { under: key } = event.target.dataset;
        if (!key) return;
        under[key] = event.target.value;
        draw();
        list.querySelector(`[data-under="${CSS.escape(key)}"]`)?.focus();
    });
    dialog.querySelector('[data-close]').addEventListener('click', () => { if (!busy) dialog.close(); });
    dialog.addEventListener('click', event => { if (event.target === dialog && !busy) dialog.close(); });
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => { dialog.remove(); if (trigger?.isConnected) trigger.focus({ preventScroll: true }); }, { once: true });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const what = plan();
        if (busy || !what) return;
        busy = true;
        form.inert = true;
        draw();
        try {
            await apply(what, (done, total) => { status.textContent = total > 1 ? `${done + 1} of ${total}…` : ''; });
            dialog.close();
        } catch (error) {
            busy = false;
            form.inert = false;
            status.textContent = error.message || 'That didn’t work. Please try again.';
            draw();
        }
    });
    document.body.append(dialog);
    placeSheet(dialog);
    dialog.showModal();
    draw((entries.find(entry => parents.has(entry.key))).key);
}

// FILE: components/toolCreditCalculator.js
// PURPOSE: Links the "Tool Contribute" option group (Union Machine Works'
// Makerspace Build Out item) to the hosted UMW Tool Credit calculator.
//
// Flow: the user clicks "Calculate my tool's credit" under the Tool Contribute
// options → the calculator opens in an overlay (same-origin iframe) → on
// "Use in My Plan Item" it posts a UMW_TOOL_CREDIT_SUBMISSION message → we
// select the closest existing tier (common use → Basic, rentable specialty →
// Rentable) and write the exact monthly credit plus the catalog block into the
// item's Notes field. Pricing still comes from the selected tier, so totals and
// checkout behave exactly as before. The credit is counted as one month.

const CALCULATOR_PATH = '/tools/umw-tool-credit.html';
const MESSAGE_TYPE = 'UMW_TOOL_CREDIT_SUBMISSION';
const NOTE_START = '--- UMW Tool Credit ---';
const NOTE_END = '--- End Tool Credit ---';

/** True when an option group is the tool-contribution group. */
export function isToolContributionGroup(group) {
    return !!group && typeof group.name === 'string' && /\btool\s+contribut/i.test(group.name);
}

/** Index of the tier option that best matches the calculator's designation. */
export function findTierOptionIndex(options, tier) {
    if (!Array.isArray(options)) return -1;
    const patterns = tier === 'rentable_specialty'
        ? [/\brentable\b/i, /\bspecialty\b/i]
        : [/\bbasic\b/i, /\bcommon\b/i];
    for (const pattern of patterns) {
        const idx = options.findIndex(opt => pattern.test(opt?.name || ''));
        if (idx !== -1) return idx;
    }
    return -1;
}

/** Validates the message payload and returns a normalized copy, or null. */
export function normalizeSubmission(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const cents = Number(payload.credit_amount_cents);
    if (!Number.isFinite(cents) || cents < 0 || cents > 10_000_000) return null;
    const tier = payload.designation?.tier === 'rentable_specialty' ? 'rentable_specialty' : 'common_use';
    const block = typeof payload.catalog_block === 'string' ? payload.catalog_block.slice(0, 4000) : '';
    return {
        cents: Math.round(cents),
        dollars: Math.round(cents) / 100,
        tier,
        catalogBlock: block,
        submissionId: typeof payload.submission_id === 'string' ? payload.submission_id : null,
    };
}

/** Builds the Notes text, replacing a previous calculator block if present. */
export function buildNoteText(existingNote, submission, tierLabel) {
    const lines = [
        NOTE_START,
        `Exact tool contribution credit: $${submission.dollars.toFixed(2)}/mo (counted as one month in this plan)`,
        tierLabel ? `Plan tier applied: ${tierLabel}` : null,
        '',
        submission.catalogBlock,
        NOTE_END,
    ].filter(line => line !== null);
    const block = lines.join('\n');
    const current = String(existingNote || '');
    const start = current.indexOf(NOTE_START);
    const end = current.indexOf(NOTE_END);
    if (start !== -1 && end > start) {
        return current.slice(0, start) + block + current.slice(end + NOTE_END.length);
    }
    return current.trim() ? `${current.replace(/\s+$/, '')}\n\n${block}` : block;
}

function newSubmissionId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return `umw-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Selects exactly one tier in the group by clicking the existing option
 * buttons, so the modal's own selection, pricing and save logic runs.
 */
function applyTierSelection(groupContainer, targetIndex) {
    const buttons = Array.from(groupContainer.querySelectorAll('.option-btn'));
    // Deselect other tiers first, then select the target.
    buttons.forEach(btn => {
        const idx = parseInt(btn.dataset.optionIndex, 10);
        if (idx !== targetIndex && btn.classList.contains('selected')) btn.click();
    });
    const target = buttons.find(btn => parseInt(btn.dataset.optionIndex, 10) === targetIndex);
    if (target && !target.classList.contains('selected')) target.click();
}

function writeNote(text) {
    const noteEl = document.getElementById('modal-item-note');
    if (!noteEl) return false;
    noteEl.value = text;
    // The plan listens for these to save the note on items already in the plan.
    noteEl.dispatchEvent(new Event('input', { bubbles: true }));
    noteEl.dispatchEvent(new Event('change', { bubbles: true }));
    const container = document.getElementById('modal-notes-container');
    const toggle = document.getElementById('modal-notes-toggle');
    if (container && !container.classList.contains('expanded')) {
        container.classList.add('expanded');
        toggle?.setAttribute('aria-expanded', 'true');
    }
    return true;
}

function ensureStyles() {
    if (document.getElementById('umw-tool-credit-styles')) return;
    const style = document.createElement('style');
    style.id = 'umw-tool-credit-styles';
    style.textContent = `
        .umw-tool-credit-launch { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-top:8px; }
        .umw-tool-credit-btn { display:inline-flex; align-items:center; gap:6px; padding:8px 12px; border-radius:8px;
            border:1px dashed currentColor; background:transparent; color:inherit; font:inherit; font-size:0.85rem;
            font-weight:600; cursor:pointer; opacity:0.9; }
        .umw-tool-credit-btn:hover, .umw-tool-credit-btn:focus-visible { opacity:1; }
        .umw-tool-credit-status { font-size:0.8rem; opacity:0.8; }
        .umw-tool-credit-overlay { position:fixed; inset:0; z-index:2147483000; background:rgba(5,7,10,0.72);
            display:flex; align-items:center; justify-content:center; padding:16px; }
        .umw-tool-credit-dialog { position:relative; width:min(1180px,100%); height:min(92vh,980px); background:#0f1115;
            border-radius:14px; overflow:hidden; box-shadow:0 20px 60px rgba(0,0,0,0.5); display:flex; flex-direction:column; }
        .umw-tool-credit-bar { display:flex; justify-content:space-between; align-items:center; gap:12px; padding:10px 14px;
            background:#171a21; color:#eef1f7; border-bottom:1px solid #2c3342; font-size:0.9rem; }
        .umw-tool-credit-close { background:#1f242e; color:#eef1f7; border:1px solid #2c3342; border-radius:8px;
            padding:6px 12px; cursor:pointer; font:inherit; }
        .umw-tool-credit-frame { flex:1; width:100%; border:0; background:#0f1115; }
        @media (max-width:600px) { .umw-tool-credit-overlay { padding:0; } .umw-tool-credit-dialog { height:100vh; border-radius:0; } }
    `;
    document.head.appendChild(style);
}

function openCalculator({ onSubmit }) {
    ensureStyles();
    const submissionId = newSubmissionId();
    const params = new URLSearchParams({ returnOrigin: window.location.origin, submissionId });
    const previousFocus = document.activeElement;

    const overlay = document.createElement('div');
    overlay.className = 'umw-tool-credit-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'UMW tool credit calculator');
    overlay.innerHTML = `
        <div class="umw-tool-credit-dialog">
            <div class="umw-tool-credit-bar">
                <span>Fill in your tool, then choose <strong>Use in My Plan Item</strong>.</span>
                <button type="button" class="umw-tool-credit-close">Close</button>
            </div>
            <iframe class="umw-tool-credit-frame" title="UMW tool credit calculator"></iframe>
        </div>`;
    const iframe = overlay.querySelector('iframe');
    iframe.src = `${CALCULATOR_PATH}?${params.toString()}`;

    const close = () => {
        window.removeEventListener('message', onMessage);
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
        if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
    };
    const onKey = (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); close(); }
    };
    const onMessage = (event) => {
        // Only accept results from our own calculator frame for this session.
        if (event.origin !== window.location.origin) return;
        if (event.source !== iframe.contentWindow) return;
        if (event.data?.type !== MESSAGE_TYPE) return;
        const submission = normalizeSubmission(event.data.payload);
        if (!submission || submission.submissionId !== submissionId) return;
        close();
        onSubmit(submission);
    };

    overlay.querySelector('.umw-tool-credit-close').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    // Stop clicks inside the overlay from reaching the modal's own handlers.
    overlay.addEventListener('click', (e) => e.stopPropagation());
    window.addEventListener('message', onMessage);
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    overlay.querySelector('.umw-tool-credit-close').focus();
}

/**
 * Adds the calculator launcher to a rendered Tool Contribute option group.
 * Safe to call for any group; does nothing for other groups.
 */
export function attachToolCreditCalculator(groupContainer, group) {
    if (!groupContainer || !isToolContributionGroup(group)) return;
    if (groupContainer.querySelector('.umw-tool-credit-launch')) return;
    ensureStyles();

    const launch = document.createElement('div');
    launch.className = 'umw-tool-credit-launch';
    launch.innerHTML = `
        <button type="button" class="umw-tool-credit-btn">🧮 Calculate my tool's exact credit</button>
        <span class="umw-tool-credit-status" aria-live="polite"></span>`;
    const status = launch.querySelector('.umw-tool-credit-status');

    launch.querySelector('button').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openCalculator({
            onSubmit: (submission) => {
                const idx = findTierOptionIndex(group.options, submission.tier);
                const tierLabel = idx !== -1 ? group.options[idx].name : '';
                if (idx !== -1) applyTierSelection(groupContainer, idx);
                const noteEl = document.getElementById('modal-item-note');
                const wrote = writeNote(buildNoteText(noteEl?.value, submission, tierLabel));
                status.textContent = wrote
                    ? `Added $${submission.dollars.toFixed(2)}/mo${tierLabel ? ` · ${tierLabel} tier selected` : ''} · details in Notes`
                    : `Calculated $${submission.dollars.toFixed(2)}/mo`;
            },
        });
    });

    groupContainer.appendChild(launch);
}

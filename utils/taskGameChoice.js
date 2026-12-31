// Whether a quick game is offered after a task or RSVP. Kept in this browser, on unless turned off.
// Any <input type="checkbox" data-task-games> on the page shows the choice and changes it.
const KEY = 'taskGames';
let chosen = null; // used when the browser blocks storage

export function gamesOffered() {
    let saved = null;
    try { saved = localStorage.getItem(KEY); } catch { /* storage blocked */ }
    return (saved || chosen) !== 'off';
}

function syncControls() {
    const on = gamesOffered();
    document.querySelectorAll('input[data-task-games]').forEach(input => { input.checked = on; });
}

export function offerGames(on) {
    chosen = on ? 'on' : 'off';
    try { localStorage.setItem(KEY, chosen); } catch { /* kept for this page only */ }
    syncControls();
}

if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('change', event => { if (event.target.matches?.('input[data-task-games]')) offerGames(event.target.checked); });
    window.addEventListener?.('storage', event => { if (event.key === KEY || event.key === null) syncControls(); });
    syncControls();
}

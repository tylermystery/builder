// Celebration preferences are shared by the controls on this device.
const preferences = {
    taskGames: 'data-task-games',
    celebrationAnimations: 'data-celebration-animations',
    celebrationProgress: 'data-celebration-progress'
};
const choices = new Map();

function enabled(key) {
    try { return (localStorage.getItem(key) ?? choices.get(key)) !== 'off'; }
    catch { return choices.get(key) !== 'off'; }
}

export const gamesOffered = () => enabled('taskGames');
export const animationsEnabled = () => enabled('celebrationAnimations');
export const progressEnabled = () => enabled('celebrationProgress');

function syncControls() {
    for (const [key, attribute] of Object.entries(preferences)) {
        document.querySelectorAll(`input[${attribute}]`).forEach(input => { input.checked = enabled(key); });
    }
}

function setPreference(key, on) {
    const value = on ? 'on' : 'off';
    choices.set(key, value);
    try { localStorage.setItem(key, value); } catch { /* kept for this page only */ }
    syncControls();
}

export const offerGames = on => setPreference('taskGames', on);

if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('change', event => {
        for (const [key, attribute] of Object.entries(preferences)) {
            if (event.target.matches?.(`input[${attribute}]`)) setPreference(key, event.target.checked);
        }
    });
    window.addEventListener?.('storage', event => {
        if (event.key === null) choices.clear();
        else choices.delete(event.key);
        syncControls();
    });
    syncControls();
}

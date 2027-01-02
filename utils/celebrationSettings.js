// What happens on a plan when something is finished: games, their length, animations and the
// progress pop-up. A host chooses once for everyone on the plan, so it is saved with the plan's
// details under `_celebration`. Only what differs from the defaults is kept:
//
//   { games: false, animations: false, progress: false, people: false, garden: false, seconds: 120 }   (seconds 0: no time limit)
//
// `people`: each person's RSVP is a piece of the plan (utils/planRsvps.js), and answering offers a game.
//
// `garden`: the group garden (components/garden/), where finished tasks and won games are turns.
//
// Any <div data-celebration-settings> becomes the controls, for the open plan. Guests don't get them.
import { state } from '../state.js';
import { cannotEditPlan } from './planAccess.js';

export const SETTINGS_KEY = '_celebration';
export const DEFAULT_SECONDS = 60;
export const GAME_LENGTHS = [[30, '30 seconds'], [60, '1 minute'], [120, '2 minutes'], [180, '3 minutes'], [300, '5 minutes'], [0, 'No time limit']];
const SWITCHES = [['games', 'Quick games'], ['animations', 'Celebration animations'], ['progress', 'Progress pop-up'], ['people', 'Count each person’s RSVP'], ['garden', 'Group garden']];

const saved = () => {
    const value = state.eventDetails?.combined?.get(SETTINGS_KEY);
    return value && typeof value === 'object' ? value : {};
};
export const gamesOffered = () => saved().games !== false;
export const animationsEnabled = () => saved().animations !== false;
export const progressEnabled = () => saved().progress !== false;
export const peopleCounted = () => saved().people !== false;
export const gardenOn = () => saved().garden !== false;
export function gameSeconds() {
    const { seconds } = saved();
    return GAME_LENGTHS.some(([length]) => length === seconds) ? seconds : DEFAULT_SECONDS;
}
export const canChangeCelebration = () => !!state.session?.id && !cannotEditPlan();

/** Change one setting for everyone on the open plan. */
export function setCelebration(key, value) {
    if (!canChangeCelebration()) { syncControls(); return; }
    const next = { ...saved(), [key]: value };
    if (value === (key === 'seconds' ? DEFAULT_SECONDS : true)) delete next[key];
    state.eventDetails.combined.set(SETTINGS_KEY, next);
    window.triggerSave?.();
    syncControls();
    window.dispatchEvent?.(new CustomEvent('celebration-settings-changed'));
}

function build(place) {
    const inPanel = place.dataset.celebrationSettings === 'panel';
    const rows = SWITCHES.map(([key, label]) => `<label class="celebration-setting"><span>${label}</span><input type="checkbox" role="switch" data-celebration-key="${key}"></label>`);
    rows.splice(1, 0, `<label class="celebration-setting"><span>Game length</span><select data-celebration-key="seconds">${GAME_LENGTHS.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>`);
    const note = '<p class="celebration-setting-note">For everyone on <span data-celebration-plan></span></p>';
    place.innerHTML = inPanel
        ? `<details><summary>Games &amp; animations</summary>${note}${rows.join('')}</details>`
        : `<details class="plan-menu-games"><summary>Games &amp; animations</summary>${rows.join('')}</details><hr class="hamburger-dropdown-divider">`;
}

/** Show the open plan's settings in every place that has the controls. */
export function syncControls() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return;
    const allowed = canChangeCelebration();
    const values = { games: gamesOffered(), animations: animationsEnabled(), progress: progressEnabled(), people: peopleCounted(), garden: gardenOn(), seconds: gameSeconds() };
    document.querySelectorAll('[data-celebration-settings]').forEach(place => {
        if (!place.firstElementChild) build(place);
        place.hidden = !allowed;
        const name = place.querySelector('[data-celebration-plan]');
        if (name) name.textContent = state.eventDetails.combined.get('eventName') || 'the open plan';
        place.querySelectorAll('[data-celebration-key]').forEach(control => {
            const { celebrationKey: key } = control.dataset;
            if (key === 'seconds') { control.value = String(values.seconds); control.disabled = !values.games; }
            else control.checked = values[key];
        });
    });
}

if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('change', event => {
        const key = event.target.dataset?.celebrationKey;
        if (key) setCelebration(key, key === 'seconds' ? Number(event.target.value) : event.target.checked);
    });
    for (const name of ['sessionReady', 'planStateChanged', 'userLoggedIn', 'userLoggedOut']) document.addEventListener(name, syncControls);
    for (const name of ['plan-access-changed', 'plan-remote-applied']) window.addEventListener?.(name, syncControls);
    syncControls();
}

// What happens on a plan when something is finished: games, their length, animations and the
// progress pop-up. A host chooses once for everyone on the plan, so it is saved with the plan's
// details under `_celebration`. Only what differs from the defaults is kept:
//
//   { games: false, animations: false, progress: false, people: false, garden: false, bonusLimit: 3, turnLimit: 5, seconds: 120 }   (seconds 0: no time limit)
//
// `people`: each person's RSVP is a piece of the plan (utils/planRsvps.js), and answering offers a game.
//
// `garden`: the group garden (components/garden/), where finished tasks and won games are turns. `bonusLimit`, `turnLimit`: how many
// game bonuses each person can win, and turns use, in a day (0, or nothing: no limit).
//
// Any <div data-celebration-settings> becomes the controls, for the open plan. Guests don't get them.
import { state } from '../state.js';
import { LIMITS } from './gardenLimits.mjs';
import { cannotEditPlan } from './planAccess.js';

export const SETTINGS_KEY = '_celebration';
export const DEFAULT_SECONDS = 60;
export const GAME_LENGTHS = [[30, '30 seconds'], [60, '1 minute'], [120, '2 minutes'], [180, '3 minutes'], [300, '5 minutes'], [0, 'No time limit']];
const SWITCHES = [['games', 'Quick games'], ['animations', 'Celebration animations'], ['progress', 'Progress pop-up'], ['people', 'Count each person’s RSVP'], ['garden', 'Group garden']];

const limitNames = LIMITS.map(limit => [limit, limit ? String(limit) : 'No limit']);
/** The lists to choose from: what is offered, what it is until someone chooses, and which switches it needs. */
const LISTS = {
    seconds: { label: 'Game length', options: GAME_LENGTHS, usual: DEFAULT_SECONDS, needs: ['games'] },
    bonusLimit: { label: 'Game bonuses per person a day', options: limitNames, usual: 0, needs: ['games', 'garden'] },
    turnLimit: { label: 'Garden turns per person a day', options: limitNames, usual: 0, needs: ['garden'] }
};

const saved = () => {
    const value = state.eventDetails?.combined?.get(SETTINGS_KEY);
    return value && typeof value === 'object' ? value : {};
};
export const gamesOffered = () => saved().games !== false;
export const animationsEnabled = () => saved().animations !== false;
export const progressEnabled = () => saved().progress !== false;
export const peopleCounted = () => saved().people !== false;
export const gardenOn = () => saved().garden !== false;
const chosen = key => { const value = saved()[key]; return LISTS[key].options.some(([option]) => option === value) ? value : LISTS[key].usual; };
export const gameSeconds = () => chosen('seconds');
export const bonusLimit = () => chosen('bonusLimit');
export const turnLimit = () => chosen('turnLimit');
export const canChangeCelebration = () => !!state.session?.id && !cannotEditPlan();

/** Change one setting for everyone on the open plan. */
export function setCelebration(key, value) {
    if (!canChangeCelebration()) { syncControls(); return; }
    const next = { ...saved(), [key]: value };
    if (value === (LISTS[key] ? LISTS[key].usual : true)) delete next[key];
    state.eventDetails.combined.set(SETTINGS_KEY, next);
    window.triggerSave?.();
    syncControls();
    window.dispatchEvent?.(new CustomEvent('celebration-settings-changed'));
}

function build(place) {
    const inPanel = place.dataset.celebrationSettings === 'panel';
    const rows = SWITCHES.map(([key, label]) => `<label class="celebration-setting"><span>${label}</span><input type="checkbox" role="switch" data-celebration-key="${key}"></label>`);
    const list = key => `<label class="celebration-setting"><span>${LISTS[key].label}</span><select data-celebration-key="${key}">${LISTS[key].options.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>`;
    rows.splice(1, 0, list('seconds'));
    rows.push(list('turnLimit'), list('bonusLimit'));
    const note = '<p class="celebration-setting-note">For everyone on <span data-celebration-plan></span></p>';
    place.innerHTML = inPanel
        ? `<details><summary>Games &amp; animations</summary>${note}${rows.join('')}</details>`
        : `<details class="plan-menu-games"><summary>Games &amp; animations</summary>${rows.join('')}</details><hr class="hamburger-dropdown-divider">`;
}

/** Show the open plan's settings in every place that has the controls. */
export function syncControls() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return;
    const allowed = canChangeCelebration();
    const values = { games: gamesOffered(), animations: animationsEnabled(), progress: progressEnabled(), people: peopleCounted(), garden: gardenOn(), seconds: gameSeconds(), bonusLimit: bonusLimit(), turnLimit: turnLimit() };
    document.querySelectorAll('[data-celebration-settings]').forEach(place => {
        if (!place.firstElementChild) build(place);
        place.hidden = !allowed;
        const name = place.querySelector('[data-celebration-plan]');
        if (name) name.textContent = state.eventDetails.combined.get('eventName') || 'the open plan';
        place.querySelectorAll('[data-celebration-key]').forEach(control => {
            const { celebrationKey: key } = control.dataset;
            if (LISTS[key]) { control.value = String(values[key]); control.disabled = !LISTS[key].needs.every(each => values[each]); }
            else control.checked = values[key];
        });
    });
}

if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('change', event => {
        const key = event.target.dataset?.celebrationKey;
        if (key) setCelebration(key, LISTS[key] ? Number(event.target.value) : event.target.checked);
    });
    for (const name of ['sessionReady', 'planStateChanged', 'userLoggedIn', 'userLoggedOut']) document.addEventListener(name, syncControls);
    for (const name of ['plan-access-changed', 'plan-remote-applied']) window.addEventListener?.(name, syncControls);
    syncControls();
}

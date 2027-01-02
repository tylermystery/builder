// The garden in the plan: a strip with its latest plants and how many turns there are, which opens it.
import { state } from '../../state.js';
import { showToast } from '../../ui.js';
import { hasEnded } from '../../utils/eventEnd.mjs';
import { GOALS, isThirsty } from '../../utils/gardenRules.mjs';
import { cannotEditPlan } from '../../utils/planAccess.js';
import { rsvpsKnown } from '../../utils/planRsvps.js';
import { getPlanCompletion } from '../presentation/completionStatus.js';
import { finishGarden, gardenOf, hasGarden, loadGarden } from '../../utils/planGarden.js';
import { loadGardenStyles, plantPicture } from './plants.js';

const SHOWN = 6;
let finishing = null; // the plan whose garden was asked to bloom
let asked = null; // the plan it was read for

function draw() {
    const place = document.getElementById('plan-garden-strip');
    if (!place) return;
    const found = hasGarden() && gardenOf();
    place.hidden = !found;
    if (!found) return;
    const { turns, plants } = found.garden;
    const thirsty = plants.filter(plant => isThirsty(plant)).length;
    const latest = [...plants].sort((a, b) => b.growth - a.growth).slice(0, SHOWN);
    const turnsText = turns ? `${turns} ${turns === 1 ? 'turn' : 'turns'}<span> to use</span>` : 'No turns now';
    const over = eventIsOver() && plants.length > 0;
    const line = over ? 'Your garden, to keep and share' : !plants.length ? 'Plant the first seed together' : thirsty ? `${thirsty} ${thirsty === 1 ? 'plant is' : 'plants are'} thirsty` : `${plants.length} ${plants.length === 1 ? 'plant' : 'plants'} growing`;
    place.innerHTML = `<button type="button" class="garden-strip-open"><span class="garden-strip-words"><strong>Group garden</strong><span>${line}</span></span>
        <span class="garden-strip-plants">${latest.map(plant => plantPicture(plant, isThirsty(plant))).join('') || plantPicture({ seed: 'daisy', growth: 1 })}</span>
        <span class="garden-strip-turns${turns ? ' has-turns' : ''}">${turnsText}</span></button>`;
    place.firstChild.addEventListener('click', event => { void openGarden(event.currentTarget); });
}

/** The day of the event has passed: the garden is something to keep. */
export function eventIsOver() {
    const details = state.eventDetails.combined;
    return hasEnded({ Date: details.get('date'), Start_time: details.get('startTime'), End_time: details.get('endTime'), Duration: details.get('duration') });
}

/** Once everything on the plan is done the whole garden blooms. The server does that once, for everyone. */
async function bloomWhenDone() {
    const planId = state.session?.id, found = hasGarden() && gardenOf();
    if (!found || !found.mayTend || !found.garden.plants.length || found.garden.goals.done || finishing === planId || cannotEditPlan() || !rsvpsKnown()) return;
    if (getPlanCompletion().completion?.status !== 'complete') return;
    finishing = planId;
    try { await finishGarden(planId); } catch (error) { if (!error.refused) finishing = null; console.warn('[Garden] Not in bloom yet:', error?.message); }
}

export const openGarden = async () => (await import('./gardenWindow.js')).openGardenWindow();

/** For the open plan, read once; after that it is kept up to date (utils/planGarden.js). */
export async function showGardenPreview() {
    draw();
    const planId = state.session?.id;
    if (!hasGarden() || asked === planId) return;
    asked = planId;
    try { await Promise.all([loadGardenStyles(), loadGarden(planId)]); } catch (error) {
        asked = null;
        console.warn('[Garden] Not read:', error?.message);
    }
    draw();
}

window.addEventListener('plan-garden-changed', () => { draw(); void bloomWhenDone(); });
for (const name of ['plan-complete', 'plan-rsvps-known']) window.addEventListener(name, () => void bloomWhenDone());
// Reached by anyone on the plan. An open garden shows it itself.
window.addEventListener('plan-garden-goal', ({ detail }) => {
    if (detail.planId !== state.session?.id || document.getElementById('garden-window')?.open) return;
    const goal = GOALS.find(each => each.id === detail.goals[0]);
    if (goal) showToast(`🌷 The group garden reached a goal: ${goal.name}! ${goal.gives}.`, 6000, 'success', { atBottom: true });
});
for (const name of ['celebration-settings-changed', 'plan-remote-applied']) window.addEventListener(name, () => void showGardenPreview());
for (const name of ['sessionReady', 'planStateChanged']) document.addEventListener(name, () => void showGardenPreview());

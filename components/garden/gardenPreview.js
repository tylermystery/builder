// The garden in the plan: a strip with its latest plants and how many turns there are, which opens it.
import { state } from '../../state.js';
import { isThirsty } from '../../utils/gardenRules.mjs';
import { gardenOf, hasGarden, loadGarden } from '../../utils/planGarden.js';
import { loadGardenStyles, plantPicture } from './plants.js';

const SHOWN = 6;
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
    const line = !plants.length ? 'Plant the first seed together' : thirsty ? `${thirsty} ${thirsty === 1 ? 'plant is' : 'plants are'} thirsty` : `${plants.length} ${plants.length === 1 ? 'plant' : 'plants'} growing`;
    place.innerHTML = `<button type="button" class="garden-strip-open"><span class="garden-strip-words"><strong>Group garden</strong><span>${line}</span></span>
        <span class="garden-strip-plants">${latest.map(plant => plantPicture(plant, isThirsty(plant))).join('') || plantPicture({ seed: 'daisy', growth: 1 })}</span>
        <span class="garden-strip-turns${turns ? ' has-turns' : ''}">${turnsText}</span></button>`;
    place.firstChild.addEventListener('click', event => { void openGarden(event.currentTarget); });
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

window.addEventListener('plan-garden-changed', draw);
for (const name of ['celebration-settings-changed', 'plan-remote-applied']) window.addEventListener(name, () => void showGardenPreview());
for (const name of ['sessionReady', 'planStateChanged']) document.addEventListener(name, () => void showGardenPreview());

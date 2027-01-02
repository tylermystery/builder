// The group garden: choose a place, then use one of the group's turns there. Everyone with it open sees
// each change as it happens (utils/planGarden.js).
import { state } from '../../state.js';
import { gamesOffered } from '../../utils/celebrationSettings.js';
import { SEEDS, careFor, isThirsty, plotCount, stageOf, weedCount } from '../../utils/gardenRules.mjs';
import { gardenOf, loadGarden, tendGarden } from '../../utils/planGarden.js';
import { planText } from '../../utils/planWording.js';
import { WEED, loadGardenStyles, plantPicture, seedPicture } from './plants.js';

const LATELY = 6;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const turnsText = count => `${count} ${count === 1 ? 'turn' : 'turns'}`;
const DID = { plant: 'Planted. It will grow as people water it.', water: 'Watered.', feed: 'Fed. It grew twice as much.', weed: 'Pulled. The smallest plant has more room and grew.' };

function ago(at) {
    const minutes = Math.round((Date.now() - at) / 60000);
    return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} d ago`;
}

function lateText({ act, who = 'Someone', seed, count }) {
    const name = esc(who), plant = (SEEDS[seed] || 'plant').toLowerCase();
    return {
        task: count > 1 ? `${count} finished tasks added ${turnsText(count)}` : 'A finished task added a turn', bonus: `${name} won a game bonus`,
        plant: `${name} planted a ${plant}`, water: `${name} watered a ${plant}`, feed: `${name} fed a ${plant}`, weed: `${name} pulled a weed`
    }[act] || '';
}

export async function openGardenWindow() {
    if (document.getElementById('garden-window')) return;
    const planId = state.session?.id;
    if (!planId) return;
    const back = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.id = 'garden-window';
    dialog.setAttribute('aria-labelledby', 'garden-title');
    dialog.innerHTML = `<header class="garden-head"><h2 id="garden-title" tabindex="-1">Group garden</h2><span class="garden-turns"></span><button type="button" class="garden-close" aria-label="Close the garden">×</button></header>
        <div class="garden-body"><div class="garden-scene"><div class="garden-plots" role="group" aria-label="Garden"></div><div class="garden-weeds"></div></div>
        <div class="garden-side"><div class="garden-panel"></div><p class="garden-said" role="status"></p>
        <section class="garden-lately" aria-labelledby="garden-lately-title"><h3 id="garden-lately-title">Lately</h3><ul></ul></section></div></div>`;
    const [turnsPlace, plots, weeds, panel, said, lately] = ['.garden-turns', '.garden-plots', '.garden-weeds', '.garden-panel', '.garden-said', '.garden-lately'].map(each => dialog.querySelector(each));
    let chosen = null; // a place's number, or 'weed'
    let busy = false;

    const seen = () => gardenOf(planId);
    const plantAt = plot => seen()?.garden.plants.find(plant => plant.plot === plot);
    /** Where a turn helps most: something thirsty, or the first empty place. */
    function suggestion() {
        const { plants } = seen().garden;
        const thirsty = plants.filter(plant => isThirsty(plant)).sort((a, b) => a.wateredAt - b.wateredAt)[0];
        if (thirsty) return thirsty.plot;
        return Array.from({ length: plotCount(plants) }, (_, plot) => plot).find(plot => !plantAt(plot)) ?? plants[0].plot;
    }

    function drawPlots(grown) {
        const { garden } = seen();
        const count = plotCount(garden.plants);
        while (plots.children.length < count) plots.append(Object.assign(document.createElement('button'), { type: 'button', className: 'garden-plot' }));
        while (plots.children.length > count) plots.lastChild.remove();
        [...plots.children].forEach((place, plot) => {
            const plant = plantAt(plot), thirsty = plant && isThirsty(plant);
            const picture = plant ? plantPicture(plant, thirsty) + (thirsty ? '<span class="garden-drop" aria-hidden="true">💧</span>' : '') : '<span class="garden-empty" aria-hidden="true">+</span>';
            place.dataset.plot = plot;
            if (place.picture !== picture) { place.innerHTML = picture; place.picture = picture; }
            place.classList.toggle('is-grown', grown === plot);
            place.setAttribute('aria-pressed', String(chosen === plot));
            place.setAttribute('aria-label', plant ? `${SEEDS[plant.seed]}, ${stageOf(plant.growth)[2].toLowerCase()}${thirsty ? ', thirsty' : ''}` : `Empty place ${plot + 1}`);
        });
        const weedy = weedCount(garden);
        weeds.innerHTML = weedy ? `<button type="button" class="garden-weed" aria-pressed="${chosen === 'weed'}" aria-label="${weedy} ${weedy === 1 ? 'weed' : 'weeds'}">${WEED.repeat(weedy)}</button>` : '';
    }

    function drawPanel() {
        const { garden, mayTend } = seen();
        const plant = typeof chosen === 'number' ? plantAt(chosen) : null;
        const off = busy || !garden.turns || !mayTend ? ' disabled' : '';
        let html;
        if (chosen === 'weed') {
            html = `<h3>Weeds</h3><p>Pull one, and the smallest plant has more room to grow.</p><div class="garden-acts"><button type="button" data-act="weed"${off}>🌿 Pull a weed</button></div>`;
        } else if (plant) {
            const why = careFor(plant);
            const notes = [...new Set([why.water, why.feed].filter(Boolean))];
            html = `<h3>${SEEDS[plant.seed]}</h3><p>${[stageOf(plant.growth)[2], isThirsty(plant) && 'thirsty', plant.by && `planted by ${esc(plant.by)}`].filter(Boolean).join(' · ')}</p>
                <div class="garden-acts"><button type="button" data-act="water"${off || (why.water && ' disabled')}>💧 Water</button><button type="button" data-act="feed"${off || (why.feed && ' disabled')}>✨ Feed</button></div>
                ${notes.length ? `<p class="garden-note">${notes.join(' ')}</p>` : ''}`;
        } else {
            html = `<h3>Plant a seed</h3><p>Pick what grows here.</p><div class="garden-seeds">${Object.entries(SEEDS).map(([seed, name]) => `<button type="button" data-act="plant" data-seed="${seed}"${off}>${seedPicture(seed)}<span>${name}</span></button>`).join('')}</div>`;
        }
        if (!mayTend) html += '<div class="garden-earn"><p>Sign in to use the group’s turns.</p><button type="button" data-do="sign-in">Sign in</button></div>';
        else if (!garden.turns) html += `<div class="garden-earn"><p>${gamesOffered() ? 'The pot is empty. Finish a task, or win a game bonus, to add a turn.' : 'The pot is empty. Finish a task to add a turn.'}</p></div>`;
        if (gamesOffered()) html += `<button type="button" class="garden-play" data-do="play">🎁 Play for a game bonus</button>`;
        panel.innerHTML = html;
    }

    function draw(grown = null) {
        const found = seen();
        if (!found) return;
        if (chosen === null || (chosen === 'weed' && !weedCount(found.garden))) chosen = suggestion();
        const held = dialog.contains(document.activeElement) ? document.activeElement : null;
        const inPanel = held && panel.contains(held) && { ...held.dataset };
        const onWeeds = held && weeds.contains(held);
        turnsPlace.textContent = `${turnsText(found.garden.turns)} for everyone`;
        drawPlots(grown);
        drawPanel();
        const entries = found.garden.log.slice(-LATELY).reverse();
        lately.hidden = !entries.length;
        lately.querySelector('ul').innerHTML = entries.map(entry => `<li><span>${lateText(entry)}</span> <small>${ago(entry.at)}</small></li>`).join('');
        // Drawn again under the keyboard: it stays where it was, or goes to the place that was chosen.
        if (!inPanel && !onWeeds) return;
        const same = inPanel ? [...panel.querySelectorAll('button:not(:disabled)')].find(each => each.dataset.act === inPanel.act && each.dataset.seed === inPanel.seed && each.dataset.do === inPanel.do) : weeds.querySelector('button');
        (same || plots.children[chosen] || dialog.querySelector('h2')).focus({ preventScroll: true });
    }

    async function act(button) {
        if (busy) return;
        const { act: kind, seed } = button.dataset;
        const plot = chosen;
        const size = new Map(seen().garden.plants.map(plant => [plant.plot, plant.growth]));
        busy = true;
        panel.setAttribute('aria-busy', 'true');
        said.textContent = '';
        let text, done = false;
        try {
            text = await tendGarden({ act: kind, ...(typeof plot === 'number' && { plot }), ...(seed && { seed }) }, planId);
            done = !text;
        } catch (error) { text = error.message; }
        busy = false;
        panel.removeAttribute('aria-busy');
        if (!dialog.isConnected) return;
        const grown = done ? kind === 'weed' ? seen().garden.plants.find(plant => plant.growth > (size.get(plant.plot) ?? 99))?.plot : plot : null;
        draw(grown ?? null);
        said.textContent = done ? DID[kind] : text;
    }

    dialog.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (event.target === dialog || button?.matches('.garden-close')) { dialog.close(); return; }
        if (!button) return;
        if (button.dataset.plot !== undefined || button.matches('.garden-weed')) { chosen = button.matches('.garden-weed') ? 'weed' : Number(button.dataset.plot); said.textContent = ''; draw(); } else if (button.dataset.act) void act(button);
        else if (button.dataset.do === 'play') {
            dialog.close();
            const kinds = ['word', 'number', 'brain', 'person'];
            import('../taskGame.js').then(({ openTaskGame }) => openTaskGame(kinds[Math.floor(Math.random() * kinds.length)])).catch(error => console.error('[Garden] Game not opened:', error));
        } else if (button.dataset.do === 'sign-in') {
            dialog.close();
            import('../../auth.js').then(({ showUserModal }) => showUserModal()).catch(error => console.error('Could not open sign-in:', error));
        } else if (button.dataset.do === 'again') void read();
    });
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); }); // closes only this
    const onChange = ({ detail }) => { if (detail.planId === planId && !busy) draw(); };
    window.addEventListener('plan-garden-changed', onChange);
    dialog.addEventListener('close', () => { window.removeEventListener('plan-garden-changed', onChange); dialog.remove(); if (back?.isConnected) back.focus({ preventScroll: true }); }, { once: true });

    async function read() {
        if (!seen()) panel.innerHTML = '<p>Opening the garden…</p>';
        try { await loadGarden(planId); } catch (error) {
            if (!seen()) panel.innerHTML = `<p>${esc(error.message)}</p><div class="garden-acts"><button type="button" data-do="again">Try again</button></div>`;
        }
    }
    await loadGardenStyles();
    dialog.querySelector('.garden-scene').setAttribute('aria-label', planText('The garden of this {plan}'));
    document.body.append(dialog);
    dialog.showModal();
    dialog.querySelector('h2').focus({ preventScroll: true });
    draw();
    await read();
}

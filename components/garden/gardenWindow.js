// The group garden: choose a place, then use one of the group's turns there. Everyone with it open sees
// each change as it happens (utils/planGarden.js).
import { state } from '../../state.js';
import { bonusLimit, gamesOffered, turnLimit } from '../../utils/celebrationSettings.js';
import { GOALS, SEEDS, TASK_TURNS, careFor, goalOfSeed, isThirsty, plotCount, stageOf, weedCount } from '../../utils/gardenRules.mjs';
import { gardenOf, loadGarden, tendGarden } from '../../utils/planGarden.js';
import { planText } from '../../utils/planWording.js';
import { eventIsOver } from './gardenPreview.js';
import { canShare, keepGarden } from './keepsake.js';
import { WEED, decorPicture, loadGardenStyles, plantPicture, seedPicture } from './plants.js';

const LATELY = 6;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const turnsText = count => `${count} ${count === 1 ? 'turn' : 'turns'}`;
const DID = { plant: 'Planted. It will grow as people water it.', water: 'Watered.', feed: 'Fed. It grew twice as much.', weed: 'Pulled. The smallest plant has more room and grew.' };

function ago(at) {
    const minutes = Math.round((Date.now() - at) / 60000);
    return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} d ago`;
}

const LED = { tasks: ['task', 'tasks'], bonus: ['game won', 'games won'], plant: ['seed planted', 'seeds planted'], water: ['watering', 'waterings'], feed: ['feeding', 'feedings'], weed: ['weed pulled', 'weeds pulled'] };
/** "4 tasks, 6 waterings" */
const helpText = person => Object.entries(LED).filter(([key]) => person[key]).map(([key, [one, several]]) => `${person[key]} ${person[key] === 1 ? one : several}`).join(', ');

function lateText({ act, who = 'Someone', seed, count, turns = count, goal }) {
    const name = esc(who), plant = (SEEDS[seed] || 'plant').toLowerCase();
    return {
        task: `${who === 'Someone' ? (count > 1 ? `${count} finished tasks` : 'A finished task') : `${name} finished ${count > 1 ? `${count} tasks` : 'a task'}`}: +${turnsText(turns)}`,
        goal: `The group reached a goal: ${GOALS.find(each => each.id === goal)?.name.toLowerCase()}`, bonus: `${name} won a game bonus`,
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
        <div class="garden-body"><div class="garden-scene"><div class="garden-far"></div><div class="garden-plots" role="group" aria-label="Garden"></div><div class="garden-near"><div class="garden-weeds"></div><div class="garden-pond"></div></div><div class="garden-party" aria-hidden="true"></div></div>
        <div class="garden-side"><div class="garden-goal" role="status"></div><div class="garden-panel"></div><p class="garden-said" role="status"></p>
        <details class="garden-goals"><summary></summary><ul></ul></details>
        <details class="garden-thanks"><summary>Thank you</summary><ul></ul></details>
        <section class="garden-lately" aria-labelledby="garden-lately-title"><h3 id="garden-lately-title">Lately</h3><ul></ul></section><div class="garden-keep"></div></div></div>`;
    const [turnsPlace, plots, weeds, panel, said, lately] = ['.garden-turns', '.garden-plots', '.garden-weeds', '.garden-panel', '.garden-said', '.garden-lately'].map(each => dialog.querySelector(each));
    const [far, pond, party, reached, keep, goalsPlace, thanks] = ['.garden-far', '.garden-pond', '.garden-party', '.garden-goal', '.garden-keep', '.garden-goals', '.garden-thanks'].map(each => dialog.querySelector(each));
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

    /** What the group reached stands in the garden, and what is next is listed. */
    function drawGoals() {
        const { garden } = seen();
        const has = id => GOALS.some(goal => goal.decor === id && garden.goals[goal.id]);
        const standing = ['lights', 'bench', 'fountain'].filter(has).map(decorPicture).join('');
        if (far.picture !== standing) { far.innerHTML = standing; far.picture = standing; }
        pond.innerHTML = has('pond') ? decorPicture('pond') : '';
        const left = GOALS.filter(goal => !garden.goals[goal.id]);
        const next = [...left].sort((a, b) => garden.have[b.id] / b.need - garden.have[a.id] / a.need)[0];
        goalsPlace.querySelector('summary').innerHTML = `<b>Group goals</b> <span>${GOALS.length - left.length} of ${GOALS.length}${next ? ` · next: ${next.name.toLowerCase()}` : ''}</span>`;
        goalsPlace.querySelector('ul').innerHTML = GOALS.map(goal => {
            const done = garden.goals[goal.id];
            return `<li${done ? ' class="is-done"' : ''}><span class="garden-tick" aria-hidden="true">${done ? '✓' : ''}</span><span><strong>${goal.name}</strong><small>${goal.gives}${done ? '' : goal.need > 1 ? ` · ${garden.have[goal.id]} of ${goal.need}` : ''}</small></span>${done ? '<span class="visually-hidden">reached</span>' : ''}</li>`;
        }).join('');
        thanks.hidden = !garden.people.length;
        thanks.querySelector('ul').innerHTML = garden.people.map(person => `<li><strong>${person.name === 'A guest' ? 'Guests' : esc(person.name)}${person.me ? ' (you)' : ''}</strong> <span>${helpText(person)}</span></li>`).join('');
        const over = eventIsOver();
        keep.hidden = !garden.plants.length;
        if (!keep.hidden && keep.dataset.over !== String(over)) {
            keep.dataset.over = over;
            keep.classList.toggle('is-over', over);
            if (over) panel.before(keep); else lately.after(keep); // what matters most comes first
            keep.innerHTML = `${over ? '<h3>That was lovely</h3><p>The event is over, and this garden is yours to keep.</p>' : ''}<button type="button" data-do="keep">📷 ${canShare() ? 'Share' : 'Save'} a picture</button>`;
        }
    }

    /** Reached while the garden is open: said, with petals over the garden. */
    function celebrateGoals(ids) {
        const goals = GOALS.filter(goal => ids.includes(goal.id));
        reached.innerHTML = goals.map(goal => `<p><strong>🌷 ${goal.name}!</strong> ${goal.gives}.</p>`).join('');
        party.innerHTML = Array.from({ length: 26 }, (_, i) => `<i style="left:${(i * 37) % 100}%;background:${['#ff86ac', '#ffd75e', '#fff', '#a98af0', '#f0594a'][i % 5]};animation-delay:${(i * 0.13) % 1.6}s"></i>`).join('');
        clearTimeout(celebrateGoals.timer);
        celebrateGoals.timer = setTimeout(() => { party.replaceChildren(); reached.replaceChildren(); }, 7000);
    }

    function drawPanel() {
        const { garden, mayTend } = seen();
        const plant = typeof chosen === 'number' ? plantAt(chosen) : null;
        const limit = turnLimit(), usedUp = limit > 0 && garden.today.used >= limit;
        const off = busy || !garden.turns || !mayTend || usedUp ? ' disabled' : '';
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
            html = `<h3>Plant a seed</h3><p>Pick what grows here.</p><div class="garden-seeds">${Object.entries(SEEDS).map(([seed, name]) => {
                const goal = goalOfSeed(seed), locked = goal && !garden.goals[goal.id];
                return `<button type="button" data-act="plant" data-seed="${seed}"${locked ? ` disabled class="is-locked" title="Comes with a group goal: ${goal.name.toLowerCase()}" aria-label="${name}, comes with a group goal: ${goal.name.toLowerCase()}"` : off}>${seedPicture(seed)}<span>${locked ? '🔒 ' : ''}${name}</span></button>`;
            }).join('')}</div>`;
        }
        if (!mayTend) html += '<div class="garden-earn"><p>Sign in to use the group’s turns.</p><button type="button" data-do="sign-in">Sign in</button></div>';
        else if (usedUp) html += `<div class="garden-earn"><p>You’ve used your ${limit === 1 ? 'turn' : `${limit} turns`} for today. There’s more to do tomorrow.</p></div>`;
        else if (!garden.turns) html += `<div class="garden-earn"><p>${gamesOffered() ? `The pot is empty. Finish a task for ${TASK_TURNS} turns, or win a game bonus for one.` : `The pot is empty. Finish a task to add ${TASK_TURNS} turns.`}</p></div>`;
        else if (limit) html += `<p class="garden-note">${turnsText(limit - garden.today.used)} left for you today.</p>`;
        const wonAll = bonusLimit() > 0 && garden.today.won >= bonusLimit();
        if (gamesOffered()) html += `<button type="button" class="garden-play" data-do="play">${wonAll ? '🎲 Play for fun' : '🎁 Play for a game bonus'}</button>`;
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
        drawGoals();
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
        else if (button.dataset.do === 'keep') void keepPicture(button);
    });
    async function keepPicture(button) {
        button.disabled = true;
        said.textContent = '';
        try { said.textContent = { saved: 'The picture is saved.', shared: 'Shared.' }[await keepGarden(seen().garden)] || ''; } catch (error) {
            console.error('[Garden] No picture:', error);
            said.textContent = 'The picture couldn’t be made. Please try again.';
        }
        button.disabled = false;
    }

    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); }); // closes only this
    const onChange = ({ detail }) => { if (detail.planId === planId && !busy) draw(); };
    const onGoal = ({ detail }) => { if (detail.planId === planId) celebrateGoals(detail.goals); };
    window.addEventListener('plan-garden-changed', onChange);
    window.addEventListener('plan-garden-goal', onGoal);
    dialog.addEventListener('close', () => { window.removeEventListener('plan-garden-changed', onChange); window.removeEventListener('plan-garden-goal', onGoal); dialog.remove(); if (back?.isConnected) back.focus({ preventScroll: true }); }, { once: true });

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
    if (seen()) draw();
    await read();
}

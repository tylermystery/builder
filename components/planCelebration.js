// Something was finished: an animation that takes over the screen for a few seconds, how far along the
// plan is, and games to catch. The round button in the middle stops all of it; for a few seconds
// after that it can be brought back. What a plan shows is up to its host (utils/celebrationSettings.js).
import { getPlanCompletion } from './presentation/completionStatus.js';
import { TASK_TURNS } from '../utils/gardenRules.mjs';
import { celebrationEffect } from './celebrationEffects.js';
import { animationsEnabled, gamesOffered, gardenOn, gameSeconds, peopleCounted, progressEnabled } from '../utils/celebrationSettings.js';
import { state } from '../state.js';
import { loadPlanGames } from '../utils/planGames.js';
import { isPlanGuest } from '../utils/planAccess.js';
import { goingCount, rsvpsKnown } from '../utils/planRsvps.js';
import { GAME_NAMES, gameGlyph } from './gameGlyphs.js';

const TITLES = {
    'rsvp removed': 'RSVP removed', 'rsvp ticket': 'You’re going!', 'task moved': 'Task moved!', 'rsvp completed': 'RSVP recorded!', 'rsvp settled': 'RSVP is done!', 'task completed': 'Task complete!', 'task archived': 'Task archived!', 'chat resolved': 'Chat resolved!',
    'item done': 'Item done!', 'item archived': 'Item archived!', 'detail settled': 'Detail done!'
};
// A guest is told about the event and themselves, not how far along the plan is.
const GUEST_TITLES = { yes: 'You’re in!', maybe: 'Hope you can make it!', no: 'Thanks for letting them know' };
const CHEERS = {
    guest: ['🎉', '🥳', '🎈', '✨'],
    task: ['✅', '⭐', '💪', '🎉'], chat: ['💬', '✨', '🙌', '🎉'],
    item: ['🎟️', '🌟', '🎈', '🎉'], detail: ['📅', '✨', '🎯', '🎉'], archived: ['📦', '🗂️', '✨', '👋']
};
const FINALE = ['🏆', '🎆', '🥳', '🎉', '⭐'];
const COLORS = ['#ff5d8f', '#ffb703', '#22c55e', '#38bdf8', '#8b5cf6', '#f97316'];
const SHOWN_MS = 3000;
const FINALE_MS = 5500;
// The games to catch, and the side each is thrown from (0 left, 1 right).
const CATCHES = [{ kind: 'word', from: 0 }, { kind: 'number', from: 1 }, { kind: 'person', from: 0 }, { kind: 'brain', from: 1 }];
/** Anything that counts in the plan's status offers a game when it is finished. */
const GAME_AFTER = { task: ['completed', 'moved'], rsvp: ['completed', 'removed', 'settled', 'ticket'], chat: ['resolved'], item: ['done'], detail: ['settled'] };
const UNDO_MS = 8000;
const REGULAR = { delay: 500, gap: 250, flight: 700, shown: 4500, stillShown: 8000 };
const QUICK = { delay: 100, gap: 80, flight: 280, shown: 3200, stillShown: 5500 };
const RING = 2 * Math.PI * 52;

let layer = null;
let timers = [];
let particles = [];
let frame = 0;
let streak = 0;
let lastPercent = 0;
let latest = null; // what is being celebrated, to bring it back
let undo = null;

const pick = list => list[Math.floor(Math.random() * list.length)];
const between = (low, high) => low + Math.random() * (high - low);
const later = (fn, ms) => timers.push(setTimeout(fn, ms));

function build() {
    layer = document.createElement('div');
    layer.className = 'plan-celebration';
    layer.setAttribute('popover', 'manual'); // the top layer: above any open window
    layer.innerHTML = `
        <canvas aria-hidden="true"></canvas>
        <div class="plan-celebration-shield" aria-hidden="true"></div>
        <div class="plan-celebration-card" role="status">
            <div class="plan-celebration-ring" aria-hidden="true">
                <svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="52"/><circle class="is-done" cx="60" cy="60" r="52" stroke-dasharray="${RING}" stroke-dashoffset="${RING}"/></svg>
                <strong></strong>
            </div>
            <div class="plan-celebration-words">
                <strong class="plan-celebration-title"></strong>
                <span class="plan-celebration-name"></span>
                <span class="plan-celebration-counts"></span>
                <span class="plan-celebration-streak"></span>
                <span class="plan-celebration-hint" hidden></span>
                <button type="button" class="plan-celebration-garden" aria-label="Your task added ${TASK_TURNS} turns. Tend the garden" hidden>🌱 +${TASK_TURNS} garden turns</button>
            </div>
        </div>
        <button type="button" class="plan-celebration-stop" aria-label="Stop the celebration and games"><span aria-hidden="true">✕</span></button>`;
    keepToItself(layer.querySelector('.plan-celebration-shield'));
    const garden = layer.querySelector('.plan-celebration-garden');
    keepToItself(garden);
    garden.addEventListener('click', () => {
        finish();
        import('./garden/gardenPreview.js').then(({ openGarden }) => openGarden()).catch(error => console.warn('[Garden] Not opened:', error?.message));
    });
    const stop = layer.querySelector('.plan-celebration-stop');
    keepToItself(stop);
    stop.addEventListener('click', () => { finish(); offerUndo(); });
}

/** Work underneath keeps the keyboard, and does not take a press here for a click outside it. */
function keepToItself(element) {
    for (const type of ['pointerdown', 'mousedown', 'click']) element.addEventListener(type, event => event.stopPropagation());
    element.addEventListener('mousedown', event => event.preventDefault());
}

function dropUndo() {
    if (!undo) return;
    clearTimeout(undo.timer);
    undo.element.remove();
    undo = null;
}

/** Stopped by mistake? It can be started again for a few seconds. */
function offerUndo() {
    dropUndo();
    const what = latest;
    if (!what) return;
    const element = document.createElement('div');
    element.className = 'plan-celebration-undo';
    element.setAttribute('popover', 'manual');
    element.setAttribute('role', 'status');
    element.innerHTML = '<span>Celebration stopped</span><button type="button">↺ Resume</button>';
    keepToItself(element);
    element.querySelector('button').addEventListener('click', () => { dropUndo(); celebrate(what, { resumed: true }); });
    undo = { element, timer: setTimeout(dropUndo, UNDO_MS) };
    raise(element, true);
}

function throwCatches(still, cheers, timing) {
    // Beside the card and the stop button on a wide, low screen; otherwise above and below them.
    const low = innerHeight < 560;
    const x = low ? Math.min(0.11 * innerWidth + 10, 90) : innerWidth * 0.25;
    const card = layer.querySelector('.plan-celebration-card');
    const half = innerWidth < 700 || low ? 48 : 64; // of a button, with room to drift
    const above = card.hidden ? 48 : innerHeight / 2 - card.offsetTop;
    const y = low ? innerHeight / 4 : Math.min(innerHeight / 2 - half - 8, Math.max(innerHeight / 4, above + half + 10));
    const spots = [[x, innerHeight / 2 - y], [innerWidth - x, innerHeight / 2 - y], [x, innerHeight / 2 + y], [innerWidth - x, innerHeight / 2 + y]];
    CATCHES.forEach((game, i) => later(() => throwCatch(game, spots[i], still, cheers, timing), still ? 0 : timing.delay + i * timing.gap));
}

/** One piece of confetti: it flies out, opens into a button, drifts, then closes up and falls away. */
function throwCatch({ kind, from }, [x, y], still, cheers, timing) {
    const piece = document.createElement('div');
    piece.className = 'plan-celebration-catch';
    piece.style.left = `${x}px`;
    piece.style.top = `${y}px`;
    piece.innerHTML = `<button type="button" data-kind="${kind}" aria-label="${GAME_NAMES[kind]}">${gameGlyph(kind)}<i aria-hidden="true"></i></button>`;
    const button = piece.firstChild;
    keepToItself(button);
    button.addEventListener('click', () => {
        finish();
        import('./taskGame.js').then(({ openTaskGame }) => openTaskGame(kind))
            .catch(error => console.warn('[Task game] Not opened:', error?.message));
    });
    layer.append(piece);

    // Moved by script, not CSS, so moving to another window (raise) doesn't start it again.
    const middle = 'translate(-50%, -50%)';
    const flight = still ? 0 : timing.flight;
    const shown = still ? timing.stillShown : timing.shown;
    if (!still) {
        piece.animate([
            { transform: `translate(${(from ? innerWidth : 0) - x}px, ${innerHeight - y}px) ${middle} rotate(-600deg) scale(0.12)` },
            { transform: `${middle} rotate(0deg) scale(1)` }
        ], { duration: flight, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1.15)' });
        later(() => burst(x, y, 12, { speed: [2, 6], cheers }), flight);
        const drift = () => `translate(${between(-8, 8)}px, ${between(-8, 8)}px) rotate(${between(-5, 5)}deg)`;
        const drifting = button.animate([{ transform: 'none' }, { transform: drift() }, { transform: drift() }, { transform: drift() }, { transform: 'none' }], { duration: 5200, iterations: Infinity, easing: 'ease-in-out' });
        // It holds still under the pointer, but its time runs on.
        button.addEventListener('pointerenter', () => drifting.pause());
        button.addEventListener('pointerleave', () => drifting.play());
    }
    if (!layer.classList.contains('is-static')) button.querySelector('i').animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { delay: flight, duration: shown, fill: 'both' });
    later(() => {
        button.disabled = true;
        if (still) { piece.remove(); return; }
        burst(x, y, 10, { speed: [2, 6], cheers });
        piece.animate([
            { transform: `${middle} scale(1)`, opacity: 1 },
            { transform: `${middle} rotate(200deg) scale(0.12)`, opacity: 1, offset: 0.55 },
            { transform: `translateY(90px) ${middle} rotate(420deg) scale(0.1)`, opacity: 0 }
        ], { duration: 500, easing: 'ease-in', fill: 'forwards' }).finished.then(() => piece.remove(), () => {});
    }, flight + shown);
}

/** Put it above everything open. An open modal window makes the rest of the page unclickable, so
    while the game is offered it sits inside that window, and moves out if the window closes. */
function raise(element, clickable) {
    const modal = clickable ? [...document.querySelectorAll('dialog:modal')].pop() : null;
    const home = modal || document.body;
    if (element.showPopover && element.matches(':popover-open')) element.hidePopover(); // shown again: above a window opened since
    if (element.parentNode !== home) home.appendChild(element);
    element.showPopover?.();
    modal?.addEventListener('close', () => {
        if (element.parentNode !== modal) return;
        element.querySelector('.plan-celebration-card')?.classList.remove('is-in'); // it has made its entrance
        raise(element, clickable);
    }, { once: true });
}

function leaveIn(ms) {
    later(() => { layer?.classList.add('is-out'); layer?.querySelector('.plan-celebration-card').classList.add('is-out'); }, ms);
    later(finish, ms + 400);
}

function finish() {
    cancelAnimationFrame(frame);
    timers.forEach(clearTimeout);
    timers = [];
    frame = 0;
    particles = [];
    streak = 0;
    const gone = layer;
    layer = null;
    gone?.remove();
}

/** Throw confetti from a point; angle in degrees, 90 is straight up. */
function burst(x, y, count, { angle = 90, spread = 360, speed = [5, 11], cheers }) {
    for (let i = 0; i < count; i++) {
        const turn = (angle + between(-spread / 2, spread / 2)) * Math.PI / 180;
        const pace = between(...speed);
        particles.push({
            x, y, vx: Math.cos(turn) * pace, vy: -Math.sin(turn) * pace,
            emoji: i % 6 === 0 ? pick(cheers) : null, color: pick(COLORS), round: i % 3 === 0,
            size: between(6, 11), turn: between(0, 6), spin: between(-0.2, 0.2), wobble: between(0, 6), life: between(130, 200)
        });
    }
}

/** Confetti that drifts down from above the screen, so it passes over whatever is open. */
function rain(count, cheers) {
    const from = particles.length;
    for (let i = 0; i < count; i++) burst(between(0, innerWidth), between(-innerHeight * 0.35, -10), 1, { spread: 60, angle: 270, speed: [1, 4], cheers });
    particles.slice(from).forEach((p, i) => { if (i % 6) p.emoji = null; p.round = i % 3 === 0; });
}

/** For people who asked for less motion: confetti that is simply there, then fades with the card. */
function scatter(count, cheers) {
    burst(0, 0, count, { cheers });
    for (const p of particles) Object.assign(p, { x: between(0, innerWidth), y: between(0, innerHeight), life: Infinity });
    animate(true);
}

function animate(still = false, effect = null) {
    const canvas = layer.querySelector('canvas');
    const pen = canvas.getContext('2d');
    if (!pen) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = innerWidth * scale;
    canvas.height = innerHeight * scale;
    // Timed from the first frame drawn: on a busy phone that frame can be stamped earlier than
    // this moment, and going backwards would drop everything off the bottom of the screen.
    let before = null;
    let began = null;
    cancelAnimationFrame(frame);
    const draw = now => {
        const step = still || before === null ? 0 : Math.min(Math.max(now - before, 0) / 16.7, 3); // the same speed on every screen
        before = now;
        began ??= now;
        pen.setTransform(scale, 0, 0, scale, 0, 0);
        pen.clearRect(0, 0, innerWidth, innerHeight);
        effect?.(pen, innerWidth, innerHeight, (now - began) / 1000);
        particles = particles.filter(p => (p.life -= step) > 0 && p.y < innerHeight + 40);
        for (const p of particles) {
            p.vx *= 0.985 ** step;
            p.vy = p.vy * 0.985 ** step + 0.2 * step;
            p.x += (p.vx + Math.sin(p.wobble += 0.08 * step) * 0.6) * step;
            p.y += p.vy * step;
            p.turn += p.spin * step;
            pen.save();
            pen.globalAlpha = Math.min(1, p.life / 30);
            pen.translate(p.x, p.y);
            pen.rotate(p.turn);
            if (p.emoji) {
                pen.font = `${p.size * 2.6}px sans-serif`;
                pen.textAlign = 'center';
                pen.fillText(p.emoji, 0, 0);
            } else {
                pen.fillStyle = p.color;
                pen.scale(1, Math.cos(p.wobble * 1.7)); // tumbling paper
                if (p.round) { pen.beginPath(); pen.arc(0, 0, p.size / 2, 0, 7); pen.fill(); }
                else pen.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.66);
            }
            pen.restore();
        }
        if (!still) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
}

/** "12 going", for a guest who answered the open plan. */
function showGoing({ kind, answer, here }) {
    const going = kind === 'rsvp' && here ? goingCount() : null;
    layer.querySelector('.plan-celebration-ring').hidden = true;
    layer.querySelector('.plan-celebration-counts').textContent = !going ? '' : answer === 'yes' && going === 1 ? 'You’re the first one going!' : `${going} going`;
}
// The answer just given, or a ticket just bought, is counted a moment later.
if (typeof window !== 'undefined') window.addEventListener('plan-rsvps-known', () => { if (layer && latest && isPlanGuest()) showGoing(latest); });

function showProgress(completion, still) {
    const ring = layer.querySelector('.plan-celebration-ring');
    ring.hidden = !completion?.total;
    const counts = layer.querySelector('.plan-celebration-counts');
    counts.textContent = '';
    if (!completion?.total) return;
    const { done, total, percent } = completion;
    counts.textContent = `${done} completed · ${total - done} open`;
    const from = Math.min(lastPercent, percent);
    const number = ring.querySelector('strong');
    const circle = ring.querySelector('.is-done');
    const show = value => {
        number.textContent = `${Math.round(value)}%`;
        circle.style.strokeDashoffset = RING * (1 - value / 100);
    };
    lastPercent = percent;
    if (still) { show(percent); return; }
    const began = performance.now();
    const card = layer;
    const climb = now => {
        if (layer !== card || lastPercent !== percent) return;
        const part = Math.min(1, Math.max(0, (now - began) / 900));
        show(from + (percent - from) * (1 - (1 - part) ** 3));
        if (part < 1) requestAnimationFrame(climb);
    };
    climb(began);
}

/** RSVPs and games are read with the plan's own page. Anywhere else, read them now and correct the count when they are here. */
function readRest(show) {
    const card = layer;
    const correct = () => { if (card && layer === card) show(); };
    window.addEventListener('plan-games-changed', correct, { once: true });
    void loadPlanGames();
    if (rsvpsKnown()) return;
    window.addEventListener('plan-rsvps-known', correct, { once: true });
    import('./presentation/rsvpSection.js').then(({ renderRsvpSection }) => renderRsvpSection())
        .catch(error => console.warn('[Celebration] RSVPs not read:', error?.message));
}

const lengthText = seconds => (!seconds ? 'quick' : seconds < 60 ? `${seconds}-second` : `${seconds / 60}-minute`);

export function celebrate(what, { resumed = false } = {}) {
    const { kind, how, name = '', answer } = what;
    const guest = isPlanGuest();
    const quick = how === 'moved' || how === 'removed';
    const timing = quick ? QUICK : REGULAR;
    const motion = animationsEnabled();
    const progress = progressEnabled();
    const game = gamesOffered() && !!GAME_AFTER[kind]?.includes(how) && (kind !== 'rsvp' || peopleCounted());
    dropUndo();
    latest = what;
    if (!motion && !progress && !game) { finish(); return; }

    const completion = quick || guest ? null : getPlanCompletion().completion;
    const still = !motion || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const allDone = completion?.status === 'complete' && rsvpsKnown();
    if (!layer) { build(); lastPercent = 0; }
    timers.forEach(clearTimeout);
    timers = [];
    if (!resumed) streak++;

    const hint = layer.querySelector('.plan-celebration-hint');
    hint.hidden = !game;
    const garden = gardenOn() && /^rec/.test(state.session?.id || '');
    const earned = garden && progress && kind === 'task' && how === 'completed';
    hint.textContent = garden ? `🎁 Game bonus: catch a ${lengthText(gameSeconds())} game` : `Catch a ${lengthText(gameSeconds())} game!`;
    layer.querySelector('.plan-celebration-garden').hidden = !earned;
    layer.querySelectorAll('.plan-celebration-catch').forEach(piece => piece.remove()); // thrown again below
    // Something that takes over the screen has to be stoppable, even inside an open window.
    const inWay = game || earned || (motion && !still);
    raise(layer, inWay);
    layer.classList.toggle('is-covering', motion && !still);
    layer.querySelector('.plan-celebration-stop').hidden = !inWay;
    const card = layer.querySelector('.plan-celebration-card');
    card.hidden = !progress;
    layer.classList.toggle('is-static', !motion);
    card.classList.toggle('is-finale', allDone);
    card.classList.remove('is-in', 'is-out');
    void card.offsetWidth; // start its entrance again
    if (motion) card.classList.add('is-in');
    const title = (guest && kind === 'rsvp' && GUEST_TITLES[answer]) || TITLES[`${kind} ${how}`];
    layer.querySelector('.plan-celebration-title').textContent = allDone ? '🏆 Everything is done!' : title || 'Done!';
    layer.querySelector('.plan-celebration-name').textContent = name;
    layer.querySelector('.plan-celebration-streak').textContent = streak > 1 ? `🔥 ${streak} in a row` : '';
    if (guest) showGoing(what);
    else showProgress(completion, still);
    if (!quick && progress && !guest) readRest(() => showProgress(getPlanCompletion().completion, still));

    const cheers = allDone ? FINALE : CHEERS[how === 'archived' ? 'archived' : guest && answer && answer !== 'no' ? 'guest' : kind] || CHEERS.task;
    const count = quick ? 25 : innerWidth < 700 ? 45 : 85;
    const offered = still ? timing.stillShown : timing.delay + timing.gap * (CATCHES.length - 1) + timing.flight + timing.shown + 500;
    const lasts = Math.max(game || earned ? offered : 0, allDone ? FINALE_MS : quick ? 1800 : SHOWN_MS);
    if (!motion) {
        cancelAnimationFrame(frame);
        particles = [];
        layer.querySelector('canvas').width = 0;
    } else if (still) {
        particles = [];
        scatter(count, cheers);
    } else {
        const reach = Math.sqrt(innerHeight) * 0.78; // throws to above the middle of the screen, whatever its height
        const side = { spread: 45, speed: [reach * 0.6, reach], cheers };
        const effect = celebrationEffect((lasts + 400) / 1000, { finale: allDone, pace: quick ? 1.65 : 1 });
        if (!effect.confetti) particles = [];
        else if (particles.length < 500) {
            const shower = () => {
                burst(0, innerHeight, count, { ...side, angle: 68 });
                burst(innerWidth, innerHeight, count, { ...side, angle: 112 });
                rain(count, cheers);
            };
            shower();
            for (let at = 2400; at < lasts - 1500; at += 2400) later(shower, at);
        }
        if (allDone) {
            for (let i = 0; i < 7; i++) later(() => burst(between(0.12, 0.88) * innerWidth, between(0.12, 0.5) * innerHeight, count, { cheers }), 350 + i * 450);
        }
        animate(false, effect.draw);
    }
    layer.classList.remove('is-out');
    if (game) throwCatches(still, cheers, timing);
    leaveIn(lasts);
}

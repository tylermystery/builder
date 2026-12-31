// Celebration and catchable games sit above the current view without blocking it.
import { getPlanCompletion } from './presentation/completionStatus.js';
import { celebrationEffect } from './celebrationEffects.js';
import { animationsEnabled, gamesOffered, progressEnabled } from '../utils/taskGameChoice.js';

const TITLES = {
    'rsvp removed': 'RSVP removed', 'task moved': 'Task moved!', 'rsvp completed': 'RSVP recorded!', 'task completed': 'Task complete!', 'task archived': 'Task archived!', 'chat resolved': 'Chat resolved!',
    'item done': 'Item done!', 'item archived': 'Item archived!', 'detail settled': 'Detail settled!'
};
const CHEERS = {
    task: ['✅', '⭐', '💪', '🎉'], chat: ['💬', '✨', '🙌', '🎉'],
    item: ['🎟️', '🌟', '🎈', '🎉'], detail: ['📅', '✨', '🎯', '🎉'], archived: ['📦', '🗂️', '✨', '👋']
};
const FINALE = ['🏆', '🎆', '🥳', '🎉', '⭐'];
const COLORS = ['#ff5d8f', '#ffb703', '#22c55e', '#38bdf8', '#8b5cf6', '#f97316'];
const SHOWN_MS = 3000;
const FINALE_MS = 5500;
// The games to catch, and the corner each is thrown from (0 left, 1 right).
const CATCHES = [
    { kind: 'word', label: '🔤 Words', from: 0 },
    { kind: 'number', label: '🔢 Numbers', from: 1 },
    { kind: 'person', label: '🏃 In person', from: 0 },
    { kind: 'trivia', label: '❔ Trivia', from: 1 }
];
const REGULAR = { delay: 500, gap: 250, flight: 700, shown: 4500, stillShown: 8000 };
const QUICK = { delay: 100, gap: 80, flight: 280, shown: 3200, stillShown: 5500 };
const RING = 2 * Math.PI * 52;

let layer = null;
let timers = [];
let particles = [];
let frame = 0;
let streak = 0;
let lastPercent = 0;

const pick = list => list[Math.floor(Math.random() * list.length)];
const between = (low, high) => low + Math.random() * (high - low);
const later = (fn, ms) => timers.push(setTimeout(fn, ms));

function build() {
    layer = document.createElement('div');
    layer.className = 'plan-celebration';
    layer.setAttribute('popover', 'manual'); // the top layer: above any open window
    layer.innerHTML = `
        <canvas aria-hidden="true"></canvas>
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
                <span class="plan-celebration-hint" hidden>Catch a 1-minute game!</span>
            </div>
        </div>`;
}

function throwCatches(still, cheers, timing) {
    const card = layer.querySelector('.plan-celebration-card');
    const rowOffset = Math.min(innerHeight / 2 - 35, Math.max(innerHeight / 4, card.offsetHeight / 2 + 44));
    const spots = [
        [innerWidth * 0.25, innerHeight / 2 - rowOffset],
        [innerWidth * 0.75, innerHeight / 2 - rowOffset],
        [innerWidth * 0.25, innerHeight / 2 + rowOffset],
        [innerWidth * 0.75, innerHeight / 2 + rowOffset]
    ];
    CATCHES.forEach((game, i) => later(() => throwCatch(game, spots[i], still, cheers, timing), still ? 0 : timing.delay + i * timing.gap));
}

/** One piece of confetti: it flies out, opens into a button, drifts, then closes up and falls away. */
function throwCatch({ kind, label, from }, [x, y], still, cheers, timing) {
    const piece = document.createElement('div');
    piece.className = 'plan-celebration-catch';
    piece.style.left = `${x}px`;
    piece.style.top = `${y}px`;
    piece.innerHTML = `<button type="button" data-kind="${kind}">${label}<i aria-hidden="true"></i></button>`;
    const button = piece.firstChild;
    // Work underneath keeps the keyboard, and does not take this for a click outside it.
    for (const type of ['pointerdown', 'mousedown', 'click']) button.addEventListener(type, event => event.stopPropagation());
    button.addEventListener('mousedown', event => event.preventDefault());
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
function raise(clickable) {
    const modal = clickable ? [...document.querySelectorAll('dialog:modal')].pop() : null;
    const home = modal || document.body;
    if (layer.showPopover && layer.matches(':popover-open')) layer.hidePopover(); // shown again: above a window opened since
    if (layer.parentNode !== home) home.appendChild(layer);
    layer.showPopover?.();
    const shown = layer;
    modal?.addEventListener('close', () => {
        if (layer !== shown || shown.parentNode !== modal) return;
        shown.querySelector('.plan-celebration-card').classList.remove('is-in'); // it has made its entrance
        raise(clickable);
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

export function celebrate({ kind, how, name = '', pending = false }) {
    const quick = how === 'moved' || how === 'removed';
    const timing = quick ? QUICK : REGULAR;
    const motion = animationsEnabled();
    const progress = progressEnabled();
    const game = gamesOffered() && ((kind === 'task' && (how === 'completed' || how === 'moved'))
        || (kind === 'rsvp' && (how === 'completed' || how === 'removed')));
    if (!motion && !progress && !game) { finish(); return; }

    const completion = kind !== 'rsvp' && !quick ? getPlanCompletion().completion : null;
    const still = !motion || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const allDone = completion?.status === 'complete';
    if (!layer) { build(); lastPercent = 0; }
    timers.forEach(clearTimeout);
    timers = [];
    streak++;

    layer.querySelector('.plan-celebration-hint').hidden = !game;
    layer.querySelectorAll('.plan-celebration-catch').forEach(piece => piece.remove()); // thrown again below
    raise(game);
    const card = layer.querySelector('.plan-celebration-card');
    card.hidden = !progress;
    layer.classList.toggle('is-static', !motion);
    card.classList.toggle('is-finale', allDone);
    card.classList.remove('is-in', 'is-out');
    void card.offsetWidth; // start its entrance again
    if (motion) card.classList.add('is-in');
    const title = pending ? 'RSVP saved on this device' : TITLES[`${kind} ${how}`];
    layer.querySelector('.plan-celebration-title').textContent = allDone ? '🏆 Everything is done!' : title || 'Done!';
    layer.querySelector('.plan-celebration-name').textContent = name;
    layer.querySelector('.plan-celebration-streak').textContent = streak > 1 ? `🔥 ${streak} in a row` : '';
    showProgress(completion, still);

    const cheers = allDone ? FINALE : CHEERS[how === 'archived' ? 'archived' : kind] || CHEERS.task;
    const count = quick ? 25 : innerWidth < 700 ? 45 : 85;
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
        const effect = allDone ? null : celebrationEffect();
        if (effect) particles = [];
        else if (particles.length < 500) {
            burst(0, innerHeight, count, { ...side, angle: 68 });
            burst(innerWidth, innerHeight, count, { ...side, angle: 112 });
            rain(count, cheers);
        }
        if (allDone) {
            for (let i = 0; i < 7; i++) later(() => burst(between(0.12, 0.88) * innerWidth, between(0.12, 0.5) * innerHeight, count, { cheers }), 350 + i * 450);
        }
        animate(false, effect && ((pen, width, height, time) => effect(pen, width, height, time * (quick ? 1.65 : 1))));
    }
    layer.classList.remove('is-out');
    if (game) throwCatches(still, cheers, timing);
    const offered = still ? timing.stillShown : timing.delay + timing.gap * (CATCHES.length - 1) + timing.flight + timing.shown + 500;
    leaveIn(game ? offered : allDone ? FINALE_MS : quick ? 1800 : SHOWN_MS);
}

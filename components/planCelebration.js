// The celebration when a chat, task or item is finished: confetti across the screen, and how
// far along the plan is. It never takes clicks or focus, so work carries on underneath. After a
// completed task it also offers a quick game: that button is the one part that can be pressed.
import { getPlanCompletion } from './presentation/completionStatus.js';
import { gamesOffered } from '../utils/taskGameChoice.js';

const TITLES = {
    'task completed': 'Task complete!', 'task archived': 'Task archived!', 'chat resolved': 'Chat resolved!',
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
const GAME_MS = 6000; // time to notice the game and decide
const RING = 2 * Math.PI * 52;

let layer = null;
let timers = [];
let leaving = []; // the timers that take it away again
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
            </div>
            <button type="button" class="plan-celebration-play" hidden>🎲 Play a 1-minute game</button>
        </div>`;
    const play = layer.querySelector('.plan-celebration-play');
    // Work underneath keeps the keyboard, and does not take this for a click outside it.
    for (const type of ['pointerdown', 'mousedown', 'click']) play.addEventListener(type, event => event.stopPropagation());
    play.addEventListener('mousedown', event => event.preventDefault());
    play.addEventListener('click', () => {
        finish();
        import('./taskGame.js').then(({ openTaskGame }) => openTaskGame())
            .catch(error => console.warn('[Task game] Not opened:', error?.message));
    });
    for (const type of ['pointerenter', 'focus']) play.addEventListener(type, () => leaving.forEach(clearTimeout));
    for (const type of ['pointerleave', 'blur']) play.addEventListener(type, () => { if (layer) leaveIn(2000); });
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
    leaving.forEach(clearTimeout);
    leaving = [
        setTimeout(() => { layer?.classList.add('is-out'); layer?.querySelector('.plan-celebration-card').classList.add('is-out'); }, ms),
        setTimeout(finish, ms + 400)
    ];
}

function finish() {
    cancelAnimationFrame(frame);
    [...timers, ...leaving].forEach(clearTimeout);
    timers = [];
    leaving = [];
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

function animate(still = false) {
    const canvas = layer.querySelector('canvas');
    const pen = canvas.getContext('2d');
    if (!pen) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = innerWidth * scale;
    canvas.height = innerHeight * scale;
    // Timed from the first frame drawn: on a busy phone that frame can be stamped earlier than
    // this moment, and going backwards would drop everything off the bottom of the screen.
    let before = null;
    cancelAnimationFrame(frame);
    const draw = now => {
        const step = still || before === null ? 0 : Math.min(Math.max(now - before, 0) / 16.7, 3); // the same speed on every screen
        before = now;
        pen.setTransform(scale, 0, 0, scale, 0, 0);
        pen.clearRect(0, 0, innerWidth, innerHeight);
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

export function celebrate({ kind, how, name = '' }) {
    const { completion } = getPlanCompletion();
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const allDone = completion?.status === 'complete';
    if (!layer) { build(); lastPercent = 0; }
    timers.forEach(clearTimeout);
    timers = [];
    streak++;

    const game = kind === 'task' && how === 'completed' && gamesOffered();
    layer.querySelector('.plan-celebration-play').hidden = !game;
    raise(game);
    const card = layer.querySelector('.plan-celebration-card');
    card.classList.toggle('is-finale', allDone);
    card.classList.remove('is-in', 'is-out');
    void card.offsetWidth; // start its entrance again
    card.classList.add('is-in');
    layer.querySelector('.plan-celebration-title').textContent = allDone ? '🏆 Everything is done!' : TITLES[`${kind} ${how}`] || 'Done!';
    layer.querySelector('.plan-celebration-name').textContent = name;
    layer.querySelector('.plan-celebration-streak').textContent = streak > 1 ? `🔥 ${streak} in a row` : '';
    showProgress(completion, still);

    const cheers = allDone ? FINALE : CHEERS[how === 'archived' ? 'archived' : kind] || CHEERS.task;
    const count = innerWidth < 700 ? 45 : 85;
    if (still) {
        particles = [];
        scatter(count, cheers);
    } else {
        const reach = Math.sqrt(innerHeight) * 0.78; // throws to above the middle of the screen, whatever its height
        const side = { spread: 45, speed: [reach * 0.6, reach], cheers };
        if (particles.length < 500) {
            burst(0, innerHeight, count, { ...side, angle: 68 });
            burst(innerWidth, innerHeight, count, { ...side, angle: 112 });
            rain(count, cheers);
        }
        if (allDone) {
            for (let i = 0; i < 7; i++) later(() => burst(between(0.12, 0.88) * innerWidth, between(0.12, 0.5) * innerHeight, count, { cheers }), 350 + i * 450);
        }
        animate();
    }
    layer.classList.remove('is-out');
    leaveIn(game ? GAME_MS : allDone ? FINALE_MS : SHOWN_MS);
}

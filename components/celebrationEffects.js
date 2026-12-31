// Each sequence draws behind the same catch buttons and runs only with motion enabled.
//
// They take over the screen: every one is painted on a solid shape (`cover`) that opens from a
// quarter of the screen to about three quarters, and closes to a quarter again before it fades.
// Work underneath can't be seen or pressed there (the shield in planCelebration.js).
const TAU = Math.PI * 2;
const PALETTE = ['#ff719e', '#ffc750', '#60f2cd', '#8cafff', '#cc93ff'];
const points = count => Array.from({ length: count }, () => [Math.random(), Math.random(), Math.random()]);

function fireworks(p, w, h, time, seeds) {
    seeds.slice(0, 14).forEach(([x, y, tint], burst) => {
        const age = (time + 1.4 - burst * 0.24) % 3.4; // over and over, from the first moment
        if (age < 0 || age >= 1.6) return;
        p.strokeStyle = PALETTE[Math.floor(tint * PALETTE.length)];
        p.save();
        p.globalAlpha *= 1 - age / 1.6;
        p.beginPath();
        for (let ray = 0; ray < 28; ray++) {
            const angle = ray * TAU / 28;
            const reach = Math.max(w, h) * (0.1 + (ray % 4) * 0.028);
            const dx = Math.cos(angle) * reach;
            const dy = Math.sin(angle) * reach;
            const cx = w * (0.18 + x * 0.64);
            const cy = h * (0.22 + y * 0.42) + age ** 2 * 27;
            p.moveTo(cx + dx * Math.max(0, age - 0.15), cy + dy * Math.max(0, age - 0.15));
            p.lineTo(cx + dx * age, cy + dy * age);
        }
        p.lineWidth = 7;
        p.stroke();
        p.restore();
    });
}

function matrixBlocks(p, w, h, time, seeds) {
    for (const [x, y, pace] of seeds) {
        const size = Math.max(w, h) * (0.02 + pace * 0.035);
        const left = x * w;
        const top = ((y + time * (0.28 + pace * 0.45)) % 1) * h;
        p.fillStyle = '#125946';
        p.fillRect(left + 4, top + 4, size, size);
        p.fillStyle = pace > 0.75 ? '#c9ff9b' : '#40dba1';
        p.fillRect(left, top, size, size);
        p.fillStyle = '#06463d';
        p.font = `bold ${size * 0.55}px monospace`;
        p.fillText(pace > 0.5 ? '01' : '10', left + size * 0.15, top + size * 0.65);
    }
}

function wormhole(p, w, h, time) {
    p.translate(w / 2, h / 2);
    for (let ring = 0; ring < 24; ring++) {
        const depth = (ring / 24 + time * 0.55) % 1;
        const radius = 12 + depth ** 2 * Math.max(w, h) * 0.65;
        p.strokeStyle = PALETTE[ring % PALETTE.length];
        p.lineWidth = 4 + depth * 16;
        p.beginPath();
        p.ellipse(Math.sin(depth * 6 + time) * w * 0.12, 0, radius, radius * 0.68, depth + time * 0.4, 0, TAU);
        p.stroke();
    }
}

function kaleidoscope(p, w, h, time) {
    p.translate(w / 2, h / 2);
    p.rotate(time * 0.45);
    const reach = Math.max(w, h) * (0.5 + Math.sin(time * 2) * 0.06);
    for (let spoke = 0; spoke < 10; spoke++) {
        p.rotate(TAU / 10);
        for (let band = 1; band <= 4; band++) {
            p.strokeStyle = PALETTE[band];
            p.lineWidth = 9;
            const r = reach * band / 4;
            p.beginPath();
            p.moveTo(r * 0.45, 0);
            p.lineTo(r * 0.72, -r * 0.2);
            p.lineTo(r, 0);
            p.lineTo(r * 0.72, r * 0.2);
            p.closePath();
            p.stroke();
        }
    }
}

function lasers(p, w, h, time) {
    for (let beam = 0; beam < 12; beam++) {
        const left = beam < 6;
        const x = w * (0.5 + Math.sin(time * 1.8 + beam * 0.52) * 0.48);
        p.strokeStyle = PALETTE[beam % PALETTE.length];
        p.lineWidth = 10 + beam % 3 * 8;
        p.beginPath();
        p.moveTo(left ? 0 : w, h * (beam % 2 ? 0.95 : 0.05));
        p.lineTo(x, h * (beam % 2 ? 0 : 1));
        p.stroke();
    }
}

function smoke(p, w, h, time, seeds) {
    for (const [x, y, curl] of seeds.slice(0, 40)) {
        const radius = Math.max(w, h) * (0.08 + curl * 0.14);
        const cx = w * (0.17 + x * 0.66) + Math.sin(time * 2 + curl * TAU) * radius;
        const cy = h - ((h * y + time * (40 + curl * 60)) % (h * 1.1));
        const haze = p.createRadialGradient(cx, cy, 0, cx, cy, radius);
        haze.addColorStop(0, curl > 0.5 ? '#e58bffd0' : '#4fe3d0c8');
        haze.addColorStop(1, 'transparent');
        p.fillStyle = haze;
        p.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    }
}

function mandala(p, w, h, time) {
    const radius = Math.max(w, h) * 0.5;
    p.translate(w / 2, h / 2);
    p.rotate(time * 0.22);
    for (let ring = 1; ring <= 4; ring++) {
        const reach = radius * ring / 4 * (0.88 + 0.12 * Math.sin(time * 2 - ring * 0.65));
        const petals = ring * 6;
        p.strokeStyle = PALETTE[ring];
        p.lineWidth = 6;
        for (let petal = 0; petal < petals; petal++) {
            p.rotate(TAU / petals);
            p.beginPath();
            p.moveTo(reach * 0.38, 0);
            p.bezierCurveTo(reach * 0.65, -reach * 0.24, reach * 0.92, -reach * 0.16, reach, 0);
            p.bezierCurveTo(reach * 0.92, reach * 0.16, reach * 0.65, reach * 0.24, reach * 0.38, 0);
            p.stroke();
        }
        p.beginPath();
        p.arc(0, 0, reach, 0, TAU);
        p.stroke();
    }
}


/** Confetti and the finale: rays turning behind the paper. */
function sunburst(p, w, h, time) {
    p.translate(w / 2, h / 2);
    p.rotate(time * 0.25);
    const reach = Math.hypot(w, h);
    for (let ray = 0; ray < 20; ray++) {
        p.fillStyle = ['#7a2bd6', '#e0337a', '#f08a12', '#1398a8'][ray % 4];
        p.beginPath();
        p.moveTo(0, 0);
        p.arc(0, 0, reach, ray * TAU / 20, (ray + 1.02) * TAU / 20);
        p.closePath();
        p.fill();
    }
}

const effects = [
    { draw: sunburst, ground: '#7a2bd6', confetti: true },
    { draw: fireworks, ground: '#120a35' },
    { draw: matrixBlocks, ground: '#04231d', columns: true },
    { draw: wormhole, ground: '#160b3f' },
    { draw: kaleidoscope, ground: '#331050' },
    { draw: lasers, ground: '#0b0f2b' },
    { draw: smoke, ground: '#241346' },
    { draw: mandala, ground: '#0d2b4a' }
];
export const EFFECT_COUNT = effects.length;
let rotation = Math.floor(Math.random() * effects.length);

const LEAST = 0.26;
const MOST = 0.77;
const OPENING = 0.6;
const CLOSING = 0.8;
const FADE = 0.25;
const ease = part => part * part * (3 - 2 * part);
const within = value => Math.min(1, Math.max(0, value));

/** How much of the screen is covered, `seconds` into an animation of `length` seconds. */
export function coverage(seconds, length) {
    const open = ease(within(seconds / OPENING));
    const close = ease(within((length - FADE - seconds) / CLOSING));
    return LEAST + (MOST - LEAST) * Math.min(open, close);
}

/** The shape that covers `share` of the screen. */
function cover(p, w, h, time, share, columns) {
    p.beginPath();
    if (columns) {
        const count = 14;
        for (let i = 0; i < count; i++) {
            // Uneven, but as much over as under, so together they cover the share.
            const drop = share + Math.sin(i * 2.4 + time * 2) * Math.min(share, 1 - share) * 0.6;
            p.rect(i * w / count - 0.5, i % 2 ? h * (1 - drop) : 0, w / count + 1, h * drop);
        }
        return;
    }
    const size = Math.sqrt(share * 4 / Math.PI);
    for (let step = 0; step <= 90; step++) {
        const angle = step * TAU / 90;
        const reach = size * (1 + 0.035 * Math.sin(angle * 7 + time * 2.2));
        p.lineTo(w / 2 * (1 + Math.cos(angle) * reach), h / 2 * (1 + Math.sin(angle) * reach));
    }
    p.closePath();
}

/** The next one in turn (`finale`: the first), to last `length` seconds. */
export function celebrationEffect(length, { finale = false, pace = 1 } = {}) {
    const effect = effects[finale ? 0 : rotation];
    if (!finale) rotation = (rotation + 1) % effects.length;
    const seeds = points(65);
    const draw = (pen, width, height, seconds) => {
        const opacity = within((length - seconds) / FADE);
        if (!opacity) return;
        const time = seconds * pace;
        pen.save();
        pen.globalAlpha = opacity;
        cover(pen, width, height, time, coverage(seconds, length), effect.columns);
        pen.clip();
        pen.fillStyle = effect.ground;
        pen.fillRect(0, 0, width, height);
        effect.draw(pen, width, height, time, seeds);
        pen.restore();
    };
    return { draw, confetti: !!effect.confetti };
}

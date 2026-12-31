// Each sequence draws behind the same catch buttons and runs only with motion enabled.
const TAU = Math.PI * 2;
const PALETTE = ['#ff719e', '#ffc750', '#60f2cd', '#8cafff', '#cc93ff'];
const points = count => Array.from({ length: count }, () => [Math.random(), Math.random(), Math.random()]);

function fireworks(p, w, h, time, seeds) {
    seeds.slice(0, 7).forEach(([x, y, tint], burst) => {
        const age = time - burst * 0.24;
        if (age < 0 || age >= 1.6) return;
        p.strokeStyle = PALETTE[Math.floor(tint * PALETTE.length)];
        p.save();
        p.globalAlpha *= 1 - age / 1.6;
        p.beginPath();
        for (let ray = 0; ray < 28; ray++) {
            const angle = ray * TAU / 28;
            const reach = Math.min(w, h) * (0.09 + (ray % 4) * 0.024);
            const dx = Math.cos(angle) * reach;
            const dy = Math.sin(angle) * reach;
            const cx = w * (0.18 + x * 0.64);
            const cy = h * (0.22 + y * 0.42) + age ** 2 * 27;
            p.moveTo(cx + dx * Math.max(0, age - 0.15), cy + dy * Math.max(0, age - 0.15));
            p.lineTo(cx + dx * age, cy + dy * age);
        }
        p.lineWidth = 3;
        p.stroke();
        p.restore();
    });
}

function matrixBlocks(p, w, h, time, seeds) {
    for (const [x, y, pace] of seeds) {
        const size = 10 + pace * 18;
        const left = x * w;
        const top = ((y + time * (0.28 + pace * 0.45)) % 1) * h;
        p.fillStyle = '#125946';
        p.fillRect(left + 4, top + 4, size, size);
        p.fillStyle = pace > 0.75 ? '#c9ff9b' : '#40dba1';
        p.fillRect(left, top, size, size);
        p.fillStyle = '#06463d';
        p.font = 'bold 10px monospace';
        p.fillText(pace > 0.5 ? '01' : '10', left + 2, top + 10);
    }
}

function wormhole(p, w, h, time) {
    p.translate(w / 2, h / 2);
    for (let ring = 0; ring < 24; ring++) {
        const depth = (ring / 24 + time * 0.55) % 1;
        const radius = 12 + depth ** 2 * Math.max(w, h) * 0.65;
        p.strokeStyle = PALETTE[ring % PALETTE.length];
        p.lineWidth = 1 + depth * 3;
        p.beginPath();
        p.ellipse(Math.sin(depth * 6 + time) * w * 0.12, 0, radius, radius * 0.68, depth + time * 0.4, 0, TAU);
        p.stroke();
    }
}

function kaleidoscope(p, w, h, time) {
    p.translate(w / 2, h / 2);
    p.rotate(time * 0.45);
    const reach = Math.min(w, h) * (0.38 + Math.sin(time * 2) * 0.07);
    for (let spoke = 0; spoke < 10; spoke++) {
        p.rotate(TAU / 10);
        for (let band = 1; band <= 4; band++) {
            p.strokeStyle = PALETTE[band];
            p.lineWidth = 3;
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
        p.lineWidth = 2 + beam % 3;
        p.beginPath();
        p.moveTo(left ? 0 : w, h * 0.82);
        p.lineTo(x, h * 0.15);
        p.stroke();
    }
}

function smoke(p, w, h, time, seeds) {
    for (const [x, y, curl] of seeds.slice(0, 30)) {
        const radius = 25 + curl * 75;
        const cx = w * (0.17 + x * 0.66) + Math.sin(time * 2 + curl * TAU) * radius;
        const cy = h * (0.77 - y * 0.34) - time * (28 + curl * 38);
        const haze = p.createRadialGradient(cx, cy, 0, cx, cy, radius);
        haze.addColorStop(0, curl > 0.5 ? '#b997e479' : '#77d7c974');
        haze.addColorStop(1, 'transparent');
        p.fillStyle = haze;
        p.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    }
}

function mandala(p, w, h, time) {
    const radius = Math.min(w, h) * 0.39;
    p.translate(w / 2, h / 2);
    p.rotate(time * 0.22);
    for (let ring = 1; ring <= 4; ring++) {
        const reach = radius * ring / 4 * (0.88 + 0.12 * Math.sin(time * 2 - ring * 0.65));
        const petals = ring * 6;
        p.strokeStyle = PALETTE[ring];
        p.lineWidth = 2;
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

const effects = [null, fireworks, matrixBlocks, wormhole, kaleidoscope, lasers, smoke, mandala];
let rotation = Math.floor(Math.random() * effects.length);

export function celebrationEffect() {
    const draw = effects[rotation];
    rotation = (rotation + 1) % effects.length;
    if (!draw) return null;

    const seeds = points(65);
    return (pen, width, height, seconds) => {
        const opacity = Math.max(0, Math.min(1, seconds * 5, (3 - seconds) * 1.5));
        if (!opacity) return;
        pen.save();
        pen.globalAlpha = opacity * 0.75;
        draw(pen, width, height, seconds, seeds);
        pen.restore();
    };
}

// The background of an event's look, behind the opening and the closing band of its full-screen page
// (eventPage.js). It is the one its plan page has, drawn once, or swinging when its host chose that.
import { atmosphereLook, pageDim, pageTints } from '../utils/storeStyle.mjs';
import { TURN, crystalAt, decodeSway, swayAt, swayMiddle } from '../utils/backgroundSway.mjs';
import { createAtmosphereRenderer } from './effects/storeEffects.js';
import { fluidShaderSource } from './effects/fluid.js';
import { hashToUnit } from './planAtmosphere.js';

const AT = 0.3; // how far along it is drawn when it doesn't swing: fluid, in the palette's middle colours
const WIDEST = 1100; // the patterns are soft, so a large screen doesn't need every pixel
const FRAME_MS = 33;

/** `hosts` are the elements it goes behind. Returns { show(style, sway), stop() }; `show(null)` takes it away. */
export function eventBackdrop(hosts, planId) {
    const source = document.createElement('canvas');
    const gl = source.getContext('webgl', { antialias: false, powerPreference: 'low-power' });
    if (!gl) return { show() {}, stop() {} }; // the plain colour stays
    const renderer = createAtmosphereRenderer(gl, fluidShaderSource);
    const seed = hashToUnit(planId || 'event');
    const quiet = matchMedia('(prefers-reduced-motion: reduce)');
    const began = performance.now();
    const canvases = hosts.map(host => {
        const canvas = Object.assign(document.createElement('canvas'), { className: 'fv-pattern' });
        canvas.setAttribute('aria-hidden', 'true');
        host.prepend(canvas);
        return canvas;
    });
    const seen = new Set();
    let look = null, sway = null, queued = 0, last = 0;

    const draw = now => {
        queued = 0;
        if (!look) return;
        const swings = sway && !quiet.matches;
        if (swings && now - last < FRAME_MS) { queue(); return; }
        last = now;
        const at = !sway ? AT : swings ? swayAt(sway, (now - began) / 1000) : swayMiddle(sway);
        for (const canvas of seen) {
            const { clientWidth, clientHeight } = canvas;
            if (!clientWidth || !clientHeight) continue;
            const scale = Math.min(1, WIDEST / clientWidth);
            const width = Math.round(clientWidth * scale), height = Math.round(clientHeight * scale);
            if (source.width !== width || source.height !== height) { source.width = width; source.height = height; }
            if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
            gl.viewport(0, 0, width, height);
            const crystal = crystalAt(at);
            if (renderer.draw(width, height, 0, { progress: at, crystal, energy: 0, spin: at * TURN, seed, shimmer: 0, shimmerPhase: 0 }, look)) canvas.getContext('2d').drawImage(source, 0, 0);
        }
        if (swings && seen.size) queue();
    };
    const queue = () => { queued ||= requestAnimationFrame(draw); };
    const inView = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) seen[isIntersecting ? 'add' : 'delete'](target);
        queue();
    });
    const sized = new ResizeObserver(queue);
    for (const canvas of canvases) { inView.observe(canvas); sized.observe(canvas); }
    quiet.addEventListener('change', queue);

    return {
        show(style, swayCode) {
            look = style && atmosphereLook(style);
            sway = decodeSway(swayCode);
            for (const canvas of canvases) {
                canvas.hidden = !look;
                if (!look) continue;
                canvas.style.filter = `brightness(${pageDim(style)})`;
                canvas.classList.toggle('is-tint', pageTints(style));
            }
            queue();
        },
        stop() {
            look = null;
            cancelAnimationFrame(queued);
            inView.disconnect();
            sized.disconnect();
            quiet.removeEventListener('change', queue);
            canvases.forEach(canvas => canvas.remove());
            gl.getExtension('WEBGL_lose_context')?.loseContext(); // browsers allow only a few at once
        }
    };
}

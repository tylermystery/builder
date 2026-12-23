// Draws the plan atmosphere in the store's chosen effect and palette.
//
// The plan still decides everything that moves (components/planAtmosphere.js): progress
// travels around the palette, `spin` advances only when the plan changes, and `crystal`
// hardens the picture into facets. A store only chooses what is being moved.
//
// Every effect is two GLSL functions over the same coordinates:
//   field(p) — the fluid picture, as a 0..1 position in the palette;
//   facet(p) — the crystal it sets into: xy = centre of the facet p is in, z = distance
//              from the facet's edge (0 on the edge).
// Crystallizing slides each sample point toward its facet's centre, so the fluid hardens
// in place rather than cross-fading into a different picture.
import { Shader } from '../../utils/shader.js';

let look = { effect: 'classic', colors: null };
export const getAtmosphereLook = () => look;
export function setAtmosphereLook(next) { look = next || { effect: 'classic', colors: null }; }

const vsSource = `
    attribute vec4 a_position;
    void main() { gl_Position = a_position; }
`;

const PRELUDE = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
    uniform vec2 u_resolution;
    uniform float u_energy, u_progress, u_spin, u_crystal, u_seed, u_shimmer, u_shimmer_phase;
    uniform float u_rainbow;     // 1 = the original full-spectrum colours
    uniform vec3 u_colors[5];

    float hash(vec2 p) {
        vec3 q = fract(vec3(p.xyx) * 0.1031);
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
    }
    float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
                   mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
    }
    float fbm(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 4; i++) { v += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.3; a *= 0.5; }
        return v / 0.9375;
    }
    vec2 seedShift() { return vec2(u_seed * 37.0, u_seed * 61.0); }

    // Facet shapes.
    vec3 triangles(vec2 p, float scale) {
        vec2 q = p * scale;
        vec2 s = vec2(q.x - q.y * 0.57735, q.y * 1.1547);
        vec2 i = floor(s), f = fract(s);
        float upper = step(1.0, f.x + f.y);
        vec2 c = i + mix(vec2(1.0 / 3.0), vec2(2.0 / 3.0), upper);
        float edge = mix(min(min(f.x, f.y), 1.0 - f.x - f.y), min(min(1.0 - f.x, 1.0 - f.y), f.x + f.y - 1.0), upper);
        return vec3(vec2(c.x + c.y * 0.5, c.y * 0.866025) / scale, edge * 2.0);
    }
    vec3 hexagons(vec2 p, float scale) {
        vec2 q = p * scale, r = vec2(1.0, 1.7320508), h = r * 0.5;
        vec2 a = mod(q, r) - h, b = mod(q - h, r) - h;
        vec2 g = dot(a, a) < dot(b, b) ? a : b;
        vec2 d = abs(g);
        return vec3((q - g) / scale, (0.5 - max(d.x, dot(d, vec2(0.5, 0.866025)))) * 2.0);
    }
    vec3 shards(vec2 p, float scale) {
        vec2 q = p * scale, i = floor(q), c = vec2(0.0);
        float d1 = 9.0, d2 = 9.0;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            vec2 cell = i + vec2(float(x), float(y));
            vec2 at = cell + 0.15 + 0.7 * vec2(hash(cell + seedShift()), hash(cell + 41.7));
            float d = distance(q, at);
            if (d < d1) { d2 = d1; d1 = d; c = at; } else if (d < d2) d2 = d;
        }
        return vec3(c / scale, d2 - d1);
    }
`;

const EFFECT_SOURCE = {
    // The original vortex geometry, in a store's own colours (without the seam where the
    // angle wraps round).
    vortex: `
        const float TAU = 6.2831853;
        float field(vec2 p) {
            float r = length(p);
            float a = atan(p.y, p.x) + r * (0.8 + u_energy * 1.5) + u_spin * 0.35;
            float arms = 2.0 + floor(u_seed * 3.0);
            return noise(vec2(cos(a * arms), sin(a * arms)) * 1.7 + vec2(r * 1.6) + seedShift()) * 0.75
                 + noise(vec2(cos(a), sin(a)) * 2.6 - r + 9.0) * 0.35;
        }
        vec3 facet(vec2 p) {
            float n = 14.0 + floor(u_seed * 6.0), r = length(p) * 5.0;
            float ring = floor(r);
            float w = (atan(p.y, p.x) / TAU + 0.5) * n + 0.5 * mod(ring, 2.0);
            float a = ((floor(w) + 0.5 - 0.5 * mod(ring, 2.0)) / n - 0.5) * TAU;
            vec2 f = vec2(fract(w), fract(r));
            return vec3(vec2(cos(a), sin(a)) * (ring + 0.5) / 5.0, min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y)) * 2.0);
        }
        float light(vec2 p, float n) { return 1.0; }`,

    aurora: `
        float curtain(vec2 p) {
            float bend = (fbm(vec2(p.x * 1.3, p.y * 0.7) + seedShift()) - 0.5) * (0.9 + u_energy * 0.4);
            return p.x * 3.2 + bend * 2.2 + u_spin * 0.18;
        }
        float field(vec2 p) {
            return noise(vec2(curtain(p), p.y * 0.45 + u_seed * 19.0)) * 0.7 + (p.y + 0.5) * 0.35;
        }
        vec3 facet(vec2 p) {
            float x = p.x * 7.0 + p.y * 1.1, col = floor(x), tall = 1.3 + hash(vec2(col, 3.0)) * 1.4;
            float y = p.y * tall + hash(vec2(col, u_seed * 50.0)) + (fract(x) - 0.5) * 0.25, row = floor(y);
            float cy = (row + 0.5 - hash(vec2(col, u_seed * 50.0))) / tall;
            vec2 f = vec2(fract(x), fract(y));
            return vec3((col + 0.5 - cy * 1.1) / 7.0, cy, min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y) * 3.0) * 2.0);
        }
        float light(vec2 p, float n) {
            float ray = noise(vec2(curtain(p) * 3.5, u_seed * 7.0));
            return 0.78 + 0.5 * ray * smoothstep(-0.55, 0.35, p.y);
        }`,

    tide: `
        float swell(vec2 p) {
            float x = p.x * 3.4 + u_spin * 0.3 + u_seed * 20.0;
            return p.y * 1.9 + 0.16 * sin(x) + 0.08 * sin(x * 2.3 + p.y * 5.0) + (0.22 + u_energy * 0.15) * (fbm(p * 1.4 + seedShift()) - 0.5);
        }
        float field(vec2 p) { return swell(p) * 0.62 + 0.5; }
        vec3 facet(vec2 p) {
            vec2 q = vec2(p.x * 4.0 + p.y * 8.0, p.x * 4.0 - p.y * 8.0), i = floor(q) + 0.5, f = fract(q);
            return vec3((i.x + i.y) / 8.0, (i.x - i.y) / 16.0, min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y)) * 2.0);
        }
        float light(vec2 p, float n) {
            float crest = fract(swell(p) * 3.5);
            return 0.9 + 0.22 * smoothstep(0.0, 0.85, crest) * (1.0 - smoothstep(0.85, 1.0, crest));
        }`,

    silk: `
        float field(vec2 p) {
            vec2 q = p * 0.95 + seedShift();
            vec2 w = vec2(fbm(q + u_spin * 0.06), fbm(q + vec2(5.2, 1.3)));
            return fbm(q + w * (1.7 + u_energy * 0.6)) * 1.5 - 0.25;
        }
        vec3 facet(vec2 p) { return shards(p, 5.0 + floor(u_seed * 3.0)); }
        float light(vec2 p, float n) { return 0.82 + 0.32 * (0.5 + 0.5 * sin(n * 30.0)); }`,

    lanterns: `
        float lamps(vec2 p) {
            float sum = 0.0;
            for (int layer = 0; layer < 2; layer++) {
                float s = layer == 0 ? 2.6 : 5.0;
                vec2 q = p * s + seedShift() + vec2(u_spin * 0.08, u_spin * 0.12) * (1.0 + float(layer));
                vec2 i = floor(q), f = fract(q);
                for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
                    vec2 o = vec2(float(x), float(y)), id = i + o;
                    float h = hash(id), size = 0.22 + 0.3 * hash(id + 9.1);
                    float d = length(o + vec2(h, hash(id + 4.4)) - f);
                    sum += step(0.45, h) * (1.0 - smoothstep(size * 0.55, size, d)) * (0.35 + 0.65 * h) * (layer == 0 ? 1.0 : 0.55);
                }
            }
            return min(sum, 1.4);
        }
        float field(vec2 p) { return fbm(p * 1.1 + seedShift()) * 0.7 + lamps(p) * 0.3; }
        vec3 facet(vec2 p) { return hexagons(p, 7.0 + floor(u_seed * 3.0)); }
        float light(vec2 p, float n) { return 0.72 + 0.62 * lamps(p); }`,

    contours: `
        float height(vec2 p) { return fbm(p * 1.7 + seedShift() + vec2(u_spin * 0.07, 0.0)) * 1.3 - 0.15; }
        float field(vec2 p) {
            float h = height(p) * 9.0;
            return mix(floor(h) / 9.0, h / 9.0, 0.35);
        }
        vec3 facet(vec2 p) { return triangles(p, 6.0 + floor(u_seed * 3.0)); }
        float light(vec2 p, float n) {
            float h = height(p) * 9.0, line = min(fract(h), 1.0 - fract(h));
            return 1.0 + 0.3 * (1.0 - smoothstep(0.0, 0.09, line)) * (1.0 - u_crystal);
        }`,

    glow: `
        float field(vec2 p) {
            float n = 0.0;
            for (int i = 0; i < 4; i++) {
                float k = float(i);
                vec2 at = vec2(hash(vec2(k, u_seed * 91.0)) * 1.8 - 0.9, hash(vec2(k + 7.0, u_seed * 53.0)) - 0.5);
                at += 0.12 * vec2(sin(u_spin * 0.3 + k * 2.0), cos(u_spin * 0.3 + k));
                n += exp(-dot(p - at, p - at) * 1.7) * (k < 2.0 ? 0.6 : -0.5);
            }
            return n * 0.55 + (p.x * 0.5 + p.y) * 0.3 + u_energy * 0.04;
        }
        vec3 facet(vec2 p) { return triangles(p, 3.6 + floor(u_seed * 3.0)); }
        float light(vec2 p, float n) { return 1.0; }`,
};

const MAIN = `
    vec3 colourAt(float t) {
        if (u_rainbow > 0.5) return pow(0.5 + 0.5 * sin(t * 6.2831853 + vec3(0.0, 2.0943951, 4.1887902)), vec3(1.05)) * 0.92 + 0.06;
        float x = fract(t) * 5.0;
        vec3 c = vec3(0.0);
        for (int i = 0; i < 5; i++) {
            float d = abs(x - float(i));
            d = min(d, 5.0 - d);
            c += u_colors[i] * smoothstep(0.0, 1.0, 1.0 - min(d, 1.0));
        }
        return c;
    }

    void main() {
        vec2 p = (gl_FragCoord.xy - 0.5 * u_resolution) / u_resolution.y;
        vec3 f = facet(p);
        float key = smoothstep(0.15, 0.85, noise(f.xy * 97.0 + 11.0)); // smooth, so rounding cannot split a facet
        vec2 at = mix(p, f.xy, u_crystal);

        float n = field(at);
        // Progress travels about twice round the palette over a whole plan, as the original does.
        float t = n * mix(0.62, 0.8, u_crystal) + u_progress * 2.2 + u_seed + (key - 0.5) * 0.1 * u_crystal;
        vec3 colour = colourAt(t) * light(at, n);

        // Cut faces catch different amounts of light and show their edges.
        float edge = 1.0 - smoothstep(0.0, 0.09, f.z);
        colour *= 1.0 + u_crystal * (key - 0.5) * 0.3;
        colour += u_crystal * edge * 0.09;

        float r = length(p);
        colour *= 1.0 - r * mix(0.18, 0.36, u_crystal);

        // The same travelling glint as the original: each facet lights as the sweep reaches it.
        float phase = fract(u_shimmer_phase);
        float spark = pow(1.0 - smoothstep(0.0, 0.16, abs(fract(key - phase + 0.5) - 0.5)), 3.0);
        float sheen = pow(max(0.0, sin((p.x + p.y) * 2.0 - phase * 6.2831853)), 8.0);
        colour += u_shimmer * (spark * 0.75 + sheen * 0.25) * (1.0 - 0.4 * min(r, 1.0)) * 0.26;

        // Sub-step grain, so wide soft gradients do not band.
        colour += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
        gl_FragColor = vec4(colour, 1.0);
    }
`;

const shaderKey = ({ effect, colors }) => (effect === 'classic' ? (colors ? 'vortex' : 'classic') : effect);
export const EFFECT_SHADERS = Object.fromEntries(Object.entries(EFFECT_SOURCE).map(([id, source]) => [id, PRELUDE + source + MAIN]));

/**
 * A renderer for one WebGL context. Shaders compile the first time a look needs them. If a
 * device cannot compile one, the original background is drawn instead.
 * @param {{vsSource: string, fsSource: string}} original - the original background's source
 */
export function createAtmosphereRenderer(gl, original) {
    const shaders = new Map();
    const shaderFor = key => {
        if (!shaders.has(key)) {
            let shader = null;
            try {
                shader = key === 'classic' ? new Shader(gl, original.vsSource, original.fsSource) : new Shader(gl, vsSource, EFFECT_SHADERS[key]);
            } catch (error) {
                console.warn('[Background] Could not prepare effect', key, error);
            }
            shaders.set(key, shader?.program ? shader : null);
        }
        return shaders.get(key);
    };
    return {
        draw(width, height, time, frame, chosen = look) {
            const shader = shaderFor(shaderKey(chosen)) || shaderFor('classic');
            if (!shader) return false;
            shader.use();
            const set = (name, value) => gl.uniform1f(shader.getUniformLocation(name), value || 0);
            gl.uniform2f(shader.getUniformLocation('u_resolution'), width, height);
            set('u_time', time);
            set('u_energy', frame.energy);
            set('u_progress', frame.progress);
            set('u_spin', frame.spin);
            set('u_crystal', frame.crystal);
            set('u_seed', frame.seed);
            set('u_shimmer', frame.shimmer);
            set('u_shimmer_phase', frame.shimmerPhase);
            set('u_rainbow', chosen.colors ? 0 : 1);
            if (chosen.colors) gl.uniform3fv(shader.getUniformLocation('u_colors[0]'), chosen.colors);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
            return true;
        },
    };
}

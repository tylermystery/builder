// How an event's background moves for its guests: gently back and forth between two points of
// "plan just started" (0) to "plan complete" (100), as a pendulum swings. Saved with the event's
// guest settings as one code, "20-80", so two people saving at once can't mix up its ends.
export const SWAY_SECONDS = 12; // there and back
export const SWAY_GAP = 10; // closer together than this and nothing would seem to move
export const SWAY_START = { min: 20, max: 80 };

/** { min, max } from a saved code, or null when it isn't one. */
export function decodeSway(code) {
    const [, min, max] = (typeof code === 'string' && /^(\d{1,3})-(\d{1,3})$/.exec(code)) || [];
    return min !== undefined && max <= 100 && max - min >= SWAY_GAP ? { min: Number(min), max: Number(max) } : null;
}
export const encodeSway = sway => (sway ? `${sway.min}-${sway.max}` : '');

/**
 * Where it is (0..1) after so many seconds: fastest halfway, slowing to a stop at each end.
 * It starts halfway, so it is seen to move from the first moment.
 */
export function swayAt({ min, max }, seconds) {
    return (min + (max - min) * (1 + Math.sin((2 * Math.PI * seconds) / SWAY_SECONDS)) / 2) / 100;
}
/** Where it rests for someone who asked for less motion. */
export const swayMiddle = ({ min, max }) => (min + max) / 200;

/** How crystallized the background looks at a point: crystals form over the last stretch, as on a paid, finished plan. */
export const crystalAt = at => Math.max(0, (at - 0.45) / 0.55);
/** How far its pattern has turned by then. */
export const TURN = 6;

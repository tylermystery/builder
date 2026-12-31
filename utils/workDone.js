// Something on the open plan was just finished by the person using this device.
// The celebration is only downloaded the first time it is needed.
import './taskGameChoice.js'; // the on/off controls for the game it offers

/** @param {{ kind: 'task'|'rsvp'|'chat'|'item'|'detail', how: 'completed'|'moved'|'removed'|'resolved'|'archived'|'done'|'settled', name?: string, pending?: boolean }} what */
export function workDone(what) {
    if (typeof document === 'undefined') return;
    import('../components/planCelebration.js').then(({ celebrate }) => celebrate(what))
        .catch(error => console.warn('[Celebration] Not shown:', error?.message));
}

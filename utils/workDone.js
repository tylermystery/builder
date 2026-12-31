// Something on the open plan was just finished by the person using this device.
// The celebration is only downloaded the first time it is needed.
import './celebrationSettings.js'; // the controls for it

/** @param {{ kind: 'task'|'rsvp'|'chat'|'item'|'detail', how: 'completed'|'moved'|'removed'|'resolved'|'archived'|'done'|'settled'|'ticket', name?: string, answer?: 'yes'|'maybe'|'no', here?: boolean }} what
    For an RSVP: what they answered, and whether it was to the open plan itself. */
export function workDone(what) {
    if (typeof document === 'undefined') return;
    import('../components/planCelebration.js').then(({ celebrate }) => celebrate(what))
        .catch(error => console.warn('[Celebration] Not shown:', error?.message));
}

// Answers given before signing in. They wait on this device (getTempRsvps in utils.js) and are sent once
// the person is signed in. One that doesn't get through stays and is tried again, so it is never lost.
import * as api from '../api.js';
import { state } from '../state.js';
import { getTempRsvps, setTempRsvps } from '../utils.js';
import { showToast } from '../ui.js';
import { workDone } from './workDone.js';

const MOST_TRIES = 10; // an event that is gone can't be answered

let running = null;

async function sendOne(key, { rsvpType = 'yes', quantity = 1, planId = null }, userId) {
    if (key.startsWith('plan:')) { // an RSVP to a plan (see rsvpSection.js)
        await api.answerPlanRsvp(rsvpType, quantity, key.slice(5));
        return;
    }
    if (!await api.updateRsvpForEvent(key, userId, rsvpType, planId)) throw new Error('The RSVP could not be saved.');
    try { await api.saveEventRsvpQuantity(key, rsvpType, quantity); } catch { /* party size is best-effort */ }
}

async function sendAll() {
    const { user } = state.session;
    const result = { sent: [], waiting: 0 };
    if (!user?.isAuthenticated) return result;
    // One that didn't get through belongs to whoever was signed in then.
    const answers = Object.entries(getTempRsvps()).filter(([, answer]) => answer && (!answer.userId || answer.userId === user.id));
    await Promise.all(answers.map(async ([key, answer]) => {
        let keep = null;
        try {
            await sendOne(key, answer, user.id);
            result.sent.push({ ...answer, here: key === `plan:${state.session.id}` || (!!answer.planId && answer.planId === state.session.id) });
        } catch (error) {
            console.warn('[RSVP] Not sent yet:', error?.message);
            const refused = error?.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status);
            const tries = (answer.tries || 0) + 1;
            if (refused || tries >= MOST_TRIES) showToast(`Your RSVP wasn’t sent. ${error.message}`, 6000, 'error');
            else { keep = { ...answer, userId: user.id, tries }; result.waiting++; }
        }
        const now = getTempRsvps();
        if (now[key] && JSON.stringify(now[key]) !== JSON.stringify(answer)) return; // changed meanwhile
        if (keep && !now[key]) return; // signed out meanwhile
        if (keep) now[key] = keep; else delete now[key];
        setTempRsvps(now);
    }));
    if (result.waiting) showToast('Your RSVP hasn’t been sent yet. We’ll keep trying.', 5000, 'info');
    return result;
}

/** Send what is waiting. Resolves to { sent, waiting }. */
export const sendPendingRsvps = () => (running ||= sendAll().finally(() => { running = null; }));

/** The moment it really counts: celebrate it, if they answered on this device rather than at a checkout. */
export function celebrateSent({ sent }) {
    const answer = sent.find(({ celebrate }) => celebrate);
    if (answer) workDone({ kind: 'rsvp', how: 'completed', name: answer.name || '', answer: answer.rsvpType, here: answer.here });
}

/** Try again, now that something changed. */
export const retryPendingRsvps = () => {
    if (!state.session.user?.isAuthenticated || !Object.keys(getTempRsvps()).length || running) return Promise.resolve();
    return sendPendingRsvps().then(result => {
        celebrateSent(result);
        window.dispatchEvent(new CustomEvent('pending-rsvps-changed'));
    });
};

if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('online', retryPendingRsvps);
    document.addEventListener('sessionReady', retryPendingRsvps);
}

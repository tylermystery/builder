// A guest who came from their email doesn't sign in to answer: the link in it is signed for the address it was
// sent to (netlify/functions/utils/rsvp-links.mjs), and is kept on this device. Pressing Yes in the email
// opens the event with that answer, which is sent once the page is there.
const STORED = 'rsvpLinks'; // { planId: link }
const MOST = 20;

const read = () => { try { return JSON.parse(localStorage.getItem(STORED)) || {}; } catch { return {}; } };
export const rsvpLinkFor = planId => (planId && read()[planId]) || null;

let tapped = null; // { planId, answer?, reminders? }: what the email asked for, once

/** Keep the link of the address just opened, and take it out of the address bar, which people share. Returns whether there was one. */
function keepRsvpLink() {
    const url = new URL(window.location.href);
    const [link, planId, answer] = ['rsvp_link', 'session', 'rsvp'].map(key => url.searchParams.get(key));
    if (!link || !planId) return false;
    const { [planId]: _, ...others } = read();
    try { localStorage.setItem(STORED, JSON.stringify(Object.fromEntries([...Object.entries(others).slice(1 - MOST), [planId, link]]))); } catch { /* it still answers now */ }
    tapped = { planId, link, answer: ['yes', 'maybe', 'no'].includes(answer) ? answer : null, stop: url.searchParams.get('reminders') === 'off' };
    ['rsvp_link', 'rsvp', 'reminders'].forEach(key => url.searchParams.delete(key));
    window.history.replaceState(window.history.state, '', url);
    return true;
}

/** Whether this page was opened from such an email. Read at once, before anything draws the event. */
export const cameFromEmail = typeof window !== 'undefined' && !!window.location?.href && keepRsvpLink();

/** What was pressed in the email, the first time it is asked for on that plan. */
export function takeTapped(planId) {
    if (tapped?.planId !== planId || !(tapped.answer || tapped.stop)) return null;
    const taken = tapped;
    tapped = null;
    return taken;
}

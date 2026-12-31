// The open plan's RSVPs as pieces of the plan, one for each person: whoever answered, and everyone
// invited who hasn't yet. components/presentation/rsvpSection.js reads the answers and notes them here.
import { state } from '../state.js';
import { peopleCounted } from './celebrationSettings.js';
import { isPlanGuest } from './planAccess.js';
import { getPlanInviteRoster } from './planInviteRoster.js';
import { planRsvpTasks } from './planCompletion.js';

let known = null; // { planId, open, going, answers: [{ userId, name, response, partySize, email? }] }; `email` for a ticket bought or an answer given without an account

/** `going` is how many people are, also for someone who isn't told who. */
export function noteRsvps(planId, open, answers = [], going = 0) {
    known = { planId, open, answers, going };
    window.dispatchEvent(new CustomEvent('plan-rsvps-known'));
}
/** Read them again the next time they are needed. */
export const forgetRsvps = () => { known = null; };
/** How many people are going to the open plan, or null while that isn't known. */
export const goingCount = () => (known?.open && known.planId === state.session?.id ? known.going : null);
/** Whether guests can answer the open plan, or null while that isn't known. */
export const rsvpsOpen = () => (known && known.planId === state.session?.id ? !!known.open : null);
/** Whether the plan's status can be complete: it has its RSVPs, or they don't count. */
export const rsvpsKnown = () => !peopleCounted() || !state.session?.id || known?.planId === state.session.id;

/**
 * Everyone whose RSVP counts. Whoever made the plan did the inviting, so theirs counts only once
 * they answer. A guest's plan status has only their own. Nobody's does when the host turned that off.
 */
function people({ counted = true } = {}) {
    const session = state.session;
    if ((counted && !peopleCounted()) || !known?.open || known.planId !== session.id) return [];
    if (isPlanGuest()) {
        if (!session.user?.isAuthenticated) return [];
        const mine = known.answers.find(answer => answer.userId === session.user.id);
        return [{ id: session.user.id, name: session.user.name, response: mine?.response || null }];
    }
    const everyone = new Map(known.answers.map(({ userId, name, response, partySize }) => [userId, { id: userId, name: name || 'Guest', response, partySize }]));
    const creator = session.planActivity?.createdBy || session.loadedCollaborators?.[0] || null;
    const add = (id, name) => { if (!everyone.has(id) && id !== creator) everyone.set(id, { id, name: name || 'Guest', response: null }); };
    for (const [id, name] of session.userProfiles || []) if (String(id).startsWith('rec')) add(id, name);
    // A ticket bought with the address someone was invited at is theirs, and so is an answer from that email.
    const buyers = new Map(known.answers.filter(({ email }) => email).map(answer => [answer.email.toLowerCase(), answer]));
    const claim = (invitee, id) => {
        const bought = buyers.get(String(invitee.email || '').toLowerCase());
        if (!bought || bought.userId === id || !everyone.has(bought.userId)) return;
        everyone.delete(bought.userId);
        const person = everyone.get(id);
        if (bought.response !== 'yes') { person.response ||= bought.response; person.partySize ||= bought.partySize; }
        else if (person.response !== 'no') Object.assign(person, { response: 'yes', partySize: Math.max(bought.partySize || 1, person.response === 'yes' ? person.partySize || 1 : 1) });
    };
    for (const invitee of getPlanInviteRoster()) {
        if (invitee.status !== 'joined' || !invitee.userId) { add(`invite-${invitee.id}`, invitee.email); claim(invitee, `invite-${invitee.id}`); continue; }
        add(invitee.userId, invitee.name);
        const person = everyone.get(invitee.userId);
        if (!person) continue;
        person.inviteId = `invite-${invitee.id}`; // what was chosen before they joined still holds
        claim(invitee, invitee.userId);
    }
    return [...everyone.values()];
}

/** Everyone and what they said, also when RSVPs aren't counted in the plan's status. */
export const getPlanAnswers = () => people({ counted: false });
export const getPlanRsvpTasks = () => planRsvpTasks(people(), isPlanGuest() ? {} : state.eventDetails.combined.get('_taskStatuses') || {});

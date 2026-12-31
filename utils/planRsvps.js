// The open plan's RSVPs as pieces of the plan, one for each person: whoever answered, and everyone
// invited who hasn't yet. components/presentation/rsvpSection.js reads the answers and notes them here.
import { state } from '../state.js';
import { peopleCounted } from './celebrationSettings.js';
import { isPlanGuest } from './planAccess.js';
import { getPlanInviteRoster } from './planInviteRoster.js';
import { planRsvpTasks } from './planCompletion.js';

let known = null; // { planId, open, answers: [{ userId, name, response, partySize }] }

export function noteRsvps(planId, open, answers = []) {
    known = { planId, open, answers };
    window.dispatchEvent(new CustomEvent('plan-rsvps-known'));
}
/** Read them again the next time they are needed. */
export const forgetRsvps = () => { known = null; };
/** Whether the plan's status can be complete: it has its RSVPs, or they don't count. */
export const rsvpsKnown = () => !peopleCounted() || !state.session?.id || known?.planId === state.session.id;

/**
 * Everyone whose RSVP counts. Whoever made the plan did the inviting, so theirs counts only once
 * they answer. A guest's plan status has only their own. Nobody's does when the host turned that off.
 */
function people() {
    const session = state.session;
    if (!peopleCounted() || !known?.open || known.planId !== session.id) return [];
    if (isPlanGuest()) {
        if (!session.user?.isAuthenticated) return [];
        const mine = known.answers.find(answer => answer.userId === session.user.id);
        return [{ id: session.user.id, name: session.user.name, response: mine?.response || null }];
    }
    const everyone = new Map(known.answers.map(({ userId, name, response, partySize }) => [userId, { id: userId, name: name || 'Guest', response, partySize }]));
    const creator = session.planActivity?.createdBy || session.loadedCollaborators?.[0] || null;
    const add = (id, name) => { if (!everyone.has(id) && id !== creator) everyone.set(id, { id, name: name || 'Guest', response: null }); };
    for (const [id, name] of session.userProfiles || []) if (String(id).startsWith('rec')) add(id, name);
    for (const invitee of getPlanInviteRoster()) {
        if (invitee.status !== 'joined' || !invitee.userId) { add(`invite-${invitee.id}`, invitee.email); continue; }
        add(invitee.userId, invitee.name);
        const person = everyone.get(invitee.userId);
        if (person) person.inviteId = `invite-${invitee.id}`; // what was chosen before they joined still holds
    }
    return [...everyone.values()];
}

export const getPlanRsvpTasks = () => planRsvpTasks(people(), isPlanGuest() ? {} : state.eventDetails.combined.get('_taskStatuses') || {});

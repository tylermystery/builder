// Everyone on the plan in one list, for its hosts: who they are, whether they joined, and what they answered.
// On phones it starts folded into one line ("2 going · 1 maybe · 2 waiting"). Guests have their own, simpler
// view (collaborators.js and rsvpSection.js draw it).
import { state } from '../../state.js';
import { cannotEditPlan, isPlanGuest } from '../../utils/planAccess.js';
import { getPlanAnswers, getPlanRsvpTasks, rsvpsOpen } from '../../utils/planRsvps.js';
import { getPlanInviteRoster } from '../../utils/planInviteRoster.js';
import { isGuestMember } from '../../utils/planRole.js';
import { profileIconHTML } from '../../utils/profilePhotos.js';
import { openHeader, setGlance } from './headerGlance.js';
import { applyOnlineDots } from '../../utils/onlinePresence.js';
import { TASK_STATUS_CONFIG } from '../../utils/statusWords.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ANSWERS = { yes: ['✓', 'Going'], maybe: ['?', 'Maybe'], no: ['✕', 'Can’t go'], none: ['○', 'No answer yet'] };
const ORDER = ['yes', 'maybe', 'none', 'no'];
const byId = id => document.getElementById(id);
const FACES = 4; // at the top of the plan
let unfolded = false;

/** Who joined, and who is still invited. */
export function getDisplayRoster() {
    const profiles = new Map(state.session.userProfiles);
    const inviteIds = new Map();
    const pending = [];
    for (const invitee of getPlanInviteRoster()) {
        if (invitee.status === 'joined') {
            inviteIds.set(invitee.userId, invitee.id);
            if (!profiles.has(invitee.userId)) profiles.set(invitee.userId, invitee.name || 'Collaborator');
        } else {
            pending.push(invitee);
        }
    }
    return { profiles, inviteIds, pending };
}
export const isGuestInvite = invitee => /^viewer$/i.test(invitee.role || '');

function everyone() {
    const { profiles, pending } = getDisplayRoster();
    const me = state.session.user || {};
    const answers = new Map(getPlanAnswers().map(person => [person.id, person]));
    const people = [];
    if (me.id && me.name) people.push({ id: me.id, name: me.name, note: 'You', me: true, guest: isGuestMember(me.id) });
    for (const [id, name] of profiles) if (id !== me.id) people.push({ id, name: name || 'Collaborator', guest: isGuestMember(id) });
    for (const invitee of pending) {
        const guest = isGuestInvite(invitee);
        people.push({ id: `invite-${invitee.id}`, inviteId: invitee.id, name: invitee.email, guest, pending: true, note: invitee.status === 'expired' ? 'Invite expired' : guest ? 'Invited' : 'Invited as editor' });
    }
    // Someone can answer, or buy a ticket, without being on the plan.
    const listed = new Set(people.map(person => person.id));
    for (const { id, name } of answers.values()) if (!listed.has(id)) people.push({ id, name, guest: true });
    return people.map(person => ({ ...person, answer: answers.get(person.id) || null }));
}

function answerHTML(person, task) {
    if (!person.answer) return '';
    const { response, partySize } = person.answer;
    const [icon, word] = ANSWERS[response || 'none'];
    const said = word + (response && response !== 'no' && partySize > 1 ? ` +${partySize - 1}` : '');
    // What a host noted about it, unless that follows from the answer.
    const noted = task && task.status !== (response ? 'gtg' : 'none') ? TASK_STATUS_CONFIG[task.status] : null;
    const shown = `<span class="rsvp-person-icon" aria-hidden="true">${noted?.icon || icon}</span><span>${said}${noted ? `<small>${noted.label}</small>` : ''}</span>`;
    const look = `rsvp-person is-${response || 'none'} ${noted?.className || ''}`;
    if (!task || cannotEditPlan()) return `<span class="${look} is-static">${shown}</span>`;
    return `<button type="button" class="${look}" data-element-type="rsvp" data-element-id="${esc(person.id)}" aria-haspopup="true" aria-label="${esc(person.name)}: ${said}${noted ? `, ${noted.label}` : ''}. Change status" title="Change status">${shown}</button>`;
}

function rowHTML(person, task) {
    const avatar = person.pending
        ? `<span class="collaborator-avatar pending-avatar" aria-hidden="true">${esc((person.name || '✉').charAt(0).toUpperCase())}</span>`
        : profileIconHTML(person.id, person.name, 'collaborator-avatar');
    return `<li class="person-row"><button type="button" class="person-name${person.pending ? '' : ' collaborator-name-btn'}" data-person="${person.me ? 'me' : ''}"${person.pending ? '' : ` data-collaborator-id="${esc(person.id)}" data-collaborator-name="${esc(person.name)}"`} title="${esc(person.name)}">${avatar}<span class="person-text"><span class="collaborator-name-text">${esc(person.name)}</span>${person.note ? `<small>${person.note}</small>` : ''}</span></button>${answerHTML(person, task)}${person.pending && !cannotEditPlan() ? `<button type="button" class="plan-rsvp-toggle person-resend" data-resend="${esc(person.inviteId)}" aria-label="Resend the invitation to ${esc(person.name)}">Resend</button>` : ''}</li>`;
}

function summaryOf(people) {
    const say = (count, word) => (count ? `${count} ${word}` : '');
    if (rsvpsOpen()) {
        const answered = people.filter(person => person.answer);
        const count = response => answered.filter(({ answer }) => (answer.response || 'none') === response).reduce((sum, { answer }) => sum + (response === 'none' ? 1 : answer.partySize || 1), 0);
        return [say(count('yes'), 'going'), say(count('maybe'), 'maybe'), say(count('no'), 'can’t go'), say(count('none'), 'waiting')].filter(Boolean).join(' · ') || 'No answers yet';
    }
    const joined = people.filter(person => !person.pending);
    const guests = joined.filter(person => person.guest).length;
    const hosts = joined.length - guests;
    return [say(hosts, hosts === 1 ? 'host' : 'hosts'), say(guests, guests === 1 ? 'guest' : 'guests'), say(people.length - joined.length, 'invited')].filter(Boolean).join(' · ') || 'Just you';
}

function showFold() {
    const section = document.querySelector('.event-people');
    section?.classList.toggle('is-folded', !unfolded);
    byId('people-fold')?.setAttribute('aria-expanded', String(unfolded));
}

/** Draw the list again. For a guest there is none. */
export function drawPeopleList() {
    const list = byId('people-list');
    const section = list?.closest('.event-people');
    if (!list) return;
    const mine = !isPlanGuest();
    section.classList.toggle('has-one-list', mine);
    list.hidden = !mine;
    byId('people-fold').hidden = !mine;
    if (!mine) { list.replaceChildren(); return; }

    const people = everyone();
    const tasks = new Map(getPlanRsvpTasks().map(task => [task.id, task]));
    const place = person => (person.answer ? ORDER.indexOf(person.answer.response || 'none') : ORDER.length);
    const hosts = people.filter(person => !person.guest);
    const guests = people.filter(person => person.guest).sort((a, b) => place(a) - place(b));
    const group = (label, members) => (members.length ? `<h3 class="people-group-label">${label} <span>${members.length}</span></h3><ul>${members.map(person => rowHTML(person, tasks.get(person.id))).join('')}</ul>` : '');
    const html = guests.length ? group('Hosts', hosts) + group('Guests', guests) : `<ul>${hosts.map(person => rowHTML(person, tasks.get(person.id))).join('')}</ul>`;
    const summary = summaryOf(people);
    section.querySelectorAll('.people-summary').forEach(element => { if (element.textContent !== summary) element.textContent = summary; });
    const faces = people.filter(person => !person.pending);
    setGlance('people', `<span class="glance-faces" aria-hidden="true">${faces.slice(0, FACES).map(person => profileIconHTML(person.id, person.name, 'collaborator-avatar')).join('')}</span><span>${esc(summary)}</span>`);
    showFold();
    if (list._drawn === html && list.firstElementChild) return;
    const at = list.contains(document.activeElement) ? [...list.querySelectorAll('button')].indexOf(document.activeElement) : -1;
    const status = at >= 0 ? document.activeElement.dataset.elementId : null;
    const scrolled = list.scrollTop;
    list.innerHTML = list._drawn = html;
    list.scrollTop = scrolled;
    if (at >= 0) ((status && list.querySelector(`[data-element-id="${CSS.escape(status)}"]`)) || list.querySelectorAll('button')[at])?.focus({ preventScroll: true });
    applyOnlineDots(list);
}

/** Unfold the list and go to someone in it. */
export function showPeople(id) {
    openHeader('people');
    unfolded = true;
    showFold();
    const row = byId('people-list')?.querySelector(`[data-element-id="${CSS.escape(id)}"]`);
    row?.scrollIntoView({ block: 'center' });
    row?.focus({ preventScroll: true });
}

/** @param {{ openPeople: Function, resend: (inviteId: string, button: HTMLElement) => void }} actions */
export function initPeopleList({ openPeople, resend }) {
    const list = byId('people-list');
    if (!list || list.onclick) return;
    byId('people-fold').onclick = () => { unfolded = !unfolded; showFold(); };
    list.onclick = event => {
        const again = event.target.closest('[data-resend]');
        if (again) { event.stopPropagation(); resend(again.dataset.resend, again); return; }
        const name = event.target.closest('.person-name');
        if (!name) return;
        event.stopPropagation();
        if (name.dataset.person === 'me') byId('presentation-account-btn')?.click(); else openPeople();
    };
    window.addEventListener('plan-rsvps-known', drawPeopleList);
}

/** Folded again for the next plan. */
export function foldPeople() { unfolded = false; showFold(); }

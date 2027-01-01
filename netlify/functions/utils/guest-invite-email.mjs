// The email that invites someone to an event as a guest: what it is, when, where, and one thing to do.
// Nothing about how the event is made: no items, prices, notes or totals. Those are the hosts' own, and
// some are hidden from guests on purpose (utils/guestPageData.mjs).
import rsvpEmail from './rsvp-email.js';
import { guestRoleOf, isTicketed, ticketPrice, ticketsOnSale } from '../../../utils/guestPageData.mjs';
import { ticketLabel } from '../../../utils/eventPage.mjs';
import { planPage } from './event-ticket-orders.mjs';
import { planEventData } from './plan-event.mjs';
import { answerButtons, colourOf, shell } from './ticket-email.mjs';

const { escapeHtml: esc, formatDisplayDate } = rsvpEmail;
const DESCRIPTION_MOST = 400;
const oneLine = text => String(text).replace(/[\r\n]+/g, ' ');

/** @param items the plan's items as loadPlanSnapshot gives them; only the one marked as the location is used
 * @param priceDisplay 'range' or 'from': how several ticket prices read (utils/itemDisplay.mjs)
 * @param answers { yes, maybe, no }: links that answer without signing in (rsvp-links.mjs), or null */
export function buildGuestInviteEmail({ plan, items = [], senderName, link, rsvpsOpen = false, answers = null, priceDisplay = 'range' }) {
    const event = planEventData(plan, new URL(link).origin);
    const page = planPage(plan);
    const venue = items.find(item => item.status === 'Included' && guestRoleOf(page, item.id) === 'location');
    const where = event.location || (venue ? [venue.name, venue.place].filter(Boolean).join(', ') : '');
    const when = event.date ? `${formatDisplayDate(event.date)}${event.time ? ` at ${event.time}` : ''}` : 'Date to be decided';
    const onSale = ticketsOnSale(page);
    const cost = onSale ? `${ticketLabel(ticketPrice(page), priceDisplay)} per person` : '';
    const about = event.description.length > DESCRIPTION_MOST ? `${event.description.slice(0, DESCRIPTION_MOST).trimEnd()}…` : event.description;
    // A ticketed event has no yes: that is having a ticket.
    const choices = !answers || !rsvpsOpen || (isTicketed(page) && !onSale) ? [] : [...(onSale ? [] : [['Yes', answers.yes]]), ['Maybe', answers.maybe], [onSale ? 'Can’t go' : 'No', answers.no]];
    const button = choices.length && !onSale ? 'See your invitation' : onSale ? 'Get tickets' : rsvpsOpen && !isTicketed(page) ? 'RSVP' : 'See your invitation';
    const ask = onSale ? 'Not getting a ticket? Let them know:' : 'Are you going?';
    const rows = [['When', when], ['Where', where], ['Tickets', cost]].filter(([, value]) => value);
    const note = choices.length ? 'Your answer counts right away, and you can change it any time. Sign in with this email address to comment as well.' : 'Open it and sign in with this email address to join as a guest.';
    return {
        subject: oneLine(`${senderName} invited you to "${event.name}"`),
        text: [`${senderName} invited you to "${event.name}" as a guest.`, rows.map(row => row.join(': ')).join('\n'), about, choices.length && `${ask}\n${choices.map(row => row.join(': ')).join('\n')}`, `${button}: ${link}`, note].filter(Boolean).join('\n\n'),
        html: shell({
            title: event.name, rows, button, link, colour: colourOf(plan),
            lead: `<p style="margin:0;"><strong>${esc(senderName)}</strong> invited you to this event as a <strong>guest</strong>.</p>`,
            extra: `${about ? `<p style="margin:0;white-space:pre-line;">${esc(about)}</p>` : ''}${choices.length ? `<p style="margin:16px 0 10px;font-weight:600;">${esc(ask)}</p>${answerButtons(choices, colourOf(plan))}` : ''}<p style="margin:16px 0 0;color:#666;font-size:14px;">${esc(note)}</p>`,
        }),
    };
}

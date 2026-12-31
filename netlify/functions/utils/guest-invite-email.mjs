// The email that invites someone to an event as a guest: what it is, when, where, and one thing to do.
// Nothing about how the event is made: no items, prices, notes or totals. Those are the hosts' own, and
// some are hidden from guests on purpose (utils/guestPageData.mjs).
import rsvpEmail from './rsvp-email.js';
import { guestRoleOf, isTicketed, pricedTickets, ticketsOnSale } from '../../../utils/guestPageData.mjs';
import { planPage } from './event-ticket-orders.mjs';
import { planEventData } from './plan-event.mjs';
import { colourOf, shell } from './ticket-email.mjs';

const { escapeHtml: esc, formatDisplayDate } = rsvpEmail;
const DESCRIPTION_MOST = 400;
const oneLine = text => String(text).replace(/[\r\n]+/g, ' ');

/** @param items the plan's items as loadPlanSnapshot gives them; only the one marked as the location is used */
export function buildGuestInviteEmail({ plan, items = [], senderName, link, rsvpsOpen = false }) {
    const event = planEventData(plan, new URL(link).origin);
    const page = planPage(plan);
    const venue = items.find(item => item.status === 'Included' && guestRoleOf(page, item.id) === 'location');
    const where = event.location || (venue ? [venue.name, venue.place].filter(Boolean).join(', ') : '');
    const when = event.date ? `${formatDisplayDate(event.date)}${event.time ? ` at ${event.time}` : ''}` : 'Date to be decided';
    const onSale = ticketsOnSale(page);
    const prices = pricedTickets(page).map(type => type.price);
    const dollars = value => `$${value.toFixed(2).replace(/\.00$/, '')}`;
    const cost = onSale ? `${new Set(prices).size > 1 ? 'From ' : ''}${dollars(Math.min(...prices))} per person` : '';
    const about = event.description.length > DESCRIPTION_MOST ? `${event.description.slice(0, DESCRIPTION_MOST).trimEnd()}…` : event.description;
    const button = onSale ? 'Get tickets' : rsvpsOpen && !isTicketed(page) ? 'RSVP' : 'See your invitation';
    const rows = [['When', when], ['Where', where], ['Tickets', cost]].filter(([, value]) => value);
    const note = 'Open it and sign in with this email address to join as a guest.';
    return {
        subject: oneLine(`${senderName} invited you to "${event.name}"`),
        text: [`${senderName} invited you to "${event.name}" as a guest.`, rows.map(row => row.join(': ')).join('\n'), about, `${button}: ${link}`, note].filter(Boolean).join('\n\n'),
        html: shell({
            title: event.name, rows, button, link, colour: colourOf(plan),
            lead: `<p style="margin:0;"><strong>${esc(senderName)}</strong> invited you to this event as a <strong>guest</strong>.</p>`,
            extra: `${about ? `<p style="margin:0;white-space:pre-line;">${esc(about)}</p>` : ''}<p style="margin:16px 0 0;color:#666;font-size:14px;">${esc(note)}</p>`,
        }),
    };
}

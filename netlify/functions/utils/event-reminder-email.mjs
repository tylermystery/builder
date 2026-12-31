// The reminder before an event (event-reminders.mjs): what, when, where, their ticket, and one thing to do.
import sgMail from '@sendgrid/mail';
import emailConfig from './email-config.js';
import rsvpEmail from './rsvp-email.js';
import { orderCode, ticketWords } from '../../../utils/ticketFees.mjs';
import { planEventData } from './plan-event.mjs';
import { answerUrls, rsvpLinkUrl, signRsvpLink } from './rsvp-links.mjs';
import { answerButtons, colourOf, shell } from './ticket-email.mjs';

const { escapeHtml: esc, formatDisplayDate } = rsvpEmail;
const oneLine = text => String(text).replace(/[\r\n]+/g, ' ');

export function buildReminder({ plan, person, place, days, rsvps, onSale, baseUrl }) {
    const event = planEventData(plan, baseUrl);
    const { kind } = person;
    const where = event.location || place?.where || '';
    const soon = days === 1 ? 'tomorrow' : `in ${days} days`;
    const page = rsvpLinkUrl(baseUrl, plan.id, person.email);
    const say = answerUrls(baseUrl, plan.id, person.email);
    const map = where && (event.location || place?.address) ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}` : '';
    const stop = `${baseUrl.replace(/\/$/, '')}/api/plan-rsvp?stop=${encodeURIComponent(signRsvpLink(plan.id, person.email))}`;
    const rows = [['When', `${formatDisplayDate(event.date)}${event.time ? ` at ${event.time}` : ''}`], ['Where', where],
        ...(person.orders || []).map(order => ['Your ticket', `${ticketWords(order)}, order ${orderCode(order.id)}`])].filter(([, value]) => value);
    const lead = {
        going: `${event.name} is tomorrow, and you’re going. See you there!`,
        maybe: `${event.name} is ${soon}, and you said maybe. Can you make it?`,
        waiting: `${event.name} is ${soon}. ${onSale ? 'There’s still time to get a ticket.' : 'Are you going?'}`,
    }[kind];
    const asks = kind !== 'going' && rsvps;
    const answers = !asks ? [] : [...(onSale ? [] : [['Yes', say.yes]]), ...(kind === 'maybe' ? [] : [['Maybe', say.maybe]]), [onSale ? 'Can’t go' : 'No', say.no]];
    const button = kind !== 'going' && onSale ? 'Get tickets' : 'See the event';
    const colour = colourOf(plan);
    const cannot = kind === 'going' && person.answered && rsvps ? say.no : '';
    const why = `You get this because ${kind === 'waiting' ? 'you were invited to this event' : 'you answered or have a ticket for this event'}.`;
    const extra = [
        map && `<p style="margin:0 0 16px;"><a href="${esc(map)}">Get directions</a></p>`,
        answers.length && answerButtons(answers, colour),
        cannot && `<p style="margin:0;">Can’t make it after all? <a href="${esc(cannot)}">Let the host know</a>.</p>`,
    ].filter(Boolean).join('');
    return {
        subject: oneLine(kind === 'going' ? `Tomorrow: ${event.name}` : kind === 'maybe' ? `Can you make it? ${event.name} is ${soon}` : `${event.name} is ${soon}`),
        text: [lead, rows.map(row => row.join(': ')).join('\n'), map && `Directions: ${map}`, ...answers.map(row => row.join(': ')), `${button}: ${page}`, cannot && `Can’t make it after all? ${cannot}`, `${why} Stop reminders for this event: ${stop}`].filter(Boolean).join('\n\n'),
        html: shell({
            title: event.name, lead: `<p style="margin:0;">${person.name ? `Hi ${esc(person.name)}, ` : ''}${esc(lead)}</p>`, rows, extra, button, link: page, colour,
            foot: `${esc(why)} <a href="${esc(stop)}" style="color:#666;">Stop reminders for this event</a>`,
        }),
        headers: { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    };
}

const senders = new Map(); // many go out for one store at once
export async function sendReminder({ plan, person, ...details }) {
    if (!process.env.SENDGRID_API_KEY) throw new Error('Email is not configured');
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
    const storeId = plan.fields?.Stores?.[0] || '';
    if (!senders.has(storeId)) senders.set(storeId, emailConfig.fetchStoreEmailSettings(storeId));
    const store = await senders.get(storeId);
    await sgMail.send({
        to: person.email, from: emailConfig.buildFrom(store.name), replyTo: store.contactEmail || emailConfig.SENDER_EMAIL,
        ...buildReminder({ plan, person, ...details, baseUrl: process.env.SITE_URL || process.env.URL || 'https://whatthefun.wtf' })
    });
}

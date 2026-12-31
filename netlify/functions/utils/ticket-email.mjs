// Emails about event tickets. An order's first one goes to the guest and the store together, with the plan's hosts
// in Bcc so buyers don't see their addresses. Anything after that goes to the guest.
import sgMail from '@sendgrid/mail';
import emailConfig from './email-config.js';
import rsvpEmail from './rsvp-email.js';
import { getPaymentAppConfig } from '../../../utils/paymentApps.mjs';
import { decodeStyle, resolvePalette } from '../../../utils/storeStyle.mjs';
import { orderCode, ticketWords } from '../../../utils/ticketFees.mjs';
import { planEventData } from './plan-event.mjs';

const { validEmail } = emailConfig;

const { escapeHtml: esc, buildGoogleCalendarUrl, buildICalContent, buildOutlookCalendarUrl, formatDisplayDate } = rsvpEmail;
const money = cents => `$${(cents / 100).toFixed(2)}`;
const oneLine = text => String(text).replace(/[\r\n]+/g, ' ');

const KINDS = {
    confirmed: { title: 'You have tickets', subject: event => `Your tickets: ${event}`, line: () => 'You’re going! Show this email if anyone asks for your ticket.', paid: 'Paid' },
    processing: { title: 'Bank payment on its way', subject: event => `Bank payment on its way: ${event}`, line: () => 'Your tickets are held. Bank payments usually take 2 to 4 business days, and we’ll email you when it arrives.', paid: 'Total' },
    reserved: { title: 'Tickets reserved', subject: event => `Tickets reserved: ${event}`, line: ({ order }) => `Your tickets are held for you. Send ${money(order.totalCents)} with ${order.methodName} if you haven’t yet, and put your order code, ${orderCode(order.id)}, in the note so we can tell it’s yours. We’ll email you when the host has it.`, paid: 'To pay' },
    cancelled: { title: 'Order cancelled', subject: event => `Ticket order cancelled: ${event}`, line: () => 'The host cancelled this order, so please don’t send a payment for it. If you already did, reply to this email.', paid: 'Total' },
    failed: { title: 'Bank payment didn’t go through', subject: event => `Payment didn’t go through: ${event}`, line: () => 'Your bank didn’t complete this payment, so these tickets are no longer held for you. You can order again from the event page.', paid: 'Total' },
};

/** The event's own main colour, when it has a look of its own. Always dark enough for white text. */
export function colourOf(plan) {
    let style = null;
    try { style = decodeStyle(JSON.parse(plan.fields['Items with Variations']).guestPage?.style); } catch { /* the usual colour */ }
    return resolvePalette(style)?.main || '#5b3fa6';
}

/** Yes, Maybe and No side by side, each a link that answers. */
export const answerButtons = (answers, colour) => `<p style="margin:0;">${answers.map(([label, url]) => `<a href="${esc(url)}" style="display:inline-block;margin:0 8px 8px 0;padding:12px 24px;border:2px solid ${colour};border-radius:8px;color:${colour};background:#fff;text-decoration:none;font-weight:600;">${esc(label)}</a>`).join('')}</p>`;

export function shell({ title, lead, rows, extra = '', button, link, colour, foot = '' }) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:32px 16px;background:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#333;">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;">
<div style="padding:28px 32px;background:${colour};color:#fff;font-size:24px;font-weight:700;line-height:1.3;">${esc(title)}</div>
<div style="padding:24px 32px;font-size:16px;line-height:1.6;">${lead}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;border-top:1px solid #eee;">${rows.filter(([, value]) => value)
        .map(([label, value]) => `<tr><td style="padding:10px 12px 10px 0;border-bottom:1px solid #eee;color:#666;font-size:14px;vertical-align:top;white-space:nowrap;">${esc(label)}</td><td style="padding:10px 0;border-bottom:1px solid #eee;font-size:15px;">${esc(value)}</td></tr>`).join('')}</table>
${extra}<p style="margin:24px 0 0;"><a href="${esc(link)}" style="display:inline-block;padding:13px 28px;background:${colour};color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">${esc(button)}</a></p>${foot && `<p style="margin:24px 0 0;color:#666;font-size:13px;">${foot}</p>`}</div></div></body></html>`;
}

/**
 * @param {'confirmed'|'processing'|'reserved'|'cancelled'|'failed'} kind
 * @param {string[]} [details.hosts] given for an email to everyone: the hosts' addresses
 */
export function buildTicketEmail(kind, { plan, order, store, baseUrl, hosts = null }) {
    const event = planEventData(plan, baseUrl);
    const when = event.date ? `${formatDisplayDate(event.date)}${event.time ? ` at ${event.time}` : ''}` : 'Date to be decided';
    const tickets = ticketWords(order);
    const colour = colourOf(plan);
    const lines = order.lines || [order];
    const test = order.test ? '[Test] ' : '';
    const from = emailConfig.buildFrom(store?.fields?.Name);
    const storeAddress = emailConfig.orderNotificationEmail(store);
    const fee = order.feeCents ? ` (${money(Math.round(order.unitCents * order.quantity))} + ${money(order.feeCents)} fee)` : '';
    const facts = [['Event', event.name], ['When', when], ['Where', event.location], ['Tickets', lines.map(line => `${line.quantity}${order.lines && line.name ? ` ${line.name}` : ''} at ${money(line.unitCents)}`).join(', ')]];

    const { title, subject, line, paid } = KINDS[kind];
    const lead = `${order.test ? 'This was a test; no money was taken. ' : ''}${line({ order })}`;
    const rows = [...facts, ...(hosts ? [['Guest', `${order.name}, ${order.email}`]] : []), [paid, `${money(order.totalCents)}${fee}, ${order.methodName}`], ['Order code', orderCode(order.id)]];
    let payText = '';
    let extra = '';
    if (kind === 'reserved') {
        let handles = {};
        try { handles = JSON.parse(store?.fields?.App_Pay_JSON || '{}') || {}; } catch { /* they still have the event page */ }
        const [key, handle] = Object.entries(handles).find(([name]) => name.toLowerCase() === order.method) || [];
        if (handle) {
            const app = getPaymentAppConfig(key);
            const url = app.getUrl(handle, order.totalCents / 100, `${orderCode(order.id)}, ${tickets}, ${event.name}`);
            payText = `${app.name}: ${app.getDisplayHandle(handle)}${url ? ` ${url}` : ''}`;
            extra = `<p style="margin:0;"><strong>${esc(app.name)}:</strong> ${/^https:\/\//.test(url || '') ? `<a href="${esc(url)}">${esc(app.getDisplayHandle(handle))}</a>` : esc(app.getDisplayHandle(handle))}</p>`;
        }
    }
    const dated = event.date && ['confirmed', 'processing', 'reserved'].includes(kind);
    if (dated && kind === 'confirmed') extra += `<p style="margin:0;">Add it to your calendar: <a href="${esc(buildGoogleCalendarUrl(event))}">Google</a> or <a href="${esc(buildOutlookCalendarUrl(event))}">Outlook</a>, or open the attached file.</p>`;
    const forHosts = hosts && kind === 'reserved' ? 'For the hosts: when the money arrives, open the event, choose “Event & tickets” and mark this order as paid. If the store’s payment emails are connected, a payment with the order code in its note is matched by itself.' : '';
    if (forHosts) extra += `<p style="margin:16px 0 0;color:#666;font-size:14px;">${esc(forHosts)}</p>`;
    // SendGrid refuses an email that lists an address twice, or one that isn't an address.
    const seen = new Set();
    const fresh = list => list.map(validEmail).filter(email => email && !seen.has(email.toLowerCase()) && seen.add(email.toLowerCase()));
    const to = hosts ? fresh([order.email, storeAddress]) : [order.email];
    const bcc = fresh(hosts || []);
    return {
        to, from, ...(bcc.length && { bcc }), ...(hosts ? { replyToList: to.map(email => ({ email })) } : { replyTo: storeAddress }), subject: oneLine(`${test}${subject(event.name)}${hosts ? ` (${order.name})` : ''}`),
        text: [`Hi ${order.name},`, lead, payText, ...rows.filter(([, value]) => value).map(row => row.join(': ')), forHosts, `See the event: ${event.wtfLink}`].filter(Boolean).join('\n'),
        html: shell({ title, lead: `<p style="margin:0 0 8px;">Hi ${esc(order.name)},</p><p style="margin:0;">${esc(lead)}</p>`, rows, extra, button: 'See the event', link: event.wtfLink, colour }),
        ...(dated && kind === 'confirmed' && { attachments: [{ content: Buffer.from(buildICalContent(event)).toString('base64'), filename: 'event.ics', type: 'text/calendar', disposition: 'attachment' }] }),
    };
}

export async function sendTicketEmail(kind, details) {
    if (!process.env.SENDGRID_API_KEY) throw new Error('Email is not configured');
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
    await sgMail.send(buildTicketEmail(kind, { baseUrl: process.env.SITE_URL || process.env.URL || 'https://whatthefun.wtf', ...details }));
}

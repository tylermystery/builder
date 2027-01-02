// The email about an hour before a task is due (task-reminders.mjs).
import sgMail from '@sendgrid/mail';
import emailConfig from './email-config.js';
import rsvpEmail from './rsvp-email.js';
import { timeWords } from '../../../utils/dueTime.mjs';
import { tasksUrl } from './email-updates.mjs';
import { colourOf, shell } from './ticket-email.mjs';

const { escapeHtml: esc, formatDisplayDate } = rsvpEmail;
const oneLine = text => String(text).replace(/[\r\n]+/g, ' ');

export function buildTaskReminder({ task, plan, user, date, time, baseUrl }) {
    const name = oneLine(task.fields.Name || 'Your task'), planName = plan.fields.Name || 'Your plan';
    const at = timeWords(date, time, { zone: false });
    const link = `${baseUrl}/?session=${plan.id}&chat=tasks`, stop = tasksUrl(baseUrl, user.id);
    const priority = String(task.fields.Priority || '');
    const rows = [['Due', `${formatDisplayDate(date)} at ${at} (Pacific time)`], ['Plan', planName], ['Priority', priority && priority[0].toUpperCase() + priority.slice(1).toLowerCase()]].filter(([, value]) => value);
    const lead = `“${name}” is due at ${at}.`;
    const why = 'You get this because the task is yours.';
    return {
        subject: `Due at ${at}: ${name}`,
        text: [lead, rows.map(row => row.join(': ')).join('\n'), `Open the task: ${link}`, `${why} Turn off task reminders: ${stop}`].join('\n\n'),
        html: shell({ title: name, lead: `<p style="margin:0;">${user.fields.Name ? `Hi ${esc(user.fields.Name)}, ` : ''}${esc(lead)}</p>`, rows, button: 'Open the task', link, colour: colourOf(plan),
            foot: `${esc(why)} <a href="${esc(stop)}" style="color:#666;">Turn off task reminders</a>` }),
        headers: { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
    };
}

export async function sendTaskReminder({ plan, user, ...details }) {
    if (!process.env.SENDGRID_API_KEY) throw new Error('Email is not configured');
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
    const store = await emailConfig.fetchStoreEmailSettings(plan.fields.Stores?.[0] || '');
    await sgMail.send({
        to: user.fields.Email, from: emailConfig.buildFrom(store.name), replyTo: store.contactEmail || emailConfig.SENDER_EMAIL,
        ...buildTaskReminder({ plan, user, ...details, baseUrl: (process.env.SITE_URL || process.env.URL || 'https://whatthefun.wtf').replace(/\/+$/, '') })
    });
}

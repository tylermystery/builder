// Emails about certifications and jobs. Each person gets their own.
import sgMail from '@sendgrid/mail';
import { rateText, SERVICES } from '../../../utils/services.mjs';
import emailConfig from './email-config.js';
import { shell } from './ticket-email.mjs';

const esc = value => String(value ?? '').replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
const money = cents => `$${(cents / 100).toFixed(2)}`;
const first = name => String(name || '').split(' ')[0];
const whenText = value => new Date(value).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function buildServiceEmails(kind, { job, by, person, service, certification, rating, reviewers = [] }, site = process.env.URL || 'https://whatthefun.wtf') {
    const [work, hire, review] = [`${site}/work-with-us`, `${site}/providers?view=requests`, `${site}/work-with-us?view=review`];
    const make = (to, subject, lead, { title = subject, rows = [], button, link }) => ({
        to, subject: String(subject).replace(/[\r\n]+/g, ' '), from: emailConfig.buildFrom(null),
        text: [title, lead, ...rows.filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`), `${button}: ${link}`].join('\n\n'),
        html: shell({ title, lead: `<p style="margin:0;">${esc(lead)}</p>`, rows, button, link, colour: '#5b3fa6' }),
    });
    const name = SERVICES[service || certification?.service || rating?.service || job?.service]?.name;
    if (job) {
        const facts = [['Job', job.title], ['Service', name], ['When', `${whenText(job.starts_at)}, ${Number(job.hours)} hours`], ['Where', job.location], ['Price', job.price_cents == null ? '' : money(job.price_cents)], ['Message', job.message]];
        const [toProvider, toClient] = [{ button: 'Open your jobs', link: work }, { button: 'Open your requests', link: hire }];
        const provider = (subject, lead, rows = facts) => make(job.provider_email, subject, lead, { rows, ...toProvider });
        const client = (subject, lead, rows = facts) => make(job.client_email, subject, lead, { rows, ...toClient });
        switch (kind) {
            case 'requested': return [provider(`Job request: ${job.title}`, `${first(job.client_name)} would like to hire you. Take it, name another price, or turn it down.`, [...facts.slice(0, 4), ['At your rate', job.estimate_cents == null ? '' : money(job.estimate_cents)], ['Details', job.details]])];
            case 'offered': return [client(`${first(job.provider_name)} can do it for ${money(job.price_cents)}`, 'It’s booked once you agree to the price.')];
            case 'booked': return [
                client(`Booked: ${job.title}`, `${job.provider_name} is booked. You pay them directly.`, [...facts, ['Call', job.provider_phone], ['Email', job.provider_email]]),
                provider(`Booked: ${job.title}`, `${job.client_name} booked you, and pays you directly.`, [...facts, ['Call', job.client_phone], ['Email', job.client_email]]),
            ];
            case 'declined': return [client(`${first(job.provider_name)} can’t do it: ${job.title}`, 'You can ask someone else.')];
            case 'cancelled': return by === 'client' ? [provider(`Cancelled: ${job.title}`, `${first(job.client_name)} cancelled this job.`)] : [client(`Cancelled: ${job.title}`, `${first(job.provider_name)} can’t do this job any more. You can ask someone else.`)];
            case 'done': return [client(`How was ${first(job.provider_name)}?`, 'This job is marked as done. Please pay within 30 days, and say how it went.'), ];
            case 'no-show': return [
                provider(`Marked as missed: ${job.title}`, `${first(job.client_name)} said you didn’t come. If that’s wrong, write to support@whatthefun.wtf.`),
                ...reviewers.map(to => make(to, `A provider didn’t come: ${job.provider_name}`, `${job.client_name} said ${job.provider_name} didn’t come to a booked job.`, { rows: facts.slice(0, 4), button: 'Open reviews', link: review })),
            ];
            default: return [];
        }
    }
    if (kind === 'applied') return reviewers.map(to => make(to, `To review: ${person.name}, ${name}`, `${person.name} applied to be certified for ${name.toLowerCase()}.`, { rows: [['Based in', person.area_label]], button: 'Review it', link: review }));
    if (kind === 'low-rating') return reviewers.map(to => make(to, `Low rating for ${person.name}`, `${person.name} got ${rating.stars} out of 5 for ${name.toLowerCase()}.`, { rows: [['Comment', rating.comment]], button: 'Look at it', link: review }));
    if (kind === 'ending') return [make(person.email, `Renew your certification: ${name}`, `It ends on ${whenText(certification.certified_until).replace(/,[^,]*$/, '')}. Send a renewal now, and you stay certified while we look at it.`, { button: 'Renew it', link: work })];
    if (kind === 'decided') {
        const [subject, lead] = {
            certified: [`You’re certified: ${name}`, certification.service === 'delivery' ? 'Say when you’re available, and deliveries near you show up.' : `Set your rate and what people see. It’s ${rateText({ rateCents: certification.rate_cents, rateUnit: certification.rate_unit }).toLowerCase()} now.`],
            returned: [`We need something more: ${name}`, 'Change your application and send it again.'],
            declined: [`Not certified: ${name}`, 'We didn’t certify you for this service.'],
            suspended: [`Certification paused: ${name}`, 'You can’t take new work for this service. If you think that’s a mistake, write to support@whatthefun.wtf.'],
        }[certification.status];
        return [make(person.email, subject, lead, { rows: [['From the reviewer', certification.note]], button: 'Open your page', link: certification.status === 'certified' && certification.service === 'delivery' ? `${site}/deliver-with-us` : work })];
    }
    return [];
}

export async function sendServiceEmail(kind, details) {
    const messages = buildServiceEmails(kind, details);
    if (!messages.length) return;
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
    const failed = (await Promise.allSettled(messages.map(message => sgMail.send({ ...message, trackingSettings: { clickTracking: { enable: false } } })))).find(({ status }) => status === 'rejected');
    if (failed) throw failed.reason;
}

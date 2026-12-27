// Emails each verified contact form submission from a brand's website to that brand.
// Netlify Forms keeps every submission, so nothing is lost if the email fails.
import sgMail from '@sendgrid/mail';
import brands from './utils/brands.js';
import emailConfig from './utils/email-config.js';

const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const text = (value, max) => String(value ?? '').trim().slice(0, max);

/** The email for a submission, or null when it isn't from a brand's contact form. */
export function inquiryEmail(data = {}) {
    const brand = brands.brandBySlug(data.brand);
    if (!brand) return null;
    const name = text(`${data.first_name ?? ''} ${data.last_name ?? ''}`.replace(/\s+/g, ' '), 160);
    const email = emailConfig.validEmail(data.email);
    const rows = [
        ['Name', name],
        ['Email', text(data.email, 254)],
        ['Phone', text(data.phone, 60)],
        ['Preferred contact', text(data.preferred_contact, 40)],
        ['Message', text(data.message, 5000)],
    ].filter(([, value]) => value);
    return {
        to: brand.inquiryEmail,
        from: emailConfig.buildFrom(brand.name),
        ...(email ? { replyTo: email } : {}),
        subject: `Website inquiry${name ? ` from ${name}` : ''}`,
        text: rows.map(([label, value]) => `${label}: ${value}`).join('\n\n'),
        html: `<h2>New inquiry from ${escapeHtml(brand.host)}</h2>${rows.map(([label, value]) =>
            `<p><strong>${label}</strong><br>${escapeHtml(value).replace(/\r?\n/g, '<br>')}</p>`).join('')}`,
        categories: ['brand-inquiry'],
    };
}

export default {
    async formSubmitted(event) {
        const message = inquiryEmail(event.data);
        if (!message) return;
        if (!process.env.SENDGRID_API_KEY) throw new Error('[brand-inquiry] SendGrid is not configured; the inquiry is saved in Netlify Forms');
        sgMail.setApiKey(process.env.SENDGRID_API_KEY);
        try {
            await sgMail.send(message);
        } catch (error) {
            // Log the reason only; the submission holds personal details.
            throw new Error(`[brand-inquiry] Email not sent (${error.code || error.message}); the inquiry is saved in Netlify Forms`);
        }
    },
};

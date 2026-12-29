// Emails each verified contact form submission from a brand's website to the visitor and the
// store's contact together, so either can reply to the other with more information.
// Netlify Forms keeps every submission, so nothing is lost if the email fails.
import sgMail from '@sendgrid/mail';
import brands from './utils/brands.js';
import emailConfig from './utils/email-config.js';

const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const text = (value, max) => String(value ?? '').trim().slice(0, max);

/** The email for a submission, or null when it isn't from a brand's contact form. */
export function inquiryEmail(data = {}, contactEmail = '') {
    const brand = brands.brandBySlug(data.brand);
    if (!brand) return null;
    const name = text(`${data.first_name ?? ''} ${data.last_name ?? ''}`.replace(/\s+/g, ' '), 160);
    const email = emailConfig.validEmail(data.email);
    const store = contactEmail || brand.sender.email;
    // SendGrid rejects a repeated address.
    const everyone = email && email.toLowerCase() !== store.toLowerCase() ? [email, store] : [store];
    const intro = `Thanks for contacting ${brand.name}! Here is a copy of your message. To add anything, just reply all to this email.`;
    const rows = [
        ['Name', name],
        ['Email', text(data.email, 254)],
        ['Phone', text(data.phone, 60)],
        ['Preferred contact', text(data.preferred_contact, 40)],
        ['Message', text(data.message, 5000)],
        ['Heard about us from', text(data.heard_from, 80)],
    ].filter(([, value]) => value);
    return {
        to: everyone,
        from: emailConfig.buildFrom(brand.name),
        // Both, so a plain Reply from either side also reaches the other.
        replyToList: everyone.map(address => ({ email: address })),
        subject: `${brand.name} inquiry${name ? ` from ${name}` : ''}`,
        text: [intro, ...rows.map(([label, value]) => `${label}: ${value}`)].join('\n\n'),
        html: `<p>${escapeHtml(intro)}</p>${rows.map(([label, value]) =>
            `<p><strong>${label}</strong><br>${escapeHtml(value).replace(/\r?\n/g, '<br>')}</p>`).join('')}`,
        categories: ['brand-inquiry'],
    };
}

export default {
    async formSubmitted(event) {
        const brand = brands.brandBySlug(event.data?.brand);
        if (!brand) return;
        if (!process.env.SENDGRID_API_KEY) throw new Error('[brand-inquiry] SendGrid is not configured; the inquiry is saved in Netlify Forms');
        sgMail.setApiKey(process.env.SENDGRID_API_KEY);
        try {
            const { contactEmail } = await emailConfig.fetchStoreEmailSettings(brand.storeId);
            const message = inquiryEmail(event.data, contactEmail);
            try {
                await sgMail.send(message);
            } catch (error) {
                // A mistyped visitor address makes SendGrid refuse the whole email; the store still needs it.
                if (error.code !== 400 || message.to.length < 2) throw error;
                await sgMail.send({ ...message, to: message.to.slice(-1), replyToList: message.replyToList.slice(-1) });
            }
        } catch (error) {
            // Log the reason only; the submission holds personal details.
            throw new Error(`[brand-inquiry] Email not sent (${error.code || error.message}); the inquiry is saved in Netlify Forms`);
        }
    },
};

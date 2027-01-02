// FILE: netlify/functions/send-daily-digest.js
// Scheduled function: emails what was said in their plans to everyone whose notification setting is
// Digest. Runs daily at 9 AM UTC (netlify.toml). The work is in utils/daily-digest.mjs.
const sgMail = require('@sendgrid/mail');
const { DEFAULT_FROM } = require('./utils/email-config');
const { messageText } = require('./utils/message-text');
const { loadPlanGuests } = require('./utils/plan-guests-loader');

exports.handler = async (event) => {
    try {
        sgMail.setApiKey(process.env.SENDGRID_API_KEY);
        const { connectReplies } = await import('./utils/reply-address.mjs');
        connectReplies(event);
        const { connectTexts } = await import('./utils/phone-texts.mjs');
        connectTexts(event);
        const { sendDailyDigests } = await import('./utils/daily-digest.mjs');
        const result = await sendDailyDigests({
            guests: await loadPlanGuests(event), messageText,
            send: message => sgMail.send({ from: DEFAULT_FROM, ...message }),
            baseUrl: process.env.SITE_URL || process.env.URL
        });
        console.log(`[daily-digest] Sent ${result.sent} of ${result.users} digests; ${result.failed} failed.`);
        return { statusCode: 200, body: JSON.stringify(result) };
    } catch (error) {
        console.error('[daily-digest] Fatal error:', error);
        return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
    }
};

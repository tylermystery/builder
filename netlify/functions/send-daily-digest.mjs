// Scheduled function: emails people the chats in their plans that they weren't told about right away.
// Runs daily at 9 AM UTC (netlify.toml); the weekly digest goes out with Monday's. The work is in
// utils/daily-digest.mjs. In this format it can reach the database, which says what guests may see.
import sgMail from '@sendgrid/mail';
import emailConfig from './utils/email-config.js';
import messageTexts from './utils/message-text.js';
import * as guests from './utils/plan-guests.mjs';
import { sendDailyDigests } from './utils/daily-digest.mjs';

export default async () => {
    if (!process.env.SENDGRID_API_KEY || !process.env.AIRTABLE_PAT) return;
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
    const result = await sendDailyDigests({
        guests, messageText: messageTexts.messageText,
        send: message => sgMail.send({ from: emailConfig.DEFAULT_FROM, ...message }),
        baseUrl: process.env.SITE_URL || process.env.URL
    });
    console.log(`[daily-digest] Sent ${result.sent} of ${result.users} digests; ${result.failed} failed.`);
};

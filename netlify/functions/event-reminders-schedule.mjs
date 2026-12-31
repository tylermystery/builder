// Emails reminders before events (utils/event-reminders.mjs): from 9 or 10 in the morning in California.
// Scheduled functions stop after 30 seconds, so it runs several times; what was sent isn't sent again.
import { getDatabase } from '@netlify/database';
import { runReminders } from './utils/event-reminders.mjs';

export default async () => {
    if (!process.env.SENDGRID_API_KEY || !process.env.AIRTABLE_PAT || !process.env.JWT_SECRET) return;
    const { sent, failed } = await runReminders({ pool: getDatabase().pool, deadline: Date.now() + 18000 });
    if (sent || failed) console.log(`[event-reminders] Sent ${sent}, failed ${failed}.`);
};

export const config = { schedule: '*/10 17-19 * * *' };

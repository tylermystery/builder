// Reminds people about an hour before a task with a time is due (utils/task-reminders.mjs). Most runs find
// nothing and end after one small query. Scheduled functions stop after 30 seconds; the next run goes on.
import { getDatabase } from '@netlify/database';
import { runTaskReminders } from './utils/task-reminders.mjs';

export default async () => {
    if (!process.env.SENDGRID_API_KEY || !process.env.AIRTABLE_PAT || !process.env.JWT_SECRET) return;
    const { sent, failed } = await runTaskReminders({ pool: getDatabase().pool, deadline: Date.now() + 18000 });
    if (sent || failed) console.log(`[task-reminders] Sent ${sent}, failed ${failed}.`);
};

export const config = { schedule: '*/10 * * * *' };

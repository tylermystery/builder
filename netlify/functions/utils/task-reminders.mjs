// Reminds the people on a task about an hour before it is due, when its date has a time (task-due-times.mjs).
//
// Everyone gets it once for a moment it is due: that is noted for the person before sending (task_reminders_sent),
// so two runs at once can't both send it, and taken back when sending fails, so the next run tries again. A new
// date or time is reminded of again. By email, or by text for those who get chats as texts and also agreed to
// these (notification-settings.mjs). Nobody who finished it, left, or turned notifications off is reminded.
import { dueMoment, dueOf, timeWords } from '../../../utils/dueTime.mjs';
import { pacificDay } from '../../../utils/eventEnd.mjs';
import { notificationRecords, readSettings, taskReminders } from './notification-settings.mjs';
import { linksAllowed, maskLinks, plain, planUrl, textReminder, textedPeople, textsReady } from './phone-texts.mjs';
import { readPlanRole, readSharedIds } from './plan-guests.mjs';
import { saveTaskDueTime } from './task-due-times.mjs';
import { listRecords } from './task-plan-access.mjs';

const LEAD_MS = 60 * 60 * 1000;
const KEPT = '30 days';
const DONE = ['completed', 'archived'];
const isId = id => /^rec[A-Za-z0-9]{10,20}$/.test(id || '');

async function byIds(table, ids, fields) {
    const wanted = [...new Set(ids)].filter(isId), found = [];
    for (let start = 0; start < wanted.length; start += 50) {
        found.push(...await listRecords(table, `OR(${wanted.slice(start, start + 50).map(id => `RECORD_ID()='${id}'`).join(',')})`, fields));
    }
    return new Map(found.map(record => [record.id, record]));
}

/** Who may still be told about a task: whoever is on it and sees it in the plan. */
async function mayTell(userId, plan, taskId, pool) {
    const role = await readPlanRole({ id: userId, isOwner: false }, plan, { pool });
    return ['owner', 'editor', 'open'].includes(role) || (await readSharedIds(plan.id, pool)).has(taskId);
}

const short = (value, most) => { const text = plain(value).replace(/\s+/g, ' ').trim(); return text.length > most ? `${text.slice(0, most - 3).trimEnd()}...` : text; };
export function reminderText({ task, plan, time, links }) {
    const say = (value, most) => short(maskLinks(value, links), most);
    return [`WTFun reminder: "${say(task.fields.Name || 'Your task', 80)}" is due today at ${time} (Pacific).`, `Plan: ${say(plan.fields.Name || 'Your plan', 40)}`,
        `This is only a reminder, so please don't answer it.${links ? ` ${planUrl(plan.id)}&chat=tasks` : ''}`].join('\n');
}

const live = {
    load: byIds, mayTell, settings: readSettings, texted: textedPeople, ready: textsReady, links: linksAllowed, text: textReminder,
    email: async details => (await import('./task-reminder-email.mjs')).sendTaskReminder(details), records: notificationRecords
};

/** Send what is due within the hour. Stops at the deadline; the next run goes on from there. */
export async function runTaskReminders({ pool, deadline, now = new Date(), ...overrides }) {
    const on = { ...live, ...overrides };
    const counts = { sent: 0, failed: 0 };
    const isSoon = ({ date, time }) => { const at = date && time ? dueMoment(date, time) : 0; return at > now && at - now <= LEAD_MS; };
    const days = [...new Set([pacificDay(now), pacificDay(new Date(now.getTime() + LEAD_MS))])];
    const { rows } = await pool.query('SELECT task_id, due_date, due_time FROM task_due_times WHERE due_date = ANY($1::text[])', [days]);
    const soon = rows.filter(row => isSoon({ date: row.due_date, time: row.due_time }));
    if (!soon.length) return counts;

    const tasks = await on.load('Tasks', soon.map(row => row.task_id), ['Name', 'Status', 'DueDate', 'Priority', 'ProjectId', 'Assignee']);
    const due = [];
    for (const row of soon) {
        const record = tasks.get(row.task_id);
        const task = record && { ...record, fields: { ...record.fields, DueTime: row.due_time } };
        if (!task || DONE.includes(task.fields.Status) || !task.fields.Assignee?.length) continue;
        // The date may have been changed without this table knowing.
        if (dueOf(task).date !== row.due_date) await saveTaskDueTime(pool, task.id, task);
        if (isSoon(dueOf(task))) due.push(task);
    }
    if (!due.length) return counts;
    const [plans, users] = [await on.load('Sessions', due.map(task => task.fields.ProjectId?.[0]), ['Name', 'Collaborators', 'Stores', 'Archived', 'Items with Variations']),
        await on.load('Users', due.flatMap(task => task.fields.Assignee), ['Name', 'Email', 'NotificationFrequency'])];
    const texts = await on.texted([...users.keys()]);

    for (const task of due) {
        const plan = plans.get(task.fields.ProjectId?.[0]);
        if (!plan || plan.fields.Archived) continue;
        const people = task.fields.Assignee.map(id => users.get(id)).filter(Boolean);
        const settings = await on.settings({ planId: plan.id, storeId: plan.fields.Stores?.[0], userIds: people.map(user => user.id) }, on.records);
        const { date, time } = dueOf(task);
        const at = dueMoment(date, time).toISOString();
        for (const user of people) {
            if (Date.now() >= deadline) return counts;
            const choice = settings.choice(user, { texts: texts.has(user.id) });
            const wants = taskReminders(settings.people.get(user.id), choice);
            const byText = texts.has(user.id) && wants.text && choice.by !== 'email';
            const byEmail = Boolean(user.fields.Email) && (!byText || choice.by === 'both');
            if (!wants.on || (!byText && !byEmail)) continue;
            const note = [task.id, user.id, at];
            let noted = false;
            try {
                if (!await on.mayTell(user.id, plan, task.id, pool)) continue;
                noted = (await pool.query('INSERT INTO task_reminders_sent (task_id, user_id, due_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING task_id', note)).rows.length > 0;
                if (!noted) continue;
                let told = false;
                if (byText) {
                    const [service, links] = [await on.ready(), await on.links()];
                    told = Boolean(service) && await on.text(user.id, reminderText({ task, plan, time: timeWords(date, time, { zone: false }), links }), { service });
                }
                // An email instead when the text couldn't go out.
                if (byEmail || (!told && user.fields.Email)) { await on.email({ task, plan, user, date, time }); told = true; }
                if (!told) throw new Error('Could not be texted');
                counts.sent += 1;
            } catch (error) {
                counts.failed += 1;
                if (noted) await pool.query('DELETE FROM task_reminders_sent WHERE task_id = $1 AND user_id = $2 AND due_at = $3', note).catch(() => {});
                console.error('[task-reminders] Not sent.', { taskId: task.id, name: error?.name, status: error?.status || error?.code });
            }
        }
    }
    if (counts.sent) await pool.query(`DELETE FROM task_reminders_sent WHERE due_at < now() - interval '${KEPT}'`).catch(() => {});
    return counts;
}

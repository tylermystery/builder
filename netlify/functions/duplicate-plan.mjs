// Duplicate a plan.
//
// GET  /api/duplicate-plan?planId=...
//   -> what there is to bring along: people, tasks, dates, linked packages
// POST /api/duplicate-plan { planId, operationId, name, tasks, dates, reactions, share, notify }
//   -> makes the copy. Whoever duplicates the plan owns the copy; the people it is shared
//      with keep the access level they have on the original (viewers stay viewers).
import { createHash } from 'node:crypto';
import { getDatabase } from '@netlify/database';
import roster from './utils/plan-email-invites.mjs';
import { airtable, listRecords } from './utils/task-plan-access.mjs';
import { applyTaskItemLink, readTaskItemLinks, saveTaskItemLink } from './utils/task-item-links.mjs';
import { canLinkPlans, readRecords } from './utils/plan-packages.mjs';
import { sharedPackageLinks } from './utils/shared-package-links.mjs';
import { addGuests, readGuestIds } from './utils/plan-guests.mjs';
import { uuid } from './utils/plan-replay.mjs';
import { readHistoryAccess, withPlanHistory } from './plan-write.mjs';
import { applyTaskDueTime, readTaskDueTimes, saveTaskDueTime } from './utils/task-due-times.mjs';
import { activeTasks, duplicatePlanData, duplicateTaskFields, hasPlanDates, planPeople } from './utils/plan-duplicate-data.mjs';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const MAX_NAME = 200;

async function listForPlan(table, planId) {
    // The linked-plan formula often matches nothing (it compares display names), so fall
    // back to every record, filtered here, the same way moving an item does.
    const mine = records => records.filter(record => record.fields?.ProjectId?.includes(planId));
    const records = mine(await listRecords(table, `FIND('${planId}', ARRAYJOIN({ProjectId}))`, []));
    return records.length ? records : mine(await listRecords(table, null, []));
}

async function readUsers(ids, load) {
    const users = new Map();
    for (let start = 0; start < ids.length; start += 40) {
        const query = new URLSearchParams({ filterByFormula: `OR(${ids.slice(start, start + 40).map(id => `RECORD_ID()='${id}'`).join(',')})` });
        for (const field of ['Name', 'Email', 'NotificationFrequency']) query.append('fields[]', field);
        for (const user of (await load(`Users?${query}`))?.records || []) users.set(user.id, user.fields || {});
    }
    return users;
}

async function createInBatches(table, rows, load) {
    const created = [];
    for (let start = 0; start < rows.length; start += 10) {
        const page = await load(table, { method: 'POST', body: JSON.stringify({ records: rows.slice(start, start + 10).map(fields => ({ fields })) }) });
        created.push(...page.records);
    }
    return created;
}

// Everyone is added in one write, after the guests are recorded: without a guest
// record, someone on the plan counts as an editor.
async function shareCopy(copy, data, actor, people, names, load, pool) {
    await addGuests(copy.id, people.filter(person => person.role === 'viewer').map(person => person.id), pool);
    const shared = { ...data, userProfiles: { ...data.userProfiles, ...Object.fromEntries(people.map(person => [person.id, names.get(person.id)])) } };
    await load(`Sessions/${copy.id}`, { method: 'PATCH', body: JSON.stringify({ fields: {
        Collaborators: [actor.id, ...people.map(person => person.id)],
        'Items with Variations': JSON.stringify(shared, null, 2)
    } }) });
}

async function copyTasks(tasks, copyId, options, pool, load) {
    const prepared = tasks.map(task => duplicateTaskFields(task, copyId, options));
    const created = [];
    try {
        for (let start = 0; start < prepared.length; start += 10) {
            const page = await createInBatches('Tasks', prepared.slice(start, start + 10).map(({ fields }) => fields), load);
            created.push(...page);
        }
        const newIds = new Map(tasks.map((task, index) => [task.id, created[index].id]));
        const parents = tasks.filter(task => newIds.has(task.fields?.ParentTask?.[0]))
            .map(task => ({ id: newIds.get(task.id), fields: { ParentTask: [newIds.get(task.fields.ParentTask[0])] } }));
        for (let start = 0; start < parents.length; start += 10) {
            await load('Tasks', { method: 'PATCH', body: JSON.stringify({ records: parents.slice(start, start + 10) }) });
        }
        for (const [index, { planOnlyItemId, fields, dueTime }] of prepared.entries()) {
            if (planOnlyItemId) await saveTaskItemLink(pool, created[index].id, planOnlyItemId);
            if (dueTime) await saveTaskDueTime(pool, created[index].id, { fields: { ...fields, DueTime: dueTime } });
        }
        return { created: created.length, complete: true };
    } catch (error) {
        console.error('duplicate-plan tasks failed:', error?.message || error);
        return { created: created.length, complete: false };
    }
}

async function copyPackages(planId, copyId, actor, pool, load) {
    const { rows } = await pool.query('SELECT child_plan_id, status, counts FROM plan_package_links WHERE parent_plan_id = $1 ORDER BY created_at, id', [planId]);
    if (!rows.length) return 0;
    const plans = await readRecords('Sessions', rows.map(row => row.child_plan_id), load);
    let skipped = 0;
    for (const { child_plan_id: childId, status, counts } of rows) {
        // The same rule as linking one by hand: a package this person can't link isn't linked for them.
        if (!plans.has(childId) || !await canLinkPlans([plans.get(childId)], actor, pool, load)) { skipped += 1; continue; }
        await pool.query(`INSERT INTO plan_package_links (parent_plan_id, child_plan_id, status, counts, status_at) VALUES ($1, $2, $3, $4, now())
            ON CONFLICT (parent_plan_id, child_plan_id) DO NOTHING`, [copyId, childId, status || 'confirmed', counts !== false]);
    }
    return skipped;
}

export async function sendCopyEmails({ copyId, name, storeId, actor, recipients }) {
    const [{ default: sgMail }, { default: emailConfig }, { default: checkoutEmails }] = await Promise.all([
        import('@sendgrid/mail'), import('./utils/email-config.js'), import('./utils/checkout-emails.js')]);
    const { escapeHtml } = checkoutEmails;
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
    const from = emailConfig.buildFrom(await emailConfig.fetchStoreName(storeId));
    const url = new URL('/', process.env.SITE_URL || process.env.URL);
    url.searchParams.set('session', copyId);
    url.searchParams.set('view', 'present');
    const sender = actor.name || 'A collaborator';
    const results = await Promise.allSettled(recipients.map(({ email, name: recipient, role }) => {
        const access = role === 'viewer' ? 'You can view it, comment and react.' : 'You can edit it, comment and react.';
        return sgMail.send({
            to: email, from,
            subject: `${sender} shared a new plan with you: "${name}"`.replace(/[\r\n]+/g, ' '),
            text: `Hi ${recipient},\n\n${sender} made a new plan, "${name}", from one you work on together, and added you to it. ${access}\n\nOpen the plan: ${url.href}`,
            html: `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #444; font-size: 16px; line-height: 1.5;">
                <p>Hi ${escapeHtml(recipient)},</p>
                <p><strong>${escapeHtml(sender)}</strong> made a new plan, <strong>"${escapeHtml(name)}"</strong>, from one you work on together, and added you to it. ${access}</p>
                <p style="margin: 28px 0;"><a href="${escapeHtml(url.href)}" style="display: inline-block; padding: 12px 28px; background: #5835a3; color: white; text-decoration: none; border-radius: 8px; font-weight: 600;">Open the plan</a></p>
            </div>`
        });
    }));
    return results.filter(result => result.status === 'fulfilled').length;
}

export function createDuplicatePlanHandler({ getPool = () => getDatabase().pool, authenticate = roster.getActor, readAccess = readHistoryAccess,
    load = airtable, listPlanRecords = listForPlan, sendEmails = sendCopyEmails, recordHistory = withPlanHistory, packageLinks = null } = {}) {
    async function notifyPeople(people, users, details) {
        const reachable = people.filter(person => users.get(person.id)?.Email);
        // People who turned email off in their account stay in control of that.
        const recipients = reachable.filter(person => users.get(person.id).NotificationFrequency !== 'None')
            .map(person => ({ email: users.get(person.id).Email, name: users.get(person.id).Name || 'there', role: person.role }));
        const emailed = recipients.length ? await sendEmails({ ...details, recipients }).catch(error => {
            console.error('duplicate-plan email failed:', error?.message || error);
            return 0;
        }) : 0;
        return { emailed, emailFailed: recipients.length - emailed, emailOff: people.length - recipients.length };
    }

    return async request => {
        if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        const actor = authenticate(request);
        if (!actor) return json(401, { error: 'Sign in to duplicate plans.' });
        const listing = request.method === 'GET';
        const input = listing ? Object.fromEntries(new URL(request.url).searchParams) : await request.json().catch(() => null);
        const { planId, operationId } = input || {};
        const name = typeof input?.name === 'string' ? input.name.trim() : '';
        if (!roster.isRecordId(planId)) return json(400, { error: 'Select a saved plan.' });
        if (!listing && (!uuid.test(operationId || '') || !name || name.length > MAX_NAME)) {
            return json(400, { error: `Give the new plan a name of up to ${MAX_NAME} characters.` });
        }

        let copyId = null;
        let started = false;
        let pool;
        try {
            const access = await readAccess(actor, planId);
            if (!access) return json(404, { error: 'This plan is no longer available.' });
            const { plan } = access;
            pool = getPool();
            const permissions = [...await listPlanRecords('Collaborator_Permissions', planId),
                ...(await readGuestIds(planId, pool)).map(userId => ({ fields: { ProjectId: [planId], UserId: [userId], Role: 'Viewer' } }))];
            const viewer = !access.owner && permissions.some(row => row.fields?.UserId?.includes(actor.id) && String(row.fields.Role).toLowerCase() === 'viewer');
            if (!access.editor || viewer) return json(403, { error: 'Only owners and editors can duplicate this plan.' });
            let data;
            try { data = JSON.parse(plan.fields?.['Items with Variations'] || '{}') || {}; }
            catch { return json(409, { error: 'This plan could not be read, so it was not duplicated.' }); }
            const people = planPeople(plan, data, permissions, actor.id);
            await packageLinks?.sync(pool); // links made in other releases

            if (listing) {
                const [users, tasks, packages, invites] = await Promise.all([
                    readUsers(people.map(person => person.id), load), listPlanRecords('Tasks', planId),
                    pool.query('SELECT count(*)::int AS count FROM plan_package_links WHERE parent_plan_id = $1', [planId]),
                    pool.query('SELECT count(*)::int AS count FROM plan_email_invites WHERE session_id = $1 AND joined_user_id IS NULL AND expires_at > now()', [planId])
                ]);
                return json(200, {
                    name: plan.fields?.Name || '',
                    people: people.filter(person => users.has(person.id))
                        .map(person => ({ name: users.get(person.id).Name || data.userProfiles?.[person.id] || 'Collaborator', role: person.role })),
                    tasks: activeTasks(tasks).length,
                    hasDates: Boolean(plan.fields?.Date) || hasPlanDates(data) || activeTasks(tasks).some(task => task.fields?.DueDate),
                    packages: packages.rows[0].count,
                    pendingInvites: invites.rows[0].count
                });
            }

            const options = { dates: input.dates === true, reactions: input.reactions === true };
            const share = input.share === true && people.length > 0;
            // One copy per request, however often it is retried.
            const fingerprint = createHash('sha256').update(JSON.stringify(['duplicate-plan', actor.id, planId, name, options, input.tasks === true, share, input.notify === true])).digest('hex');
            const claimed = await pool.query(`INSERT INTO plan_replay_operations (id, fingerprint, plan_ids, outcome) VALUES ($1, $2, '{}', 'pending')
                ON CONFLICT (id) DO NOTHING RETURNING id`, [operationId, fingerprint]);
            if (!claimed.rows.length) {
                const prior = (await pool.query('SELECT fingerprint, outcome, response_body FROM plan_replay_operations WHERE id = $1', [operationId])).rows[0];
                if (prior?.fingerprint === fingerprint && prior.outcome === 'committed') return json(200, prior.response_body);
                return json(409, { error: 'This copy may already have been made. Check your plans list before trying again.' });
            }
            started = true;

            // Everything is read before anything is created.
            const users = share ? await readUsers(people.map(person => person.id), load) : new Map();
            const joining = share ? people.filter(person => users.has(person.id)) : [];
            const names = new Map(joining.map(person => [person.id, users.get(person.id).Name || data.userProfiles?.[person.id] || 'Collaborator']));
            let tasks = input.tasks === true ? activeTasks(await listPlanRecords('Tasks', planId)) : [];
            const itemLinks = await readTaskItemLinks(pool, tasks.map(task => task.id));
            const dueTimes = await readTaskDueTimes(pool, tasks.map(task => task.id));
            tasks = tasks.map(task => applyTaskDueTime(applyTaskItemLink(task, itemLinks.get(task.id)), dueTimes.get(task.id)));

            const copyData = duplicatePlanData(data, { name, actor, ...options });
            const fields = { Name: name, 'Items with Variations': JSON.stringify(copyData, null, 2), Collaborators: [actor.id] };
            for (const key of ['Guest Count', 'Goals', 'Stores']) if (plan.fields?.[key] != null) fields[key] = plan.fields[key];
            if (options.dates && plan.fields?.Date) fields.Date = plan.fields.Date;
            let copy;
            try {
                [copy] = await createInBatches('Sessions', [fields], load);
            } catch (error) {
                console.error('duplicate-plan create failed:', error?.message || error);
                // Without a clear refusal the copy may exist, so the claim stays and a retry can't make a second one.
                if (!(error?.status >= 400 && error.status < 500)) return json(502, { error: 'The copy could not be confirmed. Check your plans list before trying again.' });
                await pool.query('DELETE FROM plan_replay_operations WHERE id = $1', [operationId]);
                return json(502, { error: 'The plan could not be duplicated. Nothing was created. Please try again.' });
            }
            copyId = copy.id;

            // The copy exists. Anything below that fails is reported, not undone.
            const warnings = [];
            let shared = [];
            if (joining.length) {
                try {
                    await shareCopy(copy, copyData, actor, joining, names, load, pool);
                    shared = joining;
                } catch (error) {
                    console.error('duplicate-plan sharing failed:', error?.message || error);
                    warnings.push('Your collaborators may not have been added, so nobody was emailed. Check the new plan and invite anyone missing.');
                }
            }
            const members = new Set([actor.id, ...shared.map(person => person.id)]);
            const copiedTasks = tasks.length ? await copyTasks(tasks, copyId, { dates: options.dates, members }, pool, load) : { created: 0, complete: true };
            if (!copiedTasks.complete) warnings.push(`Not every task could be copied in full (${copiedTasks.created} of ${tasks.length} were created). Check the tasks in the new plan.`);
            const skippedPackages = await copyPackages(planId, copyId, actor, pool, load).catch(error => {
                console.error('duplicate-plan packages failed:', error?.message || error);
                return -1;
            });
            await packageLinks?.sync(pool);
            if (skippedPackages) warnings.push(skippedPackages < 0 ? 'Linked packages could not be copied. Add them again from the new plan.'
                : `${skippedPackages} linked package${skippedPackages === 1 ? ' was' : 's were'} left out because you can’t link ${skippedPackages === 1 ? 'it' : 'them'} yourself.`);
            await recordHistory(pool, copy, async () => {}).catch(error => console.error('duplicate-plan history failed:', error?.message || error));
            const emails = input.notify === true && shared.length
                ? await notifyPeople(shared, users, { copyId, name, storeId: plan.fields?.Stores?.[0], actor })
                : { emailed: 0, emailFailed: 0, emailOff: 0 };

            const result = { id: copyId, name, shared: shared.length, tasks: copiedTasks.created, ...emails, warnings };
            await pool.query("UPDATE plan_replay_operations SET outcome = 'committed', plan_ids = $2, response_status = 200, response_body = $3 WHERE id = $1",
                [operationId, [copyId], JSON.stringify(result)]).catch(error => console.error('duplicate-plan record failed:', error?.message || error));
            return json(200, result);
        } catch (error) {
            console.error('duplicate-plan failed:', error?.message || error);
            if (started && !copyId) await pool.query('DELETE FROM plan_replay_operations WHERE id = $1', [operationId]).catch(() => {});
            if (copyId) return json(502, { error: 'The copy was made, but something went wrong finishing it. Check your plans list.' });
            return json(502, { error: 'Duplicating plans is temporarily unavailable. Please try again.' });
        }
    };
}

export default createDuplicatePlanHandler({ packageLinks: sharedPackageLinks });
export const config = { path: '/api/duplicate-plan' };

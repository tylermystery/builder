// Gathers someone's calendar entries (utils/calendarEntries.mjs) from everything they are part of.
// Used by the page (my-calendar.mjs) and the subscription (calendar-feed.mjs), and made so that another
// way of sending them, such as writing to Google directly, can use it too.
//
// Access: a plan counts when they are on it and haven't left it. Tasks of a plan they work on all count;
// where they are a guest only those shared with guests do, also when one is assigned to them.
import { planPage } from './event-ticket-orders.mjs';
import { planEventData } from './plan-event.mjs';
import { ITEMS_TABLE } from './airtable-query.mjs';
import { airtable } from './event-answers.mjs';
import { openPool, readPlanRole, readSharedIds } from './plan-guests.mjs';
import { planRsvps, listAnswers, withTicketHolders } from './shared-plan-rsvps.mjs';
import { sharedRecords } from './shared-record.mjs';
import { dueOf, minutesInto } from '../../../utils/dueTime.mjs';
import { applyTaskDueTime, readTaskDueTimes } from './task-due-times.mjs';
import { addDays, dayOf, eventTimes } from '../../../utils/calendarEntries.mjs';
import { isFinishedEvent, pacificDay } from '../../../utils/eventEnd.mjs';

const TASK_FIELDS = ['Name', 'Status', 'DueDate', 'Priority', 'ProjectId', 'Assignee'];
const PLAN_FIELDS = ['Name', 'Date', 'Stores', 'Collaborators', 'Archived', 'LinkedItem', 'Items with Variations'];
const EVENT_FIELDS = ['Name', 'Status', 'Item Type', 'Date', 'Time', 'Start_time', 'End_time', 'Duration', 'Stores', 'LinkedSession', 'RSVPs', 'RSVPMaybe', 'RSVPNo'];
const DONE = ['completed', 'archived'];
const RSVPS_BACK = 60; // days; older plans' answers aren't looked up
const AT_ONCE = 8;
const ids = value => (Array.isArray(value) ? value : []);
const hasLeft = (plan, userId) => { try { return ids(JSON.parse(plan.fields?.['Items with Variations'] || '{}')?.leftCollaborators).includes(userId); } catch { return false; } };

async function list(table, formula, fields) {
    const query = new URLSearchParams(formula ? { filterByFormula: formula } : {});
    fields.forEach(field => query.append('fields[]', field));
    const records = [];
    let offset;
    do {
        if (offset) query.set('offset', offset);
        const page = await airtable(`${table}?${query}`);
        if (!Array.isArray(page?.records)) throw new Error('The calendar could not be read');
        records.push(...page.records);
        offset = page.offset;
    } while (offset);
    return records;
}

async function inBatches(items, work) {
    const results = [];
    for (let start = 0; start < items.length; start += AT_ONCE) results.push(...await Promise.all(items.slice(start, start + AT_ONCE).map(work)));
    return results;
}

// Ids are checked before they get here (isRecordId), so they can't change a formula.
export const sources = {
    plans: userId => list('Sessions', `AND(FIND('${userId}', ARRAYJOIN({Collaborators})), NOT({Archived}))`, PLAN_FIELDS),
    plansById: wanted => list('Sessions', `AND(NOT({Archived}), OR(${wanted.map(id => `RECORD_ID()='${id}'`).join(',')}))`, PLAN_FIELDS),
    tasks: (userId, others) => list('Tasks', others ? `OR(FIND('${userId}', ARRAYJOIN({Assignee})), AND({Status}!='completed', {Status}!='archived'), {DueDate})` : `FIND('${userId}', ARRAYJOIN({Assignee}))`, TASK_FIELDS),
    dueTimes: async taskIds => readTaskDueTimes(await openPool(), taskIds),
    events: () => list(ITEMS_TABLE, "{Item Type}='Event'", EVENT_FIELDS),
    stores: () => list('Stores', null, ['Name']),
    role: (userId, plan) => readPlanRole({ id: userId, isOwner: false }, plan),
    shared: planId => readSharedIds(planId),
    rsvp: planId => planRsvps({ getPool: openPool }).read(planId),
    orders: async plan => (planPage(plan)?.tickets ? (await sharedRecords('event-tickets').read(plan.id))?.orders || [] : [])
};

/**
 * Everything that could be on someone's calendar; the page's switches are applied afterwards (isShown).
 * Other people's tasks and stores' public events are only looked up when they are switched on.
 * @returns {Promise<{ entries: object[], plans: {id, name, storeId}[], stores: {id, name}[] }>}
 */
export async function gatherCalendar(userId, prefs, { read = sources, now = new Date() } = {}) {
    const [found, tasks, events, storeRows] = await Promise.all([read.plans(userId), read.tasks(userId, prefs.others), read.events(), read.stores()]);
    const storeNames = new Map(storeRows.map(({ id, fields }) => [id, fields?.Name || 'Unnamed store']));
    const plans = new Map(found.filter(plan => ids(plan.fields?.Collaborators).includes(userId) && !hasLeft(plan, userId)).map(plan => [plan.id, plan]));
    const isMine = task => ids(task.fields?.Assignee).includes(userId);
    // Someone can be given a task on a store's plan without being listed on it. Their role decides, below.
    const elsewhere = [...new Set(tasks.filter(isMine).flatMap(task => ids(task.fields?.ProjectId)))].filter(id => !plans.has(id)).slice(0, 50);
    const extra = elsewhere.length ? (await read.plansById(elsewhere)).filter(plan => !hasLeft(plan, userId)) : [];
    const known = new Map([...plans, ...extra.map(plan => [plan.id, plan])]);

    const roles = new Map();
    const eventOf = new Map(); // a plan → the event it is published as
    for (const event of events) for (const id of ids(event.fields?.LinkedSession)) if (known.get(id)) eventOf.set(id, event);
    const dated = [...plans.values()].filter(plan => dayOf(planEventData(plan, 'https://whatthefun.wtf').date));
    const withTasks = new Set(tasks.flatMap(task => ids(task.fields?.ProjectId)).filter(id => known.has(id)));
    const needed = [...new Set([...withTasks, ...dated.map(plan => plan.id)])];
    await inBatches(needed, async id => roles.set(id, await read.role(userId, known.get(id))));
    const worksOn = id => ['owner', 'editor', 'open'].includes(roles.get(id));
    const shared = new Map(await inBatches([...withTasks].filter(id => plans.has(id) && !worksOn(id)), async id => [id, await read.shared(id)]));

    const about = plan => {
        const storeId = ids(plan.fields?.Stores)[0] || null;
        return { planId: plan.id, planName: plan.fields?.Name || 'Untitled plan', storeId, storeName: storeNames.get(storeId) || '' };
    };
    const entries = [];
    const dueTimes = await read.dueTimes(tasks.filter(task => task.fields?.DueDate && known.has(ids(task.fields.ProjectId)[0])).map(task => task.id));
    for (const saved of tasks) {
        const task = applyTaskDueTime(saved, dueTimes.get(saved.id));
        const plan = known.get(ids(task.fields?.ProjectId)[0]);
        const mine = isMine(task);
        if (!plan || (!mine && !prefs.others) || !(worksOn(plan.id) || shared.get(plan.id)?.has(task.id))) continue;
        const status = task.fields.Status || 'pending';
        const done = DONE.includes(status);
        const { date, time } = dueOf(task);
        if (done && !date) continue;
        entries.push({ kind: 'task', id: task.id, title: task.fields.Name || 'Untitled task', date, start: minutesInto(time), minutes: 0, ...about(plan), mine, done, status,
            priority: ['high', 'medium', 'low'].find(level => level === String(task.fields.Priority || '').toLowerCase()) || null, canEdit: worksOn(plan.id) });
    }

    const answerOn = event => (ids(event?.fields?.RSVPs).includes(userId) ? 'yes' : ids(event?.fields?.RSVPMaybe).includes(userId) ? 'maybe' : ids(event?.fields?.RSVPNo).includes(userId) ? 'no' : null);
    const recent = addDays(pacificDay(now), -RSVPS_BACK);
    const shownEvents = new Set();
    await inBatches(dated, async plan => {
        const details = planEventData(plan, 'https://whatthefun.wtf');
        const event = eventOf.get(plan.id);
        let answer = answerOn(event);
        if (!answer && details.date >= recent) {
            // An answer that can't be read only leaves out the answer, never the event.
            const [record, orders] = await Promise.all([read.rsvp(plan.id), read.orders(plan)]).catch(() => [null, []]);
            answer = withTicketHolders(listAnswers(record), orders).find(person => person.userId === userId)?.response || null;
        }
        const host = worksOn(plan.id);
        if (event) shownEvents.add(event.id);
        if (!host && answer === 'no') return;
        // planEventData makes up a length where there is none; here only a saved one counts.
        let saved = {};
        try { saved = JSON.parse(plan.fields['Items with Variations'] || '{}')?.eventDetails || {}; } catch { /* no times */ }
        entries.push({ kind: host ? 'event' : 'rsvp', id: plan.id, title: details.name, date: details.date, ...eventTimes({ start: details.time, end: saved.endTime, duration: saved.duration }), ...about(plan), where: details.location, answer });
    });
    for (const event of events) {
        const { fields } = event;
        const date = dayOf(fields.Date);
        if (!date || shownEvents.has(event.id)) continue;
        const answer = answerOn(event);
        const going = answer === 'yes' || answer === 'maybe';
        const isPublic = ['Available', 'Featured'].includes(fields.Status) && !isFinishedEvent(event, now) && fields.Name && !/^untitled\b/i.test(fields.Name);
        if (!going && (answer === 'no' || !prefs.publicStores.length || !isPublic)) continue;
        const storeId = ids(fields.Stores)[0] || null;
        entries.push({ kind: going ? 'rsvp' : 'store', id: event.id, itemId: event.id, title: fields.Name || 'Event', date, ...eventTimes({ start: fields.Start_time, end: fields.End_time, time: fields.Time, duration: fields.Duration }),
            planId: null, planName: '', storeId, storeIds: ids(fields.Stores), storeName: storeNames.get(storeId) || '', where: '', answer });
    }

    const usedPlans = new Set(entries.map(entry => entry.planId).filter(Boolean));
    const usedStores = new Set([...entries.filter(entry => entry.kind !== 'store').map(entry => entry.storeId), ...prefs.publicStores].filter(Boolean));
    return {
        entries, plans: [...known.values()].filter(plan => usedPlans.has(plan.id)).map(plan => { const { planId, planName, storeId } = about(plan); return { id: planId, name: planName, storeId }; }).sort((a, b) => a.name.localeCompare(b.name)),
        stores: [...storeNames].filter(([id]) => usedStores.has(id)).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
    };
}

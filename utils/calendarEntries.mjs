// Someone's calendar: their tasks, the dates of their plans, their RSVPs and stores' public events.
// The same rules decide what shows on the page and in the calendar they subscribe to, so they agree.
//
// An entry: { id, kind, title, date: 'YYYY-MM-DD'|null, start: minutes|null, minutes, planId, planName, storeId, … }
//   task   + { mine, done, status, priority, canEdit }
//   event  a plan they work on;  rsvp  one they are a guest of (both + { answer, where });  store  a public event
import { pacificDay } from './eventEnd.mjs';
import { minutesOf } from './itemTimes.mjs';
import { TASK_WORDS } from './statusWords.js';

export const ZONE = 'America/Los_Angeles'; // what times in plans mean, as for tickets and reminders
export const NO_STORE = 'none';
export const ALL_STORES = 'all';
export const DEFAULT_PREFS = { tasks: true, others: false, done: false, events: true, rsvps: true, publicStores: [], hiddenPlans: [], hiddenStores: [] };
const KEPT_BACK = 180, KEPT_AHEAD = 730; // days around today that a subscription has
const MOST_ENTRIES = 1500, MOST_HIDDEN = 500;
const DAY = 86400000;
const isId = value => typeof value === 'string' && /^rec[A-Za-z0-9]{10,20}$/.test(value);

/** Settings as they may be saved; anything unknown is dropped. */
export function cleanPrefs(value) {
    const given = value && typeof value === 'object' ? value : {};
    const ids = (list, extra) => [...new Set(Array.isArray(list) ? list.filter(id => isId(id) || id === extra) : [])].slice(0, MOST_HIDDEN);
    return {
        ...Object.fromEntries(['tasks', 'others', 'done', 'events', 'rsvps'].map(key => [key, typeof given[key] === 'boolean' ? given[key] : DEFAULT_PREFS[key]])),
        publicStores: ids(given.publicStores, ALL_STORES), hiddenPlans: ids(given.hiddenPlans), hiddenStores: ids(given.hiddenStores, NO_STORE)
    };
}

/** Whether the switches leave an entry showing. */
export function isShown(entry, prefs) {
    if (entry.kind === 'store') return prefs.publicStores.includes(ALL_STORES) || (entry.storeIds || []).some(id => prefs.publicStores.includes(id));
    if (entry.planId && prefs.hiddenPlans.includes(entry.planId)) return false;
    if (prefs.hiddenStores.includes(entry.storeId || NO_STORE)) return false;
    if (entry.kind === 'event') return prefs.events;
    if (entry.kind === 'rsvp') return prefs.rsvps;
    return prefs.tasks && (entry.mine || prefs.others) && (!entry.done || prefs.done);
}

export const dayOf = value => String(value || '').match(/^\d{4}-\d{2}-\d{2}/)?.[0] || null;
export const addDays = (day, count) => new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY).toISOString().slice(0, 10);

/** { start, minutes } of an event: minutes after midnight (null: all day) and how long. `time` may hold "5 - 8 pm". */
export function eventTimes({ start, end, time, duration }) {
    const parts = String(time || '').split(/\s*(?:-|–|—|\bto\b)\s*/i).filter(Boolean);
    const half = parts.at(-1)?.match(/[ap]\.?m\.?$/i)?.[0];
    const read = text => minutesOf(/[ap]\.?m/i.test(text || '') || !half || !text ? text : `${text} ${half}`);
    const from = minutesOf(start) ?? read(parts[0]);
    if (from === null) return { start: null, minutes: 0 };
    const hours = Number.parseFloat(duration);
    if (hours > 0) return { start: from, minutes: Math.round(Math.min(hours, 24 * 14) * 60) };
    const to = minutesOf(end) ?? (parts.length > 1 ? read(parts[1]) : null);
    return { start: from, minutes: to === null || to === from ? 120 : (to - from + 1440) % 1440 };
}

/** The last day an entry covers. */
export const lastDay = entry => (entry.start === null || entry.start === undefined ? entry.date : addDays(entry.date, Math.floor(Math.max(0, entry.start + entry.minutes - 1) / 1440)));

const zoneClock = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
/** A day and minutes after midnight in California, as a moment. */
export function momentOf(day, minutes) {
    const wanted = Date.parse(`${day}T00:00:00Z`) + minutes * 60000;
    let moment = wanted;
    for (let pass = 0; pass < 2; pass += 1) { // the second pass settles days when clocks change
        const part = Object.fromEntries(zoneClock.formatToParts(moment).map(({ type, value }) => [type, value]));
        moment += wanted - Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute);
    }
    return new Date(moment);
}

/** What a subscription holds: what is switched on and has a date, within about half a year back and two ahead. */
export function subscribedEntries(entries, prefs, now = new Date()) {
    const today = pacificDay(now);
    const [from, to] = [addDays(today, -KEPT_BACK), addDays(today, KEPT_AHEAD)];
    return entries.filter(entry => entry.date && entry.date <= to && (entry.date >= from || (entry.kind === 'task' && !entry.done)) && isShown(entry, prefs))
        .sort((a, b) => b.date.localeCompare(a.date)).slice(0, MOST_ENTRIES);
}

// ----- The calendar file (RFC 5545)

const text = value => String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n');
const stamp = date => date.toISOString().replace(/[-:]|\.\d{3}/g, '');
const encoder = new TextEncoder();
/** Lines are at most 75 bytes; longer ones go on after a space. Letters are never split. */
function fold(line) {
    let out = '', size = 0;
    for (const letter of line) {
        const bytes = encoder.encode(letter).length;
        if (size + bytes > 73) { out += '\r\n '; size = 1; }
        out += letter;
        size += bytes;
    }
    return out;
}

/** Where an entry opens. */
export function entryPath(entry) {
    if (entry.kind === 'store' || !entry.planId) return `/item/${entry.itemId}`;
    return `/?session=${entry.planId}${entry.kind === 'task' ? '&chat=tasks' : '&view=present'}`;
}
const ANSWERS = { yes: 'You’re going', maybe: 'You said maybe', no: 'You said no' };

function vevent(entry, { origin, now }) {
    const isTask = entry.kind === 'task';
    const asks = entry.kind === 'rsvp' && !entry.answer;
    const title = isTask ? `${entry.done ? '✓' : '☐'} ${entry.title}${entry.planName ? ` · ${entry.planName}` : ''}` : `${entry.title}${entry.answer === 'maybe' ? ' (maybe)' : asks ? ' (not answered)' : ''}`;
    const url = new URL(entryPath(entry), origin).href;
    const about = [
        isTask && [TASK_WORDS[entry.status] || (entry.done ? 'Archived' : 'To do'), entry.priority && `${entry.priority[0].toUpperCase()}${entry.priority.slice(1)} priority`].filter(Boolean).join(' · '),
        !isTask && (ANSWERS[entry.answer] || (asks ? 'You haven’t answered yet' : '')), entry.storeName, `Open: ${url}`
    ].filter(Boolean).join('\n');
    const allDay = entry.start === null || entry.start === undefined;
    const date = day => day.replaceAll('-', '');
    const begin = allDay ? null : momentOf(entry.date, entry.start);
    return [
        'BEGIN:VEVENT', `UID:${entry.kind}-${entry.id}@whatthefun.wtf`, `DTSTAMP:${stamp(now)}`,
        allDay ? `DTSTART;VALUE=DATE:${date(entry.date)}` : `DTSTART:${stamp(begin)}`,
        allDay ? `DTEND;VALUE=DATE:${date(addDays(entry.date, 1))}` : `DTEND:${stamp(new Date(begin.getTime() + entry.minutes * 60000))}`,
        `SUMMARY:${text(title)}`, `DESCRIPTION:${text(about)}`, ...(entry.where ? [`LOCATION:${text(entry.where)}`] : []), `URL:${url}`,
        // A task or an event someone hasn't said yes to doesn't make them look busy.
        `TRANSP:${!isTask && (entry.kind === 'event' || entry.answer === 'yes') ? 'OPAQUE' : 'TRANSPARENT'}`, `STATUS:${entry.answer === 'maybe' || asks ? 'TENTATIVE' : 'CONFIRMED'}`, 'END:VEVENT'
    ];
}

/** The whole calendar, for Google, Apple, Outlook and others to read. */
export function calendarFile(entries, { origin, now = new Date() }) {
    return [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//WhatTheFun//My calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:WhatTheFun', `X-WR-TIMEZONE:${ZONE}`,
        'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H', ...entries.flatMap(entry => vevent(entry, { origin, now })), 'END:VCALENDAR'
    ].map(fold).join('\r\n') + '\r\n';
}

// When a published event is over. It leaves store listings the day after it ends; its link, page,
// RSVPs and plan stay. Days change at midnight Pacific time, as they do for ticket sales.
// Shared by the browser and the server, so every list agrees.
const DAY = /^(\d{4})-(\d{2})-(\d{2})/;
const pacific = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });

/** What an event's record needs for this, where fields are asked for by name. */
export const EVENT_END_FIELDS = ['Item Type', 'Date', 'Time', 'Start_time', 'End_time', 'Duration'];

/** The date in Pacific time, as YYYY-MM-DD. */
export const pacificDay = (now = new Date()) => pacific.format(now);

/** The clock times in "7:00 PM" or "11am - 9 pm", in hours after midnight. Only ones with am or pm count. */
function clockTimes(text) {
    return [...String(text || '').matchAll(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/gi)]
        .map(([, hours, minutes, half]) => Number(hours) % 12 + Number(minutes || 0) / 60 + (half.toLowerCase() === 'pm' ? 12 : 0));
}

/** The last day it is on, or null without a date. A party that runs past midnight ends the next day. */
export function lastEventDay(fields) {
    const [, year, month, day] = DAY.exec(fields?.Date || '') || [];
    if (!day) return null;
    const range = clockTimes(fields.Time);
    const start = clockTimes(fields.Start_time)[0] ?? range[0];
    const length = Number.parseFloat(fields.Duration);
    let end = length > 0 ? (start ?? 0) + length : clockTimes(fields.End_time)[0] ?? range.at(-1);
    if (!(length > 0) && end < start) end += 24;
    const nights = end > 24 ? Math.ceil(end / 24) - 1 : 0; // ending at midnight is still that day
    return new Date(Date.UTC(year, month - 1, Number(day) + nights)).toISOString().slice(0, 10);
}

/** Whether the day it ends has passed. An event without a date never ends. */
export function hasEnded(fields, now = new Date()) {
    const last = lastEventDay(fields);
    return last !== null && last < pacificDay(now);
}

/** Whether stores leave this item out. Only events: a date on anything else doesn't say when it's over. */
export const isFinishedEvent = (record, now) => record?.fields?.['Item Type'] === 'Event' && hasEnded(record.fields, now);

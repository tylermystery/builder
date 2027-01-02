// The optional time a task is due, next to its date. A time is 'HH:MM' in California, like every time in
// plans; a date without one means some time that day. Used by the app and the server.
const ZONE = 'America/Los_Angeles';
const DONE = ['completed', 'archived'];
const clock = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const partsOf = moment => Object.fromEntries(clock.formatToParts(moment).map(({ type, value }) => [type, value]));

export const isDueTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** A day and minutes after midnight in California, as a moment. */
export function momentOf(day, after) {
    const wanted = Date.parse(`${day}T00:00:00Z`) + after * 60000;
    let moment = wanted;
    for (let pass = 0; pass < 2; pass += 1) { // the second pass settles days when clocks change
        const part = partsOf(moment);
        moment += wanted - Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute);
    }
    return new Date(moment);
}

/** { date, time } of a task, each null when it has none. A time only counts with a date. */
export function dueOf(task) {
    const date = String(task?.fields?.DueDate || '').match(/^\d{4}-\d{2}-\d{2}/)?.[0] || null;
    const time = date && isDueTime(task.fields.DueTime) ? task.fields.DueTime : null;
    return { date, time };
}
export const minutesInto = time => (isDueTime(time) ? minutes(time) : null);
export const dueMoment = (date, time) => momentOf(date, minutes(time));

/** "3 PM" or "3:30 PM"; with "PT" for someone whose own clock shows another time then. */
export function timeWords(date, time, { zone = true } = {}) {
    if (!isDueTime(time)) return '';
    const at = minutes(time), hour = Math.floor(at / 60);
    const said = `${hour % 12 || 12}${at % 60 ? `:${String(at % 60).padStart(2, '0')}` : ''} ${hour < 12 ? 'AM' : 'PM'}`;
    if (!zone || !date) return said;
    const moment = dueMoment(date, time);
    return moment.getHours() * 60 + moment.getMinutes() === at ? said : `${said} PT`;
}

const localDay = now => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
/** Whether it should have been done by now: after its time, or once its day is over. */
export function isLate(date, time, now = new Date()) {
    if (!date) return false;
    return isDueTime(time) ? dueMoment(date, time) < now : date < localDay(now);
}
export function isTaskLate(task, now = new Date()) {
    const { date, time } = dueOf(task);
    return !DONE.includes(task?.fields?.Status) && isLate(date, time, now);
}

/** "Jan 8" or "Jan 8, 3 PM", or '' without a date. */
export function dueWords(task) {
    const { date, time } = dueOf(task);
    if (!date) return '';
    const [y, m, d] = date.split('-').map(Number);
    const day = new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return time ? `${day}, ${timeWords(date, time)}` : day;
}

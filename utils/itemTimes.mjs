// When an item on a plan happens, in the short words its card has room for.
const DAY = 24 * 60;

/** "5:00 PM" or "17:00" as minutes into the day, or null. */
export function minutesOf(time) {
    const [, hour, minute = '0', half] = String(time ?? '').trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?$/i) || [];
    if (hour === undefined || +minute > 59 || +hour > (half ? 12 : 23)) return null;
    return (half ? (+hour % 12) + (/^p/i.test(half) ? 12 : 0) : +hour) * 60 + +minute;
}

const clock = minutes => `${Math.floor(minutes / 60) % 12 || 12}${minutes % 60 ? `:${String(minutes % 60).padStart(2, '0')}` : ''}`;
const half = minutes => (minutes < DAY / 2 ? 'AM' : 'PM');

/** "5 – 7 PM", "11 AM – 1:30 PM", or just the start. Times it can't read are shown as they were typed. */
export function shortTimeRange(start, end) {
    const from = minutesOf(start);
    const to = minutesOf(end);
    if (from === null) return [start, end].filter(Boolean).join(' – ');
    if (to === null || to === from) return `${clock(from)} ${half(from)}`;
    // Past midnight both halves are named, so "11 PM – 1 AM" is clear.
    const same = half(from) === half(to) && to > from;
    return `${clock(from)}${same ? '' : ` ${half(from)}`} – ${clock(to)} ${half(to)}`;
}

/** 90 → "1 hr 30 min" */
export function durationWords(minutes) {
    const whole = Math.round(minutes) || 0;
    return [whole >= 60 && `${Math.floor(whole / 60)} hr`, whole % 60 && `${whole % 60} min`].filter(Boolean).join(' ');
}

const dayOf = value => {
    const date = value ? new Date(Array.isArray(value) ? value[0] : value) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
};

/** What a card says: the day when it isn't the event's own, then the time, or else how long it takes. */
export function itemWhen(info, { eventDate = null, minutes = 0 } = {}) {
    const day = dayOf(info?.itemDate);
    const otherDay = day && day.toDateString() !== dayOf(eventDate)?.toDateString();
    const time = info?.itemStartTime ? shortTimeRange(info.itemStartTime, info.itemEndTime) : durationWords(info?.itemDuration || minutes);
    return [otherDay && day.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }), time].filter(Boolean).join(' · ');
}

/** Where an item falls in the event, for putting items in order. Items without a time come last. */
export function startOrder(info, eventDate = null) {
    const minutes = minutesOf(info?.itemStartTime);
    if (minutes === null) return Infinity;
    const day = dayOf(info.itemDate) || dayOf(eventDate);
    return (day ? Math.round(new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime() / 60000) : 0) + minutes;
}

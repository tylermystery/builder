// The plan's date, start time and duration, and copying them onto its items. Shared by the plan
// panel, the item window and the event header, so all three offer and store the same thing.
import { state } from '../state.js';
import { CONSTANTS } from '../config.js';
import { computeEndFromStartDuration, getTimeUnitMinutes } from '../utils.js';

const { DATE, DATE_END, START_TIME, END_TIME, DURATION } = CONSTANTS.DETAIL_TYPES;

/** Every quarter hour: "12:00 AM" … "11:45 PM". */
export const START_TIMES = Array.from({ length: 96 }, (_, i) => {
    const hour = Math.floor(i / 4);
    return `${hour % 12 || 12}:${String(i % 4 * 15).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
});

/** Durations on offer, in minutes. */
export const DURATIONS = [15, 30, 45, 60, 90, 120, 150, 180, 210, 240, 300, 360, 420, 480, 540, 600, 660, 720];

/** 150 → "2h 30m". */
export function durationLabel(minutes) {
    const hours = Math.floor(minutes / 60);
    return [hours && `${hours}h`, minutes % 60 && `${minutes % 60}m`].filter(Boolean).join(' ');
}

/** The plan's schedule: { date (ISO or ''), startTime, duration (minutes or 0) }. */
export function getPlanSchedule() {
    const details = state.eventDetails.combined;
    const date = details.get(DATE);
    return { date: (Array.isArray(date) ? date[0] : date) || '', startTime: details.get(START_TIME) || '', duration: parseInt(details.get(DURATION), 10) || 0 };
}

/** Set all of the plan's schedule, with the end that follows from it, and show it in the plan panel. */
export function setPlanSchedule({ date, startTime, duration }) {
    const details = state.eventDetails.combined;
    const { endTime, dateEnd } = computeEndFromStartDuration(startTime, duration, date || null);
    const values = [[DATE, date], [START_TIME, startTime], [DURATION, duration > 0 ? duration : null], [END_TIME, endTime], [DATE_END, dateEnd]];
    for (const [key, value] of values) value ? details.set(key, value) : details.delete(key);

    const start = document.getElementById('event-start-time');
    if (start) start.value = startTime || '';
    const length = document.getElementById('event-duration-input');
    if (length) length.value = duration > 0 ? String(duration) : '';
    const ends = document.getElementById('event-duration-display');
    if (ends) ends.textContent = endTime ? `(ends ${endTime})` : '';
}

/** Give every item in the plan this date and time. */
export function applyScheduleToItems({ date, startTime, duration }) {
    for (const [recordId, info] of state.cart.lockedItems.entries()) {
        const record = state.records.all.find(r => r.id === recordId);
        info.itemDate = date;
        if (startTime) info.itemStartTime = startTime; else delete info.itemStartTime;

        // For time-priced items the duration is the quantity (e.g. hours), so they keep their own.
        const unitMinutes = record ? getTimeUnitMinutes(record) : null;
        if (unitMinutes) info.itemDuration = Math.round((parseFloat(info.quantity) || 1) * unitMinutes);
        else if (duration > 0) info.itemDuration = duration;

        const { endTime, dateEnd } = computeEndFromStartDuration(info.itemStartTime, info.itemDuration || 0, date);
        if (endTime) info.itemEndTime = endTime; else delete info.itemEndTime;
        if (dateEnd) info.itemDateEnd = dateEnd; else delete info.itemDateEnd;
        state.cart.lockedItems.set(recordId, info);
    }
}

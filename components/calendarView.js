// Opens the calendar (components/calendar/myCalendar.js, downloaded when first opened) from any
// [data-open-calendar] button, the menu, and ?calendar=1.
import { showToast } from '../ui.js';

let opening = false;
export async function openCalendar(trigger = document.activeElement) {
    if (opening) return;
    opening = true;
    try {
        (await import('./calendar/myCalendar.js')).openMyCalendar({ trigger });
    } catch (error) {
        console.error('[Calendar] Could not open:', error);
        showToast('The calendar didn’t open. Check your connection and try again.', 3500, 'error');
    } finally { opening = false; }
}

// For the whole page, since some of these buttons are there before the catalog is, and in plans.
if (typeof document !== 'undefined') document.addEventListener?.('click', event => {
    const button = event.target.closest?.('[data-open-calendar], #calendar-view-btn');
    if (button) void openCalendar(button);
});

/** Once the page is ready: open it when the address asks for it. */
export function setupCalendarEventListeners() {
    if (new URLSearchParams(window.location.search).get('calendar') === '1') void openCalendar(null);
}

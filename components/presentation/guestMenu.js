// The ⋯ menu an event's guests get in the page's header: share it, put it in a calendar, find
// their other plans, the store and WTFun. planMenu.js opens and closes it.
import { state, getRecordById } from '../../state.js';
import { downloadICalFile, generateGoogleCalendarUrl, openCalendarUrl, resolvePlanVenueAddress } from '../../utils/calendarExport.js';
import { guestRole } from '../../utils/guestPage.js';
import { buildPlanShareUrl } from '../../utils/planShareLinks.js';
import { planText } from '../../utils/planWording.js';

const detail = key => state.eventDetails.combined.get(key);
const eventUrl = () => buildPlanShareUrl(window.location.origin, state.session.id, 'present');
const storeName = () => document.getElementById('main-shop-title')?.firstChild?.textContent.trim() || '';

/** The item marked as the location, or else the plan's venue: "Rose garden, 1 Main St". */
function whereItIs() {
    const place = [...state.cart.lockedItems.keys()].filter(id => guestRole(id) === 'location').map(getRecordById).find(Boolean);
    if (!place) return resolvePlanVenueAddress(state.records.all, state.cart.lockedItems);
    const address = String(place.fields['Location Details'] || '').split('\n\n')[0].trim();
    return [place.fields.Name, address].filter((part, index, all) => part && !(index === 0 && all[1]?.includes(part))).join(', ');
}

/** The event as calendars take it, or null without a date. Without a time it is an all-day entry. */
export function calendarEvent() {
    const value = detail('date');
    const date = value ? new Date(Array.isArray(value) ? value[0] : value) : null;
    if (!date || Number.isNaN(date.getTime())) return null;
    const pad = number => String(number).padStart(2, '0');
    return { fields: {
        Name: detail('eventName') || 'Event', Date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
        Start_time: detail('startTime') || '', End_time: detail('endTime') || '', _allDay: !detail('startTime'),
        Description: [detail('goals'), `See the event: ${eventUrl()}`].filter(Boolean).join('\n\n'), 'Location Details': whereItIs()
    } };
}

export function fillGuestMenu(menu, source) {
    const option = (key, icon, text) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'hamburger-dropdown-item';
        button.setAttribute('role', 'menuitem');
        button.dataset.guestOption = key;
        const mark = document.createElement('span');
        mark.className = 'menu-item-icon';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = icon;
        button.append(mark, ` ${text}`);
        return button;
    };
    // The plan's own menu already knows whether someone is signed in, and whether they can leave.
    const same = id => {
        const original = source.querySelector(`#${id}`);
        if (!original || original.style.display === 'none') return null;
        const copy = original.cloneNode(true);
        copy.removeAttribute('id');
        copy.dataset.sourceId = id;
        copy.setAttribute('role', 'menuitem');
        return copy;
    };
    const line = () => Object.assign(document.createElement('hr'), { className: 'hamburger-dropdown-divider' });
    menu.replaceChildren(...[
        option('share', '🔗', 'Share'),
        ...(calendarEvent() ? [option('google', '📅', 'Add to Google Calendar'), option('calendar', '📅', 'Add to Apple or Outlook')] : []),
        line(),
        option('plans', '📋', planText('My {Plans}')),
        same('plan-account-btn'),
        same('plan-leave-btn'),
        line(),
        option('browse', '🛍️', storeName() ? `Browse ${storeName()}` : 'Browse the store'),
        option('wtfun', '✨', 'Explore WTFun')
    ].filter(Boolean));
}

export function runGuestOption(key, copyLink) {
    if (key === 'share') {
        // Phones have their own way to share; anywhere else the link is copied.
        if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
            navigator.share({ title: detail('eventName') || 'Event', url: eventUrl() }).catch(error => { if (error?.name !== 'AbortError') copyLink(); });
        } else copyLink();
    } else if (key === 'google') openCalendarUrl(generateGoogleCalendarUrl(calendarEvent()));
    else if (key === 'calendar') downloadICalFile(calendarEvent());
    else if (key === 'plans') document.dispatchEvent(new CustomEvent('workspace-show-plans'));
    else if (key === 'browse') document.dispatchEvent(new CustomEvent('workspace-show-catalog'));
    else if (key === 'wtfun') window.location.assign('/shops/');
}

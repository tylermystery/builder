// What an event's guests can do with it: the ⋯ menu in the page's header (planMenu.js opens and closes
// it), and what they need once they are going: their ticket, calendar, directions and sharing.
import { state, getRecordById } from '../../state.js';
import { downloadICalFile, generateGoogleCalendarUrl, openCalendarUrl, resolvePlanVenueAddress } from '../../utils/calendarExport.js';
import { guestRole } from '../../utils/guestPage.js';
import { buildPlanShareUrl } from '../../utils/planShareLinks.js';
import { planText } from '../../utils/planWording.js';
import { orderCode, ticketWords } from '../../utils/ticketFees.mjs';
import { showToast } from '../../ui.js';
import { element } from '../packages/packageView.js';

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

/** Where to send them, or '' when only a name is known: a map could show another place with that name. */
function addressForMaps() {
    const place = whereItIs().replace(/\s*\n\s*/g, ', ');
    return [...state.cart.lockedItems.keys()].some(id => getRecordById(id)?.fields?.Name?.trim() === place) ? '' : place;
}

export function copyPlanLink() {
    navigator.clipboard.writeText(eventUrl())
        .then(() => showToast('Link copied to clipboard.', 2500, 'success'))
        .catch(() => showToast('Could not copy the link. Please try again.', 3000, 'error'));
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

/** Add to calendar, directions and share, for someone who is going. */
export function goingActions() {
    const row = element('div', '', 'going-actions');
    const dated = calendarEvent();
    const address = addressForMaps();
    const add = (key, icon, text) => {
        const button = element(key === 'directions' ? 'a' : 'button', '', 'going-action');
        const mark = element('span', icon);
        mark.setAttribute('aria-hidden', 'true');
        button.append(mark, element('span', text));
        if (key === 'directions') Object.assign(button, { href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`, target: '_blank', rel: 'noopener noreferrer' });
        else {
            button.type = 'button';
            button.addEventListener('click', () => runGuestOption(key));
        }
        row.append(button);
    };
    if (dated) {
        add('google', '📅', 'Add to Google Calendar');
        add('calendar', '📅', 'Add to Apple or Outlook');
    }
    if (address) add('directions', '📍', 'Directions');
    add('share', '🔗', 'Share');
    return row;
}

/** Under the RSVP of a guest who is going. `orders` are their tickets, if it takes one. */
export function allSetCard(orders = []) {
    const card = element('section', '', 'all-set');
    card.setAttribute('aria-label', 'You’re all set');
    card.append(element('h3', '🎉 You’re all set'), ...orders.map(ticketStub), goingActions());
    return card;
}

/** "2 VIP tickets", and the code that identifies the order. */
export function ticketStub(order) {
    const stub = element('p', '', 'ticket-stub');
    const words = element('span', '🎟️ ');
    words.append(element('strong', ticketWords(order)));
    stub.append(words, element('span', `Order ${orderCode(order.id)}`));
    return stub;
}

export function runGuestOption(key) {
    if (key === 'share') {
        // Phones have their own way to share; anywhere else the link is copied.
        if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
            navigator.share({ title: detail('eventName') || 'Event', url: eventUrl() }).catch(error => { if (error?.name !== 'AbortError') copyPlanLink(); });
        } else copyPlanLink();
    } else if (key === 'google') openCalendarUrl(generateGoogleCalendarUrl(calendarEvent()));
    else if (key === 'calendar') downloadICalFile(calendarEvent());
    else if (key === 'plans') document.dispatchEvent(new CustomEvent('workspace-show-plans'));
    else if (key === 'browse') document.dispatchEvent(new CustomEvent('workspace-show-catalog'));
    else if (key === 'wtfun') window.location.assign('/shops/');
}

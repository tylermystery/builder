// The parts of the full-screen view (fullView.js) that only a published event has: when it is,
// what is planned, how many are going, its tickets, and its own look.
import * as api from '../api.js';
import { state, getRecordById } from '../state.js';
import { getEventScheduleParts, getShopUrlParam } from '../utils.js';
import { buildPlanShareUrl } from '../utils/planShareLinks.js';
import { itemDisplay } from '../utils/itemDisplay.mjs';
import { eventDay, eventPlan, goingLabel, ticketLabel } from '../utils/eventPage.mjs';
import { hasEnded } from '../utils/eventEnd.mjs';
import { isClassicStyle, pageColours } from '../utils/storeStyle.mjs';
import { eventBackdrop } from './eventBackdrop.js';
import { eventStyleCode, showEventStyle, shownStyle } from './storeStyle.js';

/** The store the event is presented by: the open one when it lists the event, otherwise its first. */
function presenter(record) {
    const ids = record.fields.Stores || [];
    const id = ids.includes(state.ui.activeShopId) ? state.ui.activeShopId : ids[0];
    const store = state.stores.all.find(entry => entry.id === id);
    return store ? { name: store.fields.Name, href: `/?${getShopUrlParam(store.id, state.stores.all)}` } : null;
}

/** Names and photos for the plan's items. Ones that can't be found are left out. */
async function lineupItems(ids, saved) {
    const known = id => getRecordById(id) || (state.records.archive || []).find(entry => entry.id === id) || (saved[id]?.fields ? { id, fields: saved[id].fields } : null);
    const missing = ids.filter(id => id.startsWith('rec') && !known(id));
    const found = missing.length ? await api.fetchGhostItems(missing) : [];
    const records = ids.map(id => known(id) || found.find(entry => entry.id === id)).filter(entry => entry?.fields?.Name);
    return Promise.all(records.map(async entry => ({
        name: entry.fields.Name,
        photo: await api.fetchImagesForRecord(entry, state.records.all, new Map()).then(({ imageUrls = [] }) => imageUrls[0] || '', () => '')
    })));
}

export function readEventPage(record, plan) {
    const { fields } = record;
    const shown = eventPlan(record.id, plan);
    const place = (shown.showPlace && fields['Location Details']) || fields.Location || '';
    return {
        presenter: presenter(record),
        day: eventDay(fields.Date),
        time: getEventScheduleParts(record).time,
        place: typeof place === 'string' ? place.trim() : '',
        ended: hasEnded(fields),
        ticket: shown.ticket && plan ? { label: ticketLabel(shown.ticket, itemDisplay(record, state.stores.all, state.ui.activeShopId).price), href: buildPlanShareUrl(location.origin, plan.id, 'present') } : null,
        planId: plan?.id || null,
        style: shown.style,
        sway: shown.sway,
        design: shown.design,
        confirmed: () => lineupItems(shown.confirmed, shown.saved),
        ideas: () => lineupItems(shown.ideas, shown.saved),
        going: () => api.fetchEventRsvpData(record.id).then(data => goingLabel(fields.RSVPs, data?.quantities))
    };
}

const PARTS = { deep: ['', '-p', '-t', '-l', '-s'], 'on-deep': ['', '-p', '-t', '-l', '-s'], accent: ['', '-p', '-t', '-l', '-s'], 'on-accent': ['', '-p', '-t', '-l', '-s'] };

/**
 * Dress the page in the event's look, or its store's without one: its colours, type, button and frame shapes
 * (css/full-view.css), and its background behind `hosts`. Returns { wear(code, sway, pattern), undress() }.
 */
export function eventWardrobe(overlay, hosts, planId) {
    const before = eventStyleCode();
    const backdrop = eventBackdrop(hosts, planId);
    // The dark stylesheet has its own copies of these (tools/dark-theme); the page is dark-headed already.
    const names = Object.entries(PARTS).flatMap(([part, endings]) => endings.map(ending => [`--fv-${part}${ending}`, part]));
    return {
        wear(code, sway, pattern = true) {
            showEventStyle(code || '');
            const style = shownStyle();
            const drawn = pattern && style && !isClassicStyle(style);
            const colours = style && pageColours(style, { pattern: drawn });
            for (const [name, part] of names) {
                if (colours) overlay.style.setProperty(name, colours[part]); else overlay.style.removeProperty(name);
            }
            backdrop.show(drawn ? style : null, code ? sway : '');
        },
        undress() {
            backdrop.stop();
            names.forEach(([name]) => overlay.style.removeProperty(name));
            showEventStyle(before);
        }
    };
}

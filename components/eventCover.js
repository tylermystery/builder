// Puts an event's colours, name and date on the cover its page opens behind (see "Startup" in
// index.html), as soon as they arrive: usually long before the app itself is ready.
import { STYLE_PATH, completeStyle, decodeStyle, fontStylesheet, styleVariables } from '../utils/storeStyle.mjs';
import { parseJsonColumn } from '../utils/storeSettingsFields.mjs';

const KEY = 'eventCover'; // read by the script in index.html, so opening the event again starts in its colours
const cover = document.getElementById('event-cover');
const early = window.__earlyData;

const planData = record => { try { return JSON.parse(record.fields['Items with Variations']) || {}; } catch { return {}; } };

function dateWords(value) {
    const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '') || [];
    if (!day) return '';
    return new Date(year, month - 1, day).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}

/** The event's own look, or its store's. */
async function eventStyle(record, data) {
    const own = decodeStyle(data.guestPage?.style);
    if (own) return own;
    const { records } = await early.stores;
    const store = records.find(({ id }) => id === record.fields.Stores?.[0]);
    return completeStyle(parseJsonColumn(store?.fields?.['Store Details json'])[STYLE_PATH[0]]);
}

async function fill() {
    const record = await early.plan;
    if (!record?.fields) return;
    const data = planData(record);
    const details = data.eventDetails || {};
    cover.querySelector('.event-cover-name').textContent = details.eventName || details['Event Name'] || record.fields.Name || '';
    cover.querySelector('.event-cover-date').textContent = dateWords(details.date || details.Date);
    const style = await eventStyle(record, data);
    const dark = document.documentElement.dataset.theme === 'dark';
    const vars = styleVariables(style, { dark });
    const colours = vars['--store-boot'];
    const root = document.documentElement.style;
    if (!colours) { // the original look has no colours of its own to open with
        cover.classList.remove('is-coloured');
        localStorage.removeItem(KEY);
        return;
    }
    // As dim as the event's background is once it opens.
    const dim = Number(vars['--store-plan-dim'] || 1) * (dark ? 0.42 : 1);
    root.setProperty('--event-cover', colours);
    root.setProperty('--event-cover-dim', dim);
    if (vars['--store-font-heading']) root.setProperty('--event-cover-font', vars['--store-font-heading']);
    const href = fontStylesheet(style);
    if (href && ![...document.styleSheets].some(sheet => sheet.href === href)) {
        const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href });
        link.dataset.storeFontCss = ''; // storeStyle.js finds it by this and doesn't add it again
        document.head.append(link);
    }
    cover.classList.add('is-coloured');
    localStorage.setItem(KEY, JSON.stringify({ id: record.id, colours, dim }));
}

if (cover && early) fill().catch(() => { /* the cover stays plain */ });

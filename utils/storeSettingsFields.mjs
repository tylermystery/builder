import { toCalendarFeedUrl } from './calendarUrl.mjs';
import { STATUS_CONFIG_PATH, MAX_STATUSES, normalizeStatusConfig } from './storeStatuses.mjs';
import { STYLE_PATH, normalizeStyle } from './storeStyle.mjs';

export const TAXONOMY_PATHS = { pillars: ['catalog', 'pillars'], categories: ['catalog', 'categories'] };
export const MAX_TAXONOMY_NAME = 60;
const MAX_TAXONOMY_NAMES = 50;
export const MAX_CATEGORY_LABEL = 200;
const MAX_NESTING = 300;

/** An existing or new category / tag label. Unlike a typed name, it may hold commas. */
export function cleanLabel(value) {
    if (typeof value !== 'string') return null;
    const label = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    return label && label.length <= MAX_CATEGORY_LABEL ? label : null;
}

/** Clean [{ name, parent }] (parent '' = top level), sorted by name. Null when invalid or circular. */
export function normalizeNesting(input) {
    if (!Array.isArray(input) || input.length > MAX_NESTING) return null;
    const byKey = new Map();
    for (const entry of input) {
        const name = cleanLabel(entry?.name);
        const parent = entry?.parent === '' ? '' : cleanLabel(entry?.parent);
        if (!name || parent === null) return null;
        byKey.set(name.toLowerCase(), { name, parent });
    }
    for (const key of byKey.keys()) {
        const seen = new Set();
        for (let at = key; at; at = byKey.get(at)?.parent.toLowerCase()) {
            if (seen.has(at)) return null;
            seen.add(at);
        }
    }
    return [...byKey.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/** A cleaned category / tag name, or null when it can't be one. */
export function cleanTaxonomyName(value) {
    if (typeof value !== 'string') return null;
    const name = value.replace(/[\u0000-\u001f\u007f,]+/g, ' ').replace(/\s+/g, ' ').trim();
    return name && name.length <= MAX_TAXONOMY_NAME ? name : null;
}

/** Clean names, one per name (case-insensitive), in the order given. Null if not a list of names. */
export function normalizeTaxonomyNames(input) {
    if (!Array.isArray(input)) return null;
    const seen = new Map();
    for (const raw of input) {
        const name = cleanTaxonomyName(raw);
        if (!name) return null;
        const key = name.toLowerCase();
        if (!seen.has(key)) seen.set(key, name);
    }
    return [...seen.values()];
}

// Store details a store's publishers can edit from the store dashboard.
//
// Shared by the dashboard (to build the form) and /api/store-settings (to
// validate and save). Each entry is one form input. `field` is the Airtable
// Stores column it is saved to; entries with a `path` are one key inside a JSON
// column (e.g. `Store Details json`), so other keys in that JSON are preserved.
//
// Access-related columns (PublishPermission, OwnerDashboardID, Users) and linked
// record lists other than Pillars/Categories are deliberately not listed: they
// are still managed in Airtable.

export const SECTIONS = [
    { id: 'basics', title: 'Store basics', note: 'How the store is named and introduced across the app and its public /shops/ page.' },
    { id: 'branding', title: 'Logo', note: 'Shown in the app header and browser tab.' },
    { id: 'style', title: 'Store style', note: 'Background, colours, fonts, buttons and frames shoppers see.' },
    { id: 'catalog', title: 'Catalog & filters', note: 'How shoppers browse this store.' },
    { id: 'labels', title: 'Plan wording', note: 'Labels in the plan panel. Leave blank to keep the app default.' },
    { id: 'checkout', title: 'Checkout & payments', note: 'Payment choices and the handles shown for peer-to-peer payments.' },
    { id: 'notifications', title: 'Plan chat notifications', note: 'Who hears about plan activity when nobody else on the plan would.' },
    { id: 'business', title: 'Business & contact info', note: 'Used in the footer, receipts and the public business page.' },
];

export const FILTER_CHOICES = ['Date & Time', 'Headcount', 'Location', 'Subcategories'];
export const ENABLED_FILTERS_PATH = ['catalog', 'enabledFilters'];

/**
 * The filters a store shows shoppers, or null for the app default (all of them).
 * The list saved from the dashboard (Store Details json) wins, even when empty;
 * otherwise a list set directly in the EnabledFilters column is used.
 */
export function storeEnabledFilters(fields = {}) {
    const parsed = parseJsonColumn(fields['Store Details json']);
    const saved = parsed ? getPath(parsed, ENABLED_FILTERS_PATH) : undefined;
    if (Array.isArray(saved)) return saved.filter(v => typeof v === 'string');
    const column = fields.EnabledFilters;
    const list = Array.isArray(column) ? column : typeof column === 'string' ? column.split(',') : [];
    const clean = list.filter(v => typeof v === 'string').map(v => v.trim()).filter(Boolean);
    return clean.length ? clean : null;
}

export const STORE_FIELDS = [
    // Basics
    { key: 'Name', field: 'Name', section: 'basics', label: 'Store name', type: 'text', max: 120, required: true,
        help: 'Renaming changes the address of this store’s public page under /shops/.' },
    { key: 'Shop Title', field: 'Shop Title', section: 'basics', label: 'Header title', type: 'text', max: 120, help: 'Defaults to the store name.' },
    { key: 'Shop Type Label', field: 'Shop Type Label', section: 'basics', label: 'Shop type label', type: 'text', max: 60, help: 'e.g. “Event Builder”, “Bazaar”.' },
    { key: 'Description', field: 'Description', section: 'basics', label: 'Description', type: 'textarea', max: 5000 },
    { key: 'Marquee Text', field: 'Marquee Text', section: 'basics', label: 'Marquee text', type: 'textarea', max: 2000, help: 'Scrolling banner text. Defaults to the description.' },
    { key: 'Location or service area', field: 'Location or service area', section: 'basics', label: 'Location or service area', type: 'text', max: 200 },
    { key: 'iCal', field: 'iCal', section: 'basics', label: 'Store calendar (iCal URL)', type: 'url', max: 1000, help: 'Paste an iCal feed link or a Google Calendar share link. The calendar must be public.' },

    // Branding
    { key: 'LogoTag', field: 'LogoTag', section: 'branding', label: 'Logo image tag', type: 'text', max: 200, help: 'Set automatically when you upload a logo.' },
    { key: 'LogoKeepBackground', field: 'LogoKeepBackground', section: 'branding', label: 'Keep the logo’s background (skip automatic background removal)', type: 'checkbox' },

    // Style (Store Details json → style). One value, so a look saves and undoes as a whole.
    { key: 'style', field: 'Store Details json', path: STYLE_PATH, section: 'style', label: 'Store style', type: 'storeStyle' },

    // Catalog
    { key: 'ShopType', field: 'ShopType', section: 'catalog', label: 'Shop type', type: 'text', max: 60, suggestions: ['Events'], help: 'Defaults to “Events”.' },
    // Also kept in Store Details json, because Airtable drops an emptied list and
    // the app would then read "none chosen" as "never set" and show every filter.
    { key: 'EnabledFilters', field: 'EnabledFilters', mirrorField: 'Store Details json', mirrorPath: ENABLED_FILTERS_PATH, section: 'catalog', label: 'Filters shown to shoppers', type: 'multiselect', choices: FILTER_CHOICES },
    { key: 'DefaultStatusFilter', field: 'DefaultStatusFilter', section: 'catalog', label: 'Default availability filter', type: 'select', choices: ['', 'Available', 'Show All', 'Coming Soon', 'Sold Out', 'Public Idea'],
        choiceLabels: { '': 'App default (Available)', 'Show All': 'Show all', 'Public Idea': 'Collab ideas' }, allowCustom: true },
    { key: 'catalog.availabilityStatuses', field: 'Store Details json', path: STATUS_CONFIG_PATH, section: 'catalog', label: 'Availability statuses', type: 'statusList',
        help: 'Every status your items use is listed. Choose which count as available and which appear in the shoppers’ Status filter, or add new ones.' },
    // Each item can choose otherwise (utils/itemDisplay.mjs).
    { key: 'catalog.priceDisplay', field: 'Store Details json', path: ['catalog', 'priceDisplay'], section: 'catalog', label: 'Items with several prices', type: 'select', choices: ['', 'from'],
        choiceLabels: { '': 'Show the price range ($50 – $150)', from: 'Show the lowest price (From $50)' }, help: 'For items with options and events with several kinds of ticket. An item can be set differently from its ☰ menu, under “Page settings”.' },
    { key: 'catalog.similarOfferings', field: 'Store Details json', path: ['catalog', 'similarOfferings'], section: 'catalog', label: 'Similar offerings', type: 'select', choices: ['', 'collapsed', 'off'],
        choiceLabels: { '': 'On, expanded', collapsed: 'On, collapsed', off: 'Off' }, help: 'The suggestions at the end of an item. An item can be set differently from its ☰ menu, under “Page settings”.' },
    // Pillars and Categories are names, kept in Store Details json, so any category
    // or tag the store uses (or a new name) can be chosen. Until a store saves
    // them here, the older linked `Pillars` / `Categories` columns are read instead.
    { key: 'catalog.pillars', field: 'Store Details json', path: TAXONOMY_PATHS.pillars, legacyField: 'Pillars', section: 'catalog', label: 'Pillar categories', type: 'taxonomyNames',
        help: 'Recommended categories every plan should include. Pick any category or tag your items use, or add a new category.' },
    { key: 'catalog.categories', field: 'Store Details json', path: TAXONOMY_PATHS.categories, legacyField: 'Categories', section: 'catalog', label: 'Categories', type: 'taxonomyNames',
        help: 'The store’s categories. Pick any category or tag your items use, or add a new one. Added names become categories items can be put in.' },
    // Which categories sit inside others. Edited in the dashboard's "Organize items"
    // panel (components/storeOrganizer.js), so it belongs to no form section here.
    { key: 'catalog.nesting', field: 'Store Details json', path: ['catalog', 'nesting'], label: 'Nested categories', type: 'categoryNesting' },

    // Plan wording (CartLabels JSON)
    { key: 'CartLabels.notesLabel', field: 'CartLabels', path: ['notesLabel'], section: 'labels', label: 'Notes label', type: 'text', max: 120 },
    { key: 'CartLabels.dateLabel', field: 'CartLabels', path: ['dateLabel'], section: 'labels', label: 'Date label', type: 'text', max: 120 },
    { key: 'CartLabels.planTitle', field: 'CartLabels', path: ['planTitle'], section: 'labels', label: 'Plan button text', type: 'text', max: 120,
        help: 'What this shop calls a plan, such as “Trip” or “Cart”. Used in the plan panel, on catalog tiles, in item details and at checkout, as in “Add to Trip”.' },
    { key: 'CartLabels.reserveButtonText', field: 'CartLabels', path: ['reserveButtonText'], section: 'labels', label: 'Reserve button text', type: 'text', max: 120 },

    // Checkout
    { key: 'PaymentOptions', field: 'PaymentOptions', section: 'checkout', label: 'Payment at checkout', type: 'select',
        choices: ['', 'DepositOnly', 'DepositOrFull', 'FullOnly'], choiceLabels: { '': 'App default (deposit only)', DepositOnly: 'Deposit only', DepositOrFull: 'Deposit or full payment', FullOnly: 'Full payment only' } },
    { key: 'TermsAndConditions', field: 'TermsAndConditions', section: 'checkout', label: 'Terms and conditions', type: 'textarea', max: 20000, help: 'Shown on receipts and at checkout.' },
    { key: 'App_Pay_JSON.venmo', field: 'App_Pay_JSON', path: ['venmo'], section: 'checkout', label: 'Venmo', type: 'text', max: 200 },
    { key: 'App_Pay_JSON.cashapp', field: 'App_Pay_JSON', path: ['cashapp'], section: 'checkout', label: 'Cash App', type: 'text', max: 200 },
    { key: 'App_Pay_JSON.zelle', field: 'App_Pay_JSON', path: ['zelle'], section: 'checkout', label: 'Zelle', type: 'text', max: 200 },
    { key: 'App_Pay_JSON.paypal', field: 'App_Pay_JSON', path: ['paypal'], section: 'checkout', label: 'PayPal', type: 'text', max: 200 },
    { key: 'App_Pay_JSON.check', field: 'App_Pay_JSON', path: ['check'], section: 'checkout', label: 'Check payable to', type: 'text', max: 200 },

    // Plan chat notifications (Store Details json → notifications)
    { key: 'notifications.defaultChatEmail', field: 'Store Details json', path: ['notifications', 'defaultChatEmail'], section: 'notifications',
        label: 'Default store chat email', type: 'email', max: 254,
        help: 'Acts as the store’s default collaborator: gets plan chat, ideas, joins, RSVPs and task updates whenever no collaborator on the plan would get a real-time email. When set, it also replaces the WhatTheFun admin copy of this store’s chat messages. If left blank, that copy goes to info@whatthefun.wtf.' },

    // Business info (Store Details json → businessInfo)
    { key: 'ContactEmail', field: 'ContactEmail', section: 'business', label: 'Order notification email', type: 'email', max: 254, help: 'Included with the shopper on one group email whenever someone checks out, pays or saves their cart, so shoppers can see this address. If left blank, info@whatthefun.wtf is used.' },
    ...[
        ['companyName', 'Company name'], ['legalName', 'Legal name'], ['websiteUrl', 'Website', 'url'], ['taxId', 'Tax ID'],
    ].map(([key, label, type = 'text']) => ({ key: `businessInfo.${key}`, field: 'Store Details json', path: ['businessInfo', key], section: 'business', label, type, max: 300 })),
    ...[
        ['supportEmail', 'Support email', 'email'], ['accountingEmail', 'Accounting email', 'email'], ['phone', 'Phone', 'text'],
    ].map(([key, label, type]) => ({ key: `businessInfo.contact.${key}`, field: 'Store Details json', path: ['businessInfo', 'contact', key], section: 'business', label, type, max: 254 })),
    ...[
        ['street', 'Street'], ['city', 'City'], ['state', 'State'], ['zipCode', 'ZIP code'], ['country', 'Country'],
    ].map(([key, label]) => ({ key: `businessInfo.address.${key}`, field: 'Store Details json', path: ['businessInfo', 'address', key], section: 'business', label, type: 'text', max: 200 })),
    ...['instagram', 'facebook', 'twitter', 'youtube', 'tiktok'].map(key => ({
        key: `businessInfo.socialMedia.${key}`, field: 'Store Details json', path: ['businessInfo', 'socialMedia', key], section: 'business',
        label: key === 'tiktok' ? 'TikTok' : key === 'youtube' ? 'YouTube' : key[0].toUpperCase() + key.slice(1), type: 'url', max: 500,
    })),
    { key: 'businessInfo.site.copyright', field: 'Store Details json', path: ['businessInfo', 'site', 'copyright'], section: 'business', label: 'Footer copyright text', type: 'text', max: 300 },
    { key: 'businessInfo.site.receiptFooter', field: 'Store Details json', path: ['businessInfo', 'site', 'receiptFooter'], section: 'business', label: 'Receipt footer', type: 'textarea', max: 2000 },
];

export const FIELD_BY_KEY = new Map(STORE_FIELDS.map(entry => [entry.key, entry]));
export const AIRTABLE_COLUMNS = [...new Set(STORE_FIELDS.map(entry => entry.field))];
const isRecordId = value => typeof value === 'string' && /^rec[A-Za-z0-9]{14}$/.test(value);

export function parseJsonColumn(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    if (typeof raw !== 'string' || !raw.trim()) return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null; // Unreadable: never overwrite it blindly.
    }
}

const getPath = (object, path) => path.reduce((value, key) => (value && typeof value === 'object' ? value[key] : undefined), object);

// Names for the older linked Pillars / Categories columns: record ids resolve
// through `groupingNames` (id → name); text values are kept as they are.
function legacyTaxonomyNames(value, groupingNames) {
    const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
    return normalizeTaxonomyNames(list
        .filter(v => typeof v === 'string')
        .map(v => (isRecordId(v.trim()) ? groupingNames?.get(v.trim()) : v))
        .filter(v => typeof v === 'string' && cleanTaxonomyName(v))) || [];
}

// Normalized value shown in the form for one entry, from Airtable store fields.
// `context.groupingNames` resolves linked category records for taxonomy entries.
export function readValue(entry, fields = {}, context = {}) {
    let raw = fields[entry.field];
    if (entry.path) {
        const parsed = parseJsonColumn(raw);
        raw = parsed ? getPath(parsed, entry.path) : undefined;
    }
    if (entry.type === 'taxonomyNames') {
        return Array.isArray(raw) ? normalizeTaxonomyNames(raw.filter(v => cleanTaxonomyName(v))) || []
            : legacyTaxonomyNames(fields[entry.legacyField], context.groupingNames);
    }
    if (entry.mirrorPath) {
        const mirror = parseJsonColumn(fields[entry.mirrorField]);
        const saved = mirror ? getPath(mirror, entry.mirrorPath) : undefined;
        if (Array.isArray(saved)) raw = saved;
    }
    if (entry.type === 'checkbox') return raw === true || raw === 'true' || raw === 1;
    if (entry.type === 'statusList') return normalizeStatusConfig(raw) || [];
    if (entry.type === 'categoryNesting') return normalizeNesting(raw) || [];
    if (entry.type === 'storeStyle') return normalizeStyle(raw) || '';
    if (entry.type === 'multiselect' || entry.type === 'groupings') {
        const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
        return list.filter(v => typeof v === 'string').map(v => v.trim()).filter(Boolean);
    }
    if (raw === undefined || raw === null) return '';
    // Airtable sometimes stores labels wrapped in literal quotes ("fun finder").
    return String(raw);
}

export function valuesFromFields(fields = {}, context = {}) {
    return Object.fromEntries(STORE_FIELDS.map(entry => [entry.key, readValue(entry, fields, context)]));
}

export const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Validates a submitted value. Returns { value } or { error }.
export function validateValue(entry, input) {
    if (entry.type === 'checkbox') {
        if (typeof input !== 'boolean') return { error: `${entry.label} must be on or off.` };
        return { value: input };
    }
    if (entry.type === 'storeStyle') {
        const value = normalizeStyle(input);
        return value === null ? { error: 'That style isn’t valid. Pick it again.' } : { value };
    }
    if (entry.type === 'categoryNesting') {
        const value = normalizeNesting(input);
        return value ? { value } : { error: 'That nesting isn’t valid. A category can’t sit inside itself.' };
    }
    if (entry.type === 'taxonomyNames') {
        if (!Array.isArray(input) || input.length > MAX_TAXONOMY_NAMES) return { error: `${entry.label} is not a valid list.` };
        const list = normalizeTaxonomyNames(input);
        if (!list) return { error: `Each name in ${entry.label.toLowerCase()} must be up to ${MAX_TAXONOMY_NAME} characters, without commas.` };
        return { value: list };
    }
    if (entry.type === 'statusList') {
        if (!Array.isArray(input) || input.length > MAX_STATUSES) return { error: `${entry.label} is not a valid list.` };
        const list = normalizeStatusConfig(input);
        if (!list) return { error: 'Each status needs a name of up to 40 characters (not “Public Idea” or “Show All”).' };
        return { value: list };
    }
    if (entry.type === 'multiselect' || entry.type === 'groupings') {
        if (!Array.isArray(input) || input.length > 50 || input.some(v => typeof v !== 'string')) return { error: `${entry.label} is not a valid list.` };
        const list = [...new Set(input.map(v => v.trim()).filter(Boolean))];
        if (entry.type === 'multiselect' && list.some(v => !entry.choices.includes(v))) return { error: `Choose ${entry.label.toLowerCase()} from the list.` };
        if (entry.type === 'groupings' && list.some(v => !isRecordId(v))) return { error: `Choose ${entry.label.toLowerCase()} from the list.` };
        return { value: list };
    }
    if (typeof input !== 'string') return { error: `${entry.label} must be text.` };
    const value = input.trim();
    if (entry.required && !value) return { error: `${entry.label} can’t be empty.` };
    if (entry.max && value.length > entry.max) return { error: `${entry.label} must be ${entry.max} characters or fewer.` };
    if (value && entry.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { error: `${entry.label} must be a valid email address.` };
    if (value && entry.type === 'url') {
        let url;
        try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`); } catch { url = null; }
        if (!url || !['http:', 'https:', 'webcal:'].includes(url.protocol)) return { error: `${entry.label} must be a web address.` };
        if (entry.key === 'iCal') return { value: toCalendarFeedUrl(value) };
    }
    if (value && entry.type === 'select' && !entry.allowCustom && !entry.choices.includes(value)) return { error: `Choose ${entry.label.toLowerCase()} from the list.` };
    return { value };
}

function setPath(object, path, value, keepEmptyList = false) {
    let node = object;
    for (const key of path.slice(0, -1)) {
        if (!node[key] || typeof node[key] !== 'object' || Array.isArray(node[key])) node[key] = {};
        node = node[key];
    }
    const last = path[path.length - 1];
    if (value === '' || value === undefined || (Array.isArray(value) && !value.length && !keepEmptyList)) delete node[last];
    else node[last] = value;
}

// Builds the Airtable fields patch for validated changes ({ key: value }),
// merging JSON-path entries into the column's current JSON so keys this form
// doesn't know about are kept. Throws when a JSON column is unreadable.
export function buildPatch(changes, currentFields = {}) {
    const patch = {};
    const jsonColumns = new Map();
    const jsonColumn = column => {
        if (!jsonColumns.has(column)) {
            const parsed = parseJsonColumn(currentFields[column]);
            if (!parsed) throw Object.assign(new Error(`The store’s “${column}” data in Airtable is not valid JSON, so it wasn’t changed. Fix it in Airtable first.`), { status: 409 });
            jsonColumns.set(column, structuredClone(parsed));
        }
        return jsonColumns.get(column);
    };
    for (const [key, value] of Object.entries(changes)) {
        const entry = FIELD_BY_KEY.get(key);
        if (!entry.path) {
            patch[entry.field] = value === '' || (Array.isArray(value) && !value.length) ? null : value;
            // The JSON copy keeps an emptied list, which the column can't.
            if (entry.mirrorPath) setPath(jsonColumn(entry.mirrorField), entry.mirrorPath, value, true);
            continue;
        }
        jsonColumn(entry.field);
        // An emptied taxonomy list is kept (as []), so it doesn't fall back to the older column.
        setPath(jsonColumns.get(entry.field), entry.path, value, entry.type === 'taxonomyNames');
    }
    for (const [column, object] of jsonColumns) patch[column] = Object.keys(object).length ? JSON.stringify(object, null, 2) : null;
    return patch;
}

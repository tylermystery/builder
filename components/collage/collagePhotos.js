// What a collage can be made of: the photos of the item, package, event or plan, and of everything in it.
import * as api from '../../api.js';
import { CONSTANTS } from '../../config.js';
import { state, getRecordById } from '../../state.js';
import { eventPlan } from '../../utils/eventPage.mjs';
import { getGuestPage } from '../../utils/guestPage.js';
import { guestRoleOf } from '../../utils/guestPageData.mjs';
import { uniquePhotos } from '../../utils/itemPhotos.mjs';
import { isGuestMember } from '../../utils/planRole.js';
import { findProfilePhotos } from '../../utils/profilePhotos.js';
import { loadCatalogPackage, packageRecords } from '../packages/packageActions.js';
import { getDisplayRoster } from '../presentation/peopleList.js';

const MOST_ITEMS = 40;
// Finished collages are uploaded as "collage-<id>": one is not material for the next.
const isCollage = url => /_collage-[\w-]+_\d+/.test(url);

/** Real photos of an item, never the stand-in shown for one that has none. */
export async function photosOf(record) {
    if (record.fields['Item Type'] === 'Event' && !record.fields._customImages?.length) api.showEventPhotos(record, await api.readEventPhotos(record.id).catch(() => []));
    const { imageUrls = [], status } = await api.fetchImagesForRecord(record, state.records.all, new Map()).catch(() => ({}));
    // A cached answer doesn't say where it came from, which is why the cache above is a new one.
    return ['placeholder', 'ai_approximation'].includes(status) ? [] : uniquePhotos(imageUrls.filter(url => url && !isCollage(url)));
}

/** The items in a plan, confirmed ones first, without what its hosts keep from guests. */
function planItems() {
    const page = getGuestPage();
    return [...new Set([...state.cart.lockedItems.keys(), ...state.cart.items.keys()])].filter(id => guestRoleOf(page, id) !== 'behind').map(getRecordById).filter(Boolean);
}

/** The items in a category, those in the categories within it included. */
function itemsUnder(grouping, seen = new Set()) {
    seen.add(grouping.id);
    return state.records.all.filter(entry => entry.fields[CONSTANTS.FIELD_NAMES.PARENT_ITEM] === grouping.fields.Name && !seen.has(entry.id))
        .flatMap(entry => (entry.fields['Item Type'] === 'Grouping' ? itemsUnder(entry, seen) : [entry]));
}

async function itemsInside(record) {
    const type = record.fields['Item Type'];
    if (type === 'Package') return packageRecords(await loadCatalogPackage(record.id));
    if (type === 'Grouping') return itemsUnder(record);
    if (type !== 'Event' || !record.fields.LinkedSession?.[0]) return [];
    const { confirmed, ideas, saved } = eventPlan(record.id, await api.fetchSessionById(record.fields.LinkedSession[0]));
    const ids = [...confirmed, ...ideas];
    const known = id => getRecordById(id) || (saved[id]?.fields ? { id, fields: saved[id].fields } : null);
    const missing = ids.filter(id => id.startsWith('rec') && !known(id));
    const found = missing.length ? await api.fetchGhostItems(missing) : [];
    return ids.map(id => known(id) || found.find(entry => entry.id === id)).filter(entry => entry?.fields?.Name);
}

export const groupOf = async record => ({ itemId: record.id, name: record.fields.Name || 'Item', photos: await photosOf(record) });

/** [{ itemId, name, photos }]: the thing itself first (for a plan, there is none), then what is in it. */
export async function collagePhotos(record) {
    const items = record ? await itemsInside(record).catch(error => { console.warn('[collage] What is in it could not be read:', error.message); return []; }) : planItems();
    return Promise.all([record && groupOf(record), ...items.filter(item => item.id !== record?.id).slice(0, MOST_ITEMS).map(groupOf)].filter(Boolean));
}

/**
 * People whose profile picture can be cut out: the plan's collaborators (not its guests), or for an item or
 * event, which anyone can see, only the person making it. One group each, so a piece remembers whose it is.
 */
export async function collagePeople(record) {
    const me = state.session.user || {};
    const people = new Map(me.isAuthenticated && me.id ? [[me.id, me.name || 'You']] : []);
    if (!record) for (const [id, name] of getDisplayRoster().profiles) if (!people.has(id) && !isGuestMember(id)) people.set(id, name || 'Collaborator');
    const pictures = await findProfilePhotos([...people.keys()]);
    return [...people].filter(([id]) => pictures.has(id)).map(([id, name]) => ({ itemId: `person-${id}`, name, person: true, photos: [pictures.get(id)] }));
}

/** Catalog items whose photos can be added as well. */
export function findItems(words, without) {
    const wanted = words.trim().toLowerCase();
    if (!wanted) return [];
    return state.records.all.filter(record => record.fields.Name?.toLowerCase().includes(wanted) && !without.includes(record.id)).slice(0, 6);
}

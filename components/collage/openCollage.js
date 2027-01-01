// Opens the collage editor: from an item's ☰ menu, or for the open plan (its menus, the plan button,
// and ?view=itinerary, which used to open the Visual Scene Builder).
import * as api from '../../api.js';
import { state, getRecordById } from '../../state.js';
import { cannotEditPlan, blockIfCannotEditPlan, hasPlan } from '../../utils/planAccess.js';
import { planText } from '../../utils/planWording.js';
import { findPublishedEvent } from '../../utils/publishedEvent.js';

/** Resolves to true when the item has new photos. */
export async function openItemCollage(record) {
    const { showCollageEditor } = await import('./collageEditor.js');
    const isEvent = record.fields['Item Type'] === 'Event';
    return showCollageEditor({ subject: { item: record.id }, record, name: record.fields.Name, place: isEvent ? 'event' : 'item' });
}

/** A scene made before there were collages, with the venue's photo it had behind it. */
async function earlierScene() {
    if (!state.session.itemPositions?.size) return null;
    const venue = [...state.cart.lockedItems.keys()].map(getRecordById).find(record => String(record?.fields.Categories || '').toLowerCase().includes('venue'));
    const [{ photosOf }, { collageFromScene }] = await Promise.all([import('./collagePhotos.js'), import('../../utils/collage.mjs')]);
    const [url] = venue ? await photosOf(venue) : [];
    return collageFromScene(state.session.itemPositions, url && { url, itemId: venue.id });
}

export async function openPlanCollage() {
    if (!hasPlan() || (cannotEditPlan() && blockIfCannotEditPlan('make a collage'))) return;
    const id = await api.ensurePlan();
    if (!id) return;
    const [{ showCollageEditor }, scene] = await Promise.all([import('./collageEditor.js'), earlierScene().catch(() => null)]);
    await showCollageEditor({ subject: { plan: id }, name: state.eventDetails.combined.get('eventName') || planText('This {plan}'), place: 'plan', scene, event: findPublishedEvent() });
    const address = new URL(window.location);
    if (address.searchParams.get('view') !== 'itinerary') return;
    address.searchParams.delete('view'); // or a reload opens it again
    history.replaceState(history.state, '', address);
}

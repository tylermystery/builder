// How a published event's full-screen page is laid out, beyond its look: what its collaborators
// choose in components/eventPageEditor.js. Saved with the event's guest settings as `guestPage.page`,
// holding only what differs from the page as it comes, so an untouched page has nothing saved.
//
// Used by the page, the editor and the server, which accepts nothing that isn't listed here.

export const LAYOUTS = [
    { id: 'side', label: 'Photo beside', note: 'The main photo next to the name.' },
    { id: 'cover', label: 'Photo behind', note: 'The main photo fills the opening.' },
    { id: 'plain', label: 'No photo', note: 'The name on its own. The photo moves down to the others.' }
];
export const TITLE_SIZES = [{ id: 'small', label: 'Small' }, { id: 'medium', label: 'Medium' }, { id: 'large', label: 'Large' }];
/** The parts after the description, in the order they come. */
export const SECTIONS = [
    { id: 'plan', label: 'What’s happening' },
    { id: 'ideas', label: 'Ideas still taking shape' },
    { id: 'photos', label: 'More photos' },
    { id: 'words', label: 'Quotes and answers' }
];
export const TEXT_LIMITS = { tagline: 140, closing: 80 };

const ids = list => list.map(({ id }) => id);
const choice = (list, value, standard) => (ids(list).includes(value) ? value : standard);
const line = (value, max) => (typeof value === 'string' ? [...value.replace(/\s+/g, ' ').trim()].slice(0, max).join('').trim() : '');

/** Every choice, with what isn't known replaced by the page as it comes. */
export function completeDesign(input) {
    const from = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const named = [...new Set(Array.isArray(from.order) ? from.order : [])].filter(id => ids(SECTIONS).includes(id));
    const hide = Array.isArray(from.hide) ? from.hide : [];
    return {
        layout: choice(LAYOUTS, from.layout, 'side'),
        title: choice(TITLE_SIZES, from.title, 'medium'),
        pattern: from.pattern !== false,
        tagline: line(from.tagline, TEXT_LIMITS.tagline),
        closing: line(from.closing, TEXT_LIMITS.closing),
        order: [...named, ...ids(SECTIONS).filter(id => !named.includes(id))],
        hide: [...ids(SECTIONS), 'going'].filter(id => hide.includes(id))
    };
}

/** What to save: only what was changed, or null when nothing was. */
export function cleanDesign(input) {
    const full = completeDesign(input), standard = completeDesign();
    const changed = Object.entries(full).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(standard[key]));
    return changed.length ? Object.fromEntries(changed) : null;
}

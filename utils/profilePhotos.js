// People's icons: their profile picture, or their initials when they haven't added one.
//
// Icons are drawn with initials straight away. Pictures are looked up together a moment
// later and put into every icon on the page that belongs to that person.
const ACCOUNT_ID = /^rec[A-Za-z0-9]+$/; // guests have no account, so no picture
const MAX_IDS = 50;
const RETRY_AFTER = 60_000;

const photos = new Map(); // account id -> address, or null when there is none
const waiting = new Set();
let timer = null;
let pausedUntil = 0;

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const nameParts = name => {
    const text = String(name || '').trim();
    // An account that never chose a name may show its email address.
    const words = /^\S+@\S+$/.test(text) ? text.split('@')[0].split(/[._+-]+/) : text.split(/\s+/);
    return words.filter(Boolean);
};

/** "Pat Doe" -> "PD", "Pat" -> "P". */
export function initialsOf(name) {
    const parts = nameParts(name);
    if (!parts.length) return '?';
    const first = part => [...part][0];
    return (first(parts[0]) + (parts.length > 1 ? first(parts.at(-1)) : '')).toUpperCase();
}

export const firstNameOf = name => nameParts(name)[0] || '';

/** The person's picture if it is known, and looks it up if it isn't. */
export function profilePhotoUrl(id) {
    if (!ACCOUNT_ID.test(id || '')) return null;
    if (!photos.has(id)) {
        waiting.add(id);
        if (Date.now() >= pausedUntil) timer ??= setTimeout(lookUp, 30);
    }
    return photos.get(id) || null;
}

/** Map of account id → address, for those of these people who have a picture. Empty when they can't be looked up. */
export async function findProfilePhotos(ids) {
    const accounts = [...new Set(ids)].filter(id => ACCOUNT_ID.test(id || ''));
    const unknown = accounts.filter(id => !photos.has(id));
    for (let from = 0; from < unknown.length; from += MAX_IDS) {
        const group = unknown.slice(from, from + MAX_IDS);
        try {
            const response = await fetch(`/api/profile-photos?ids=${group.join(',')}`);
            const found = response.ok ? (await response.json())?.photos : null;
            if (!found) throw new Error(`status ${response.status}`);
            for (const id of group) if (!photos.has(id)) setProfilePhoto(id, found[id] || null);
        } catch (error) { console.warn('[ProfilePhotos] Pictures could not be loaded:', error?.message); }
    }
    return new Map(accounts.filter(id => photos.get(id)).map(id => [id, photos.get(id)]));
}

async function lookUp() {
    timer = null;
    const ids = [...waiting].slice(0, MAX_IDS);
    ids.forEach(id => waiting.delete(id));
    if (waiting.size) timer = setTimeout(lookUp, 30);
    try {
        const response = await fetch(`/api/profile-photos?ids=${ids.join(',')}`);
        const found = response.ok ? (await response.json())?.photos : null;
        if (!found) throw new Error(`status ${response.status}`);
        // One changed while waiting is already newer than this answer.
        for (const id of ids) if (!photos.has(id)) setProfilePhoto(id, found[id] || null);
    } catch (error) {
        // Initials stay. They are asked for again when next drawn, after a pause.
        pausedUntil = Date.now() + RETRY_AFTER;
        console.warn('[ProfilePhotos] Pictures could not be loaded:', error?.message);
    }
}

const inside = (id, initials) => {
    const url = profilePhotoUrl(id);
    return url ? `<img class="profile-photo" src="${esc(url)}" alt="">` : esc(initials);
};

/** Makes `element` the icon of a person. */
export function showProfileIcon(element, id, name) {
    element.dataset.profileId = id || '';
    element.dataset.profileInitials = initialsOf(name);
    element.innerHTML = inside(id, element.dataset.profileInitials);
}

/** The same icon for markup built as text. The name is expected to be beside it. */
export function profileIconHTML(id, name, className) {
    const initials = initialsOf(name);
    return `<span class="${className}" aria-hidden="true" data-profile-id="${esc(id)}" data-profile-initials="${esc(initials)}">${inside(id, initials)}</span>`;
}

/** Records a person's picture (null for none) and updates their icons on the page. */
export function setProfilePhoto(id, url) {
    const changed = (photos.get(id) || null) !== url;
    photos.set(id, url);
    if (!changed || typeof document === 'undefined') return;
    document.querySelectorAll('[data-profile-id]').forEach(element => {
        if (element.dataset.profileId === id) element.innerHTML = inside(id, element.dataset.profileInitials);
    });
    document.dispatchEvent(new CustomEvent('profile-photo-changed', { detail: { id } }));
}

// A picture that can't be shown (removed since it was looked up) gives way to initials.
if (typeof document !== 'undefined') {
    document.addEventListener?.('error', event => {
        if (!event.target?.matches?.('img.profile-photo')) return;
        const src = event.target.getAttribute('src');
        const id = [...photos.keys()].find(key => photos.get(key) === src);
        if (id) setProfilePhoto(id, null);
    }, true);
}

async function change(token, init) {
    const response = await fetch('/api/profile-photos', { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Your picture could not be saved. Please try again.');
    return data.photo || null;
}

export async function saveProfilePhoto(id, token, file) {
    const body = await squarePhoto(file);
    setProfilePhoto(id, await change(token, { method: 'PUT', body, headers: { 'Content-Type': 'image/jpeg' } }));
}

export async function removeProfilePhoto(id, token) {
    setProfilePhoto(id, await change(token, { method: 'DELETE' }));
}

/** The middle of the picture as a small square JPEG, without the camera's location data. */
async function squarePhoto(file, size = 512) {
    const source = URL.createObjectURL(file);
    try {
        const image = new Image();
        image.src = source;
        await image.decode().catch(() => { throw new Error('That picture couldn’t be opened. Try a JPEG or PNG.'); });
        const side = Math.min(image.naturalWidth, image.naturalHeight);
        if (!side) throw new Error('That picture couldn’t be opened. Try a JPEG or PNG.');
        const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff'; // behind a transparent picture
        context.fillRect(0, 0, size, size);
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size);
        const blob = await new Promise(resolve => { canvas.toBlob(resolve, 'image/jpeg', 0.88); });
        if (!blob) throw new Error('That picture couldn’t be prepared. Try another one.');
        return blob;
    } finally {
        URL.revokeObjectURL(source);
    }
}

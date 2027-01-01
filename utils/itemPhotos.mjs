// Photos of a catalog item as its publishers arranged them: which come first, and which are hidden.
//
// An item's photos come from the media library, so nothing is stored about an item until someone
// arranges it. Then its choice (kept by /api/item-photos, the same in every shop and release) is:
//   order   keys of every photo that was there, first to last; the first one shown is the cover
//   hidden  keys of the ones not shown
//   base    keys in the order shown before the first arranging. Plans save their cover as a
//           position in that order, so it says which photo they meant.
//   added   addresses of photos made for the item, such as collages, which are in no library
// A photo added to the library later isn't in `order` and shows at the end.

/** Photos an item shows before anyone arranges them. */
export const SHOWN_BY_DEFAULT = 10;

const inLibrary = url => url.includes('res.cloudinary.com') && url.includes('/upload/');

/** A library photo's address without the size and format asked for; any other address without its query. */
export function originalPhoto(url) {
    const [address] = String(url || '').split(/[?#]/);
    if (!inLibrary(address)) return address;
    const start = address.indexOf('/upload/') + '/upload/'.length;
    const parts = address.slice(start).split('/');
    while (parts.length > 1 && /^[a-z]{1,3}_[^,/]+(?:,[a-z]{1,3}_[^,/]+)*$/i.test(parts[0])) parts.shift();
    return address.slice(0, start) + parts.join('/');
}

/** The same photo has one key, whatever size or format its address asks for. */
export function photoKey(url) {
    const text = String(url?.url || url || '');
    const attached = text.match(/#(att[A-Za-z0-9]+)$/);
    if (attached) return attached[1]; // files in Airtable get a new address every few hours
    const address = originalPhoto(text);
    if (!inLibrary(address)) return address;
    return address.split('/upload/')[1].replace(/^v\d+\//, '').replace(/\.[a-z0-9]{2,5}$/i, '');
}

/** Each photo once, in the order given. */
export function uniquePhotos(photos) {
    const seen = new Set();
    return photos.filter(photo => {
        const key = photoKey(photo);
        return key && !seen.has(key) && seen.add(key);
    });
}

/** Every photo in its chosen place, hidden ones included. Uploads nobody has placed come first, other new photos last. */
export function orderPhotos(photos, choice, uploads = []) {
    const place = new Map((choice?.order || []).map((key, index) => [key, index]));
    const uploaded = new Set(uploads.map(photoKey));
    const rank = photo => place.get(photoKey(photo)) ?? (uploaded.has(photoKey(photo)) ? -1 : Infinity);
    return uniquePhotos(photos).map((photo, index) => ({ photo, index, rank: rank(photo) }))
        .sort((a, b) => (a.rank === b.rank ? a.index - b.index : a.rank - b.rank)).map(({ photo }) => photo);
}

/**
 * The choice that also has a new photo: first when it is to be the main one, in the place of the photo
 * it `replaces`, or otherwise last. `uploads`, `photos` and `shown` are what the item has now.
 */
export function choiceWithPhoto(url, { choice, uploads, photos, shown, main = false, replaces = '' }) {
    const key = photoKey(url), old = replaces && replaces !== url ? photoKey(replaces) : '';
    const own = new Set(uploads.map(photoKey));
    const all = orderPhotos(photos, choice, uploads).map(photoKey).filter(entry => entry !== key);
    const unplaced = all.filter(entry => !own.has(entry) && entry !== old);
    // Without a choice yet, what shows now stays, in the order it shows.
    const hidden = new Set(choice ? choice.hidden : unplaced.slice(own.size ? 0 : SHOWN_BY_DEFAULT));
    const place = main ? 0 : all.includes(old) ? all.indexOf(old) : all.length;
    const order = [...all.slice(0, place), key, ...all.slice(place)].filter(entry => entry !== old);
    const address = new Map([...photos, url].map(photo => [photoKey(photo), photo]));
    return { order, hidden: order.filter(entry => entry !== key && hidden.has(entry)), base: choice?.base || shown.map(photoKey),
        lead: address.get(order.find(entry => entry === key || !hidden.has(entry))), added: [...new Set([...(choice?.added || []).filter(photo => photoKey(photo) !== old), originalPhoto(url)])] };
}

/** The photos to show. */
export function arrangePhotos(photos, choice, uploads = []) {
    const hidden = new Set(choice?.hidden || []);
    return orderPhotos(photos, choice, uploads).filter(photo => !hidden.has(photoKey(photo)));
}

/** The position of a plan's cover among the photos shown. A photo that was hidden since gives way to the item's own cover. */
export function coverPosition(info, photos, choice) {
    const saved = Number(info?.selectedImageIndex) || 0;
    const key = info?.selectedImageKey || (saved > 0 && choice?.base?.[saved]);
    if (key) {
        const found = photos.findIndex(photo => photoKey(photo) === key);
        if (found >= 0) return found;
        if (choice) return 0;
    }
    if (choice) return 0;
    return Math.max(0, Math.min(saved, photos.length - 1));
}

// Every item's choice, as last loaded in this browser.
let choices = {};
let loading = null;

/** Loads the choices once. Never throws, and never holds photos back for long: without them, items show as before. */
export function loadPhotoChoices(fetcher = (...args) => fetch(...args)) {
    loading ||= (async () => {
        try {
            const response = await fetcher('/api/item-photos', { signal: AbortSignal.timeout(4000) });
            const data = response.ok ? await response.json() : null;
            if (data?.choices && typeof data.choices === 'object') choices = { ...data.choices, ...choices };
        } catch (error) {
            console.warn('[photos] Showing photos in their usual order:', error.message);
        }
    })();
    return loading;
}

export const photoChoice = itemId => (Object.hasOwn(choices, itemId) ? choices[itemId] : null);
export const setPhotoChoice = (itemId, choice) => { choices = { ...choices, [itemId]: choice }; };

/** The position of a plan's cover for an item, among the photos shown for it. */
export const planCoverPosition = (itemId, info, photos = []) => coverPosition(info, photos, photoChoice(itemId));

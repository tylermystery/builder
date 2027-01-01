// Draws a collage (utils/collage.mjs). The editor and the finished picture use the same code, so what
// someone sees is what is saved.
import { PICTURE_SIZE, RATIOS, cropFor, isScrapbook, placePhotos } from '../../utils/collage.mjs';
import { applyCloudinaryTransform, getBaseCloudinaryUrl } from '../../utils/imageOptimizer.js';

const LARGE = 1600;
const WAIT_MS = 120000; // a new cutout takes the image service 10–60 seconds
export const inLibrary = url => url.includes('res.cloudinary.com') && url.includes('/upload/');

/** An address that can be drawn on a canvas and saved from it again. */
export function photoAddress(url, size = LARGE) {
    if (url.startsWith('data:')) return url;
    if (inLibrary(url)) return applyCloudinaryTransform(getBaseCloudinaryUrl(url), `c_limit,w_${size},h_${size},f_jpg,q_auto:good`);
    return `/.netlify/images?${new URLSearchParams({ url, w: size, fm: 'jpg' })}`; // same site, so the canvas stays readable
}

/** The main subject without its background, or only what was asked for, with the empty edges cut off. */
export function cutoutAddress({ url, want }) {
    const how = want ? `e_extract:prompt_${encodeURIComponent(want)}` : 'e_background_removal';
    return getBaseCloudinaryUrl(url).replace('/upload/', `/upload/${how}/e_trim/c_limit,w_${LARGE / 2},h_${LARGE / 2},f_png/`);
}

const load = address => new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => (image.naturalWidth > 1 ? resolve(image) : reject(new Error('Nothing was found to cut out.')));
    image.onerror = () => reject(new Error('That photo can’t be loaded.'));
    image.src = address;
});

/** The service answers 423 while it is still cutting. */
async function loadCutout(address, pause = 3000) {
    const until = Date.now() + WAIT_MS;
    while (Date.now() < until) {
        const response = await fetch(address, { cache: 'no-store' }).catch(() => null);
        if (response?.ok) return load(URL.createObjectURL(await response.blob()));
        if (response && ![420, 423, 429].includes(response.status) && response.status < 500) throw new Error('That couldn’t be cut out. Try other words, or another photo.');
        await new Promise(resolve => { setTimeout(resolve, pause); });
    }
    throw new Error('Cutting it out is taking too long. Try again in a minute.');
}

const images = new Map();
/** A piece's image, loaded once: a promise with `image` or `error` on it when it is done. */
export function imageFor(piece) {
    const address = piece.kind === 'cutout' ? cutoutAddress(piece) : photoAddress(piece.url);
    if (!images.has(address)) {
        const loading = piece.kind === 'cutout' ? loadCutout(address) : load(address);
        images.set(address, loading);
        loading.then(image => { loading.image = image; }, error => { loading.error = error; });
    }
    return images.get(address);
}

/** Asks again for an image that failed. */
export function retryImage(piece) {
    for (const [address, loading] of images) if (loading.error && loading === imageFor(piece)) images.delete(address);
}

/** Every piece's box in pixels, bottom to top: [{ piece, x, y, w, h, turn }]. */
export function boxes(doc, width) {
    const height = width / RATIOS[doc.ratio].value;
    const places = placePhotos(doc, width);
    return [
        ...doc.pieces.filter(piece => piece.kind === 'photo').map(piece => ({ piece, ...places.get(piece.id) })),
        ...doc.pieces.filter(piece => piece.kind === 'cutout').map(piece => {
            const image = imageFor(piece).image;
            return { piece, x: piece.x * width, y: piece.y * height, w: piece.w * width, h: piece.w * width * (image ? image.height / image.width : 1), turn: piece.turn };
        })
    ];
}

export function draw(ctx, doc, width) {
    const height = width / RATIOS[doc.ratio].value;
    const scrapbook = isScrapbook(doc.layout);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = doc.colour;
    ctx.fillRect(0, 0, width, height);
    for (const { piece, x, y, w, h, turn } of boxes(doc, width)) {
        const { image } = imageFor(piece);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((turn || 0) * Math.PI / 180);
        if (piece.kind === 'photo') {
            let frame = { w, h };
            if (scrapbook) {
                const edge = Math.min(w, h) * 0.05;
                Object.assign(ctx, { shadowColor: 'rgba(0,0,0,.35)', shadowBlur: width * 0.014, shadowOffsetY: width * 0.005, fillStyle: '#fff' });
                ctx.fillRect(-w / 2, -h / 2, w, h);
                ctx.shadowColor = 'transparent';
                frame = { w: w - edge * 2, h: h - edge * 2 };
            }
            if (piece.flip) ctx.scale(-1, 1);
            if (image) {
                const { sx, sy, sw, sh } = cropFor(piece, image, frame);
                ctx.drawImage(image, sx, sy, sw, sh, -frame.w / 2, -frame.h / 2, frame.w, frame.h);
            } else {
                ctx.fillStyle = '#d5d9de';
                ctx.fillRect(-frame.w / 2, -frame.h / 2, frame.w, frame.h);
            }
        } else if (image) {
            if (piece.flip) ctx.scale(-1, 1);
            Object.assign(ctx, { shadowColor: 'rgba(0,0,0,.3)', shadowBlur: width * 0.012, shadowOffsetY: width * 0.005 });
            ctx.drawImage(image, -w / 2, -h / 2, w, h);
        }
        ctx.restore();
    }
}

/** The finished picture as a JPEG data URL. Every piece has to be there. */
export async function renderPicture(doc) {
    await Promise.all(doc.pieces.map(imageFor));
    const ratio = RATIOS[doc.ratio].value;
    const width = Math.round(ratio >= 1 ? PICTURE_SIZE : PICTURE_SIZE * ratio);
    const canvas = Object.assign(document.createElement('canvas'), { width, height: Math.round(width / ratio) });
    draw(canvas.getContext('2d'), doc, width);
    // What can be sent at once is limited.
    for (const quality of [0.9, 0.8, 0.65]) {
        const picture = canvas.toDataURL('image/jpeg', quality);
        if (picture.length < 4500000 || quality === 0.65) return picture;
    }
    return '';
}

/** A photo that isn't in our library (from this device, or a file on an item) as a data URL, to upload. */
export async function photoData(url) {
    if (url.startsWith('data:')) return url;
    const image = await load(photoAddress(url));
    const canvas = Object.assign(document.createElement('canvas'), { width: image.naturalWidth, height: image.naturalHeight });
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.toDataURL('image/jpeg', 0.9);
}

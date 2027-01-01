// /merchant-feed.xml and /api/merchant-feed: priced catalog items for Google Merchant Center.
import { escapeHtml as escapeXml } from './business-pages.mjs';
import { SITE_URL, availableItems, isPlaceholderName, itemSlug, itemTags, plainText } from './utils/public-index.mjs';
import { pacificDay } from '../../utils/eventEnd.mjs';
import { hideAlcohol, isAlcoholItem } from '../../utils/ageGate.mjs';
import { priceNumber } from '../../utils/itemPrice.mjs';
import { photoKey } from '../../utils/itemPhotos.mjs';
import { readPhotoChoices } from './item-photos.mjs';

const FIELDS = ['Price', 'Item Type', 'Categories', 'Subcategories', 'Media Tags', 'Date'];
// Menus of other items, internal projects and fundraisers are not things to buy.
const NOT_FOR_SALE = ['Grouping', 'Project', 'Donation'];
const LOOKUPS_AT_ONCE = 20;

const list = value => (Array.isArray(value) ? value : String(value || '').split(',')).map(entry => String(entry).trim()).filter(Boolean);

/** Google requires a name, a price above zero and a page anyone can see, and an event that is over can't be bought. */
export function isForSale({ fields = {} }, today = pacificDay()) {
    return !isAlcoholItem({ fields }) && typeof fields.Name === 'string' && Boolean(fields.Name.trim()) && !isPlaceholderName(fields.Name)
        && priceNumber(fields.Price) > 0 && !NOT_FOR_SALE.includes(fields['Item Type'])
        && !(fields.Date && String(fields.Date).slice(0, 10) < today);
}

/** The item's photo, found by its media tags as on the site. Null without one; throws when it can't be checked. */
export async function findPhoto(mediaTags, fetcher = fetch) {
    const tags = list(mediaTags);
    if (!tags.length) return null;
    const { CLOUDINARY_CLOUD_NAME: cloud, CLOUDINARY_API_KEY: key, CLOUDINARY_API_SECRET: secret } = process.env;
    const response = await fetcher(`https://api.cloudinary.com/v1_1/${cloud}/resources/search`, {
        method: 'POST',
        headers: { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expression: ['resource_type:image', ...tags.map(tag => `tags:"${tag.replace(/["\\]/g, '')}"`)].join(' AND '), max_results: 1 }),
        signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Photo lookup failed (${response.status})`);
    const url = (await response.json()).resources?.[0]?.secure_url;
    return url ? forGoogle(url) : null;
}

/** A size and format Google accepts, without cropping or text over the photo. */
const forGoogle = url => url.replace('/upload/', '/upload/c_limit,w_1200,h_1200,f_jpg,q_auto/');

/** The first photo publishers chose to show, or the usual one unless they hid it. */
async function choosePhoto(choice, findUsual) {
    if (choice?.lead?.includes('/image/upload/')) return forGoogle(choice.lead);
    const photo = await findUsual();
    return choice?.hidden?.includes(photoKey(photo)) ? null : photo;
}

export function renderFeed(items) {
    const entries = items.map(({ record: { id, fields }, photo }) => {
        const tags = itemTags(fields);
        const type = [list(fields.Categories)[0] || 'Activities & Entertainment', list(fields.Subcategories)[0]].filter(Boolean).join(' > ');
        const labels = (Array.isArray(tags) ? tags : []).slice(0, 3).join(', ').slice(0, 100);
        return `    <item>
      <g:id>${escapeXml(id)}</g:id>
      <g:title>${escapeXml(fields.Name.trim().slice(0, 150))}</g:title>
      <g:description>${escapeXml(hideAlcohol(plainText(fields.Description, 4900)) || fields.Name.trim())}</g:description>
      <g:link>${escapeXml(`${SITE_URL}/item/${itemSlug(fields.Name, id, tags)}`)}</g:link>
      <g:image_link>${escapeXml(photo)}</g:image_link>
      <g:availability>in_stock</g:availability>
      <g:price>${priceNumber(fields.Price).toFixed(2)} USD</g:price>
      <g:condition>new</g:condition>
      <g:brand>WTFun</g:brand>
      <g:identifier_exists>no</g:identifier_exists>
      <g:product_type>${escapeXml(type)}</g:product_type>
      <g:custom_label_0>${fields['Item Type'] === 'Event' ? 'Event' : 'Service'}</g:custom_label_0>${labels ? `
      <g:custom_label_1>${escapeXml(labels)}</g:custom_label_1>` : ''}
    </item>`;
    });
    return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>WTFun Product Feed</title>
    <link>${SITE_URL}</link>
    <description>Event planning services and activities from WTFun</description>
${entries.join('\n')}
  </channel>
</rss>
`;
}

export function createMerchantFeedHandler({ loadItems = () => availableItems(FIELDS), loadPhoto = findPhoto, loadChoices = readPhotoChoices } = {}) {
    return async request => {
        if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
        try {
            const records = (await loadItems()).filter(record => isForSale(record));
            const choices = await loadChoices().catch(() => ({}));
            const items = [];
            for (let start = 0; start < records.length; start += LOOKUPS_AT_ONCE) {
                items.push(...await Promise.all(records.slice(start, start + LOOKUPS_AT_ONCE)
                    .map(async record => ({ record, photo: await choosePhoto(choices[record.id], () => loadPhoto(record.fields['Media Tags'])) }))));
            }
            const listed = items.filter(item => item.photo); // Google rejects products without a photo
            console.log(`[merchant-feed] Listed ${listed.length} items; left out without a photo: ${items.filter(item => !item.photo).map(item => item.record.fields.Name).join(', ') || 'none'}`);
            return new Response(request.method === 'HEAD' ? null : renderFeed(listed), {
                headers: {
                    'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600',
                    'Netlify-CDN-Cache-Control': 'public, durable, s-maxage=3600, stale-while-revalidate=86400',
                },
            });
        } catch (error) {
            console.error('[merchant-feed] Could not be built:', error.message);
            // 503 makes Google keep the products it has, where a partial feed would remove some.
            return new Response('Product feed temporarily unavailable', { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '300' } });
        }
    };
}

export default createMerchantFeedHandler();

// Whose name and web address an item carries when it is shared or listed in search.
// Used by the app, the share previews (netlify/edge-functions/seo-prerender.ts) and the
// sitemaps, which must agree: search engines ignore an address the page itself contradicts.
export const WTFUN = { name: 'WTFun', siteUrl: 'https://whatthefun.wtf', appPath: '/', cardFont: 'Montserrat' };

// Shops with their own website. Name, store and address must match netlify/functions/utils/brands.js.
export const SHARE_BRANDS = [{
    storeId: 'reclj1bpe0wjlZsFz',
    name: "Tyler's Mystery Tours",
    siteUrl: 'https://www.tylersmysterytours.com',
    appPath: '/shop',
    cardFont: 'Alegreya Sans', // the website's heading font
    about: 'team building and custom events in the San Francisco Bay Area',
}];

const list = value => (Array.isArray(value) ? value : String(value ?? '').split(',')).map(entry => String(entry).trim()).filter(Boolean);

/** An item offered by several shops is the brand's when it is one of the activities; shared venues, bars and rentals stay WTFun's. */
export function shareBrand(storeIds, categories) {
    const stores = list(storeIds);
    const brand = SHARE_BRANDS.find(entry => stores.includes(entry.storeId));
    return brand && (stores.length === 1 || list(categories).includes('Activities')) ? brand : WTFUN;
}

/** "from $91 per guest", or '' for an item without a price. */
export function priceLabel(price, pricingType) {
    if (!(price > 0)) return '';
    const amount = price.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(price) ? 0 : 2, maximumFractionDigits: 2 });
    const unit = /\bper .+/i.exec(String(pricingType ?? ''))?.[0].trim().toLowerCase();
    return `from $${amount}${unit ? ` ${unit}` : ''}`;
}

/** One or two sentences about a brand's item, from its catalog description. */
export function brandDescription(brand, { name, description, price, pricingType }) {
    let text = String(description ?? '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<(https?:\/\/[^\s<>]+)>/g, '$1').replace(/<[^>]*>/g, ' ').replace(/[*_#>`~]+/g, ' ').replace(/\s+/g, ' ').trim()
        .replace(/^\([^)]*\)\s*[-–—:]?\s*/, ''); // the catalog's opening "(social, challenging) -"
    if (!text || /^(under construction|pardon our dust)/i.test(text)) text = `${name} with ${brand.name}: ${brand.about}.`;
    // End on a whole sentence when there is one of a useful length.
    const sentences = /^.{50,149}[.!?](?=\s)/.exec(text)?.[0];
    if (text.length > 150) text = sentences || `${text.slice(0, 150).replace(/\s+\S*$/, '').replace(/[\s,;:.–—-]+$/, '')}…`;
    const cost = priceLabel(price, pricingType);
    return cost ? `${text}${/[.!?…]$/.test(text) ? '' : '.'} ${cost[0].toUpperCase()}${cost.slice(1)}.` : text;
}

// Cloudinary reads commas and slashes as its own separators unless they are encoded twice.
const cardText = value => encodeURIComponent(value.replace(/[%\\]/g, ' ').replace(/\s+/g, ' ').trim()).replace(/%2C/g, '%252C').replace(/%2F/g, '%252F');

/** A 1200×630 card: the photo with the item's name, price and brand. Photos not on Cloudinary are used as they are. */
export function shareCardUrl(imageUrl, { name, price, pricingType }, brand) {
    if (!imageUrl.includes('res.cloudinary.com') || !imageUrl.includes('/upload/')) return imageUrl;
    const [prefix, suffix] = imageUrl.split('/upload/', 2);
    const parts = suffix.split('/');
    while (parts.length > 1 && /^(?:[a-z]{1,3}_[^/]+)(?:,[a-z]{1,3}_[^/]+)*$/i.test(parts[0])) parts.shift();
    const font = encodeURIComponent(brand.cardFont);
    // Emoji and other symbols are missing from the card's fonts.
    const title = String(name).replace(/[^\p{Script=Latin}\p{Number}\s&!?.,:;'’"“”()/+–—-]/gu, ' ').replace(/\s+/g, ' ').trim();
    const short = title.length > 60 ? `${title.slice(0, 60).replace(/\s+\S*$/, '')}…` : title;
    const cost = priceLabel(price, pricingType);
    return `${prefix}/upload/${[
        'c_fill,g_auto,w_1200,h_630,f_jpg,q_auto',
        'e_gradient_fade,y_-0.55,b_rgb:0e1117',
        short && `l_text:${font}_68_bold:${cardText(short)},co_rgb:ffffff,g_south_west,x_60,y_${cost ? 112 : 56},c_fit,w_${cost ? 1080 : 700}`,
        cost && `l_text:${font}_36_bold:${cardText(cost)},co_rgb:ffd166,g_south_west,x_60,y_58`,
        `l_text:${font}_32_bold:${cardText(brand.name)},co_rgb:ffffff,g_south_east,x_60,y_58`,
    ].filter(Boolean).join('/')}/${parts.join('/')}`;
}
